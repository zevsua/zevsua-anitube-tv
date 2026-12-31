package ua.zevs.anitubetv

import org.json.JSONArray
import org.json.JSONObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.NetworkInterface
import java.util.concurrent.TimeUnit

/**
 * Shares progress, history, chosen dubs and lists with the PC program through a small server
 * in the home network (server/server.js). For every record the newest change wins.
 * s:m<anime id> is which anime of Mikai it is, only the PC tells it.
 * Keys: p:<hash of the episode address>, h:<anime address>, s:<anime id>, l:<anime id>, o:<anime id> (opening).
 * Main thread only, the network itself works in the background.
 */
object Sync {
    const val PORT = 8377

    /** tells the open screen that something came from the PC */
    var onChange: (() -> Unit)? = null

    val on: Boolean get() = Store.syncUrl != null
    var error: String? = null
        private set

    private val http by lazy {
        Net.client.newBuilder().connectTimeout(4, TimeUnit.SECONDS).readTimeout(8, TimeUnit.SECONDS).build()
    }
    private var pending: HashMap<String, Pair<Long, JSONObject>>? = null
    private var running = false
    private var again = false

    private fun pending(): HashMap<String, Pair<Long, JSONObject>> = pending ?: HashMap<String, Pair<Long, JSONObject>>().also { m ->
        val o = try { JSONObject(Store.syncPending) } catch (e: Exception) { JSONObject() }
        for (k in o.keys()) o.optJSONObject(k)?.let { m[k] = it.optLong("t") to (it.optJSONObject("v") ?: JSONObject()) }
        pending = m
    }

    private fun savePending() {
        val o = JSONObject()
        pending().forEach { (k, p) -> o.put(k, JSONObject().put("t", p.first).put("v", p.second)) }
        Store.syncPending = o.toString()
    }

    /** Remembers a change made on this device. */
    fun put(k: String, v: JSONObject, t: Long = System.currentTimeMillis()) {
        if (!on) return
        pending()[k] = t to v
        savePending()
    }

    private fun everything(): HashMap<String, Pair<Long, JSONObject>> {
        val m = HashMap<String, Pair<Long, JSONObject>>()
        Store.allProgress().forEach { (h, p) -> m["p:$h"] = p.at to progress(p.pos, p.dur) }
        // older records have no date, only an order
        Store.historyJson().let { arr ->
            for (i in 0 until arr.length()) arr.optJSONObject(i)?.let { m["h:" + it.optString("url")] = it.optLong("t", 1000L - i) to history(it) }
        }
        Store.allSources().forEach { (id, s) -> m["s:$id"] = s.second to JSONObject().put("src", s.first) }
        Store.allOpenings().forEach { (id, o) -> m["o:$id"] = o.at to o.json() }
        Lists.all().filter { it.status != Lists.NONE }.forEach { m["l:${it.id}"] = maxOf(1L, it.added) to list(it) }
        return m
    }

    fun progress(pos: Long, dur: Long): JSONObject = JSONObject().put("pos", pos).put("dur", dur)

    fun list(e: Lists.Entry): JSONObject = JSONObject().put("id", e.id).put("title", e.title).put("url", e.url)
        .put("poster", e.poster ?: "").put("status", e.status).put("added", e.added)

    fun history(o: JSONObject): JSONObject = JSONObject().put("id", o.optInt("id")).put("title", o.optString("title")).put("url", o.optString("url"))
        .put("poster", o.optString("poster")).put("episode", o.optString("episode")).put("p", o.optString("p"))

    fun normalize(s: String): String {
        var u = s.trim().trimEnd('/')
        if (!u.startsWith("http://") && !u.startsWith("https://")) u = "http://$u"
        if (!Regex(":\\d+$").containsMatchIn(u)) u += ":$PORT"
        return u
    }

    fun connect(url: String, done: (Throwable?) -> Unit) {
        Store.syncUrl = normalize(url)
        Store.syncId = ""
        Store.syncRev = 0
        pending = everything()
        savePending()
        run(done)
    }

    fun disconnect() {
        Store.syncUrl = null
        error = null
        pending = HashMap()
        savePending()
    }

    fun run(done: ((Throwable?) -> Unit)? = null) {
        val url = Store.syncUrl
        if (url == null) { done?.invoke(null); return }
        if (running) { again = true; done?.invoke(null); return }
        running = true
        val sent = HashMap(pending())
        val id = Store.syncId
        val req = JSONObject().put("id", id).put("since", Store.syncRev).put("items", JSONArray().apply {
            sent.forEach { (k, p) -> put(JSONObject().put("k", k).put("t", p.first).put("v", p.second)) }
        })
        Bg.run({
            req.put("now", System.currentTimeMillis())
            val r = Request.Builder().url("$url/sync").header("X-Anitube-Sync", "1")
                .post(req.toString().toRequestBody("application/json".toMediaType())).build()
            val body = http.newCall(r).execute().use {
                if (!it.isSuccessful) throw IOException("сервер відповів помилкою ${it.code}")
                JSONObject(it.body?.string() ?: "")
            }
            if (body.optString("id").isEmpty() || !body.has("items")) throw IOException("це не сервер синхронізації")
            body
        }) { res ->
            running = false
            if (Store.syncUrl != url) return@run
            val body = res.getOrNull()
            if (body == null) {
                val m = res.exceptionOrNull()?.message
                error = if (m != null && m.any { it in 'а'..'я' }) m else "сервер не відповідає"
                again = false
                done?.invoke(IOException(error))
                return@run
            }
            error = null
            val now = pending()
            // a server that was not updated throws the openings away: keep them for later
            val old = body.optInt("v") < 2
            sent.forEach { (k, p) -> if (now[k] === p && !(old && k.startsWith("o:"))) now.remove(k) }
            val items = body.getJSONArray("items")
            var changed = false
            for (i in 0 until items.length()) {
                val o = items.optJSONObject(i) ?: continue
                val k = o.optString("k")
                if (now.containsKey(k)) continue // changed here meanwhile
                apply(k, o.optLong("t"), o.optJSONObject("v") ?: continue)
                changed = true
            }
            val newId = body.getString("id")
            // the server was set up anew: give it all we have
            val lost = id.isNotEmpty() && id != newId
            if (lost) everything().forEach { (k, p) -> if (!now.containsKey(k)) now[k] = p }
            Store.syncId = newId
            Store.syncRev = body.optLong("rev")
            savePending()
            if (changed) onChange?.invoke()
            if (lost || again) { again = false; run(done) } else done?.invoke(null)
        }
    }

    private fun apply(k: String, t: Long, v: JSONObject) {
        if (k.length < 3) return
        val id = k.substring(2)
        when (k[0]) {
            'p' -> Store.putProgress(id, v.optLong("pos"), v.optLong("dur"), t)
            'h' -> Store.putHistory(id, if (v.optBoolean("gone")) null else v, t)
            's' -> if (id.startsWith("m")) id.substring(1).toIntOrNull()?.let { Store.putLink(it, Catalog.Link(v.optInt("m"), v.optString("p").ifBlank { null })) }
            else id.toIntOrNull()?.let { Store.putSource(it, v.optString("src"), t) }
            'o' -> id.toIntOrNull()?.let { Store.putOpening(it, if (v.optBoolean("gone")) null else v, t) }
            'l' -> id.toIntOrNull()?.let {
                Lists.fromSync(AnimeItem(it, v.optString("title"), v.optString("url"), v.optString("poster").ifBlank { null }), v.optInt("status"), v.optLong("added"))
            }
        }
    }

    /** Asks the home network where the server is. */
    fun discover(done: (String?) -> Unit) {
        Bg.run({
            DatagramSocket().use { s ->
                s.broadcast = true
                s.soTimeout = 2500
                val ask = "anitube-sync?".toByteArray()
                val to = hashSetOf(InetAddress.getByName("255.255.255.255"))
                for (n in NetworkInterface.getNetworkInterfaces()) n.interfaceAddresses.forEach { a -> a.broadcast?.let { to.add(it) } }
                to.forEach { try { s.send(DatagramPacket(ask, ask.size, it, PORT)) } catch (_: IOException) {} }
                val p = DatagramPacket(ByteArray(64), 64)
                var found: String? = null
                while (found == null) {
                    s.receive(p)
                    found = Regex("^anitube-sync (\\d+)$").find(String(p.data, 0, p.length))?.let { "http://${p.address.hostAddress}:${it.groupValues[1]}" }
                }
                found
            }
        }) { done(it.getOrNull()) }
    }
}
