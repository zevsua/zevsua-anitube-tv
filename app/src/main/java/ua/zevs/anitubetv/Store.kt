package ua.zevs.anitubetv

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

object Store {
    private lateinit var p: SharedPreferences

    /** login cookies live in their own file, which is excluded from backups */
    private lateinit var acc: SharedPreferences

    fun init(ctx: Context) {
        if (::p.isInitialized) return
        val app = ctx.applicationContext
        p = app.getSharedPreferences("anitube_tv", Context.MODE_PRIVATE)
        acc = app.getSharedPreferences("account", Context.MODE_PRIVATE)
        if (accountName != null) Net.importCookies(accountCookies)
    }

    // ---- account
    var accountName: String?
        get() = acc.getString("name", null)
        set(v) = acc.edit().putString("name", v).apply()

    var accountCookies: Set<String>
        get() = acc.getStringSet("cookies", emptySet()) ?: emptySet()
        set(v) = acc.edit().putStringSet("cookies", v).apply()

    var lastSync: Long
        get() = acc.getLong("last_sync", 0)
        set(v) = acc.edit().putLong("last_sync", v).apply()

    /** which lists were already brought from the site; what comes the first time has no date */
    var broughtLists: Set<String>
        get() = acc.getStringSet("brought_lists", null)
            ?: if (acc.getBoolean("first_sync_done", false)) setOf("${Lists.WILL}", "${Lists.SEEN}") else emptySet()
        set(v) = acc.edit().putStringSet("brought_lists", v).apply()

    // ---- syncing with the PC
    var syncUrl: String?
        get() = p.getString("sync_url", null)
        set(v) = p.edit().putString("sync_url", v).apply()

    var syncId: String
        get() = p.getString("sync_id", "") ?: ""
        set(v) = p.edit().putString("sync_id", v).apply()

    var syncRev: Long
        get() = p.getLong("sync_rev", 0)
        set(v) = p.edit().putLong("sync_rev", v).apply()

    var syncPending: String
        get() = p.getString("sync_pending", "{}") ?: "{}"
        set(v) = p.edit().putString("sync_pending", v).apply()

    class Progress(val pos: Long, val dur: Long, val at: Long)

    /** by the hash of the episode address */
    fun allProgress(): Map<String, Progress> = p.all.keys.filter { it.startsWith("pos_") }.map { it.substring(4) }
        .associateWith { Progress(p.getLong("pos_$it", 0), p.getLong("dur_$it", 0), p.getLong("at_$it", 1)) }.filterValues { it.dur > 0 }

    fun putProgress(hash: String, pos: Long, dur: Long, at: Long) {
        if (dur > 0) p.edit().putLong("pos_$hash", pos).putLong("dur_$hash", dur).putLong("at_$hash", at).apply()
    }

    fun allSources(): Map<Int, Pair<String, Long>> = p.all.keys.filter { it.startsWith("src_") }
        .mapNotNull { k -> k.substring(4).toIntOrNull()?.let { it to ((p.getString(k, "") ?: "") to p.getLong("srcat_$it", 1)) } }.toMap()

    fun putSource(animeId: Int, src: String, at: Long) = p.edit().putString("src_$animeId", src).putLong("srcat_$animeId", at).apply()

    // ---- Mikai: which anime is this one of anitube
    @Volatile private var linkCache: Map<Int, Catalog.Link>? = null

    fun links(): Map<Int, Catalog.Link> = linkCache ?: p.all.entries.filter { it.key.startsWith("mk_") }.mapNotNull { (k, v) ->
        val id = k.substring(3).toIntOrNull()
        if (id == null) null else (v as? String)?.let { id to Catalog.Link(it.substringBefore('|').toIntOrNull() ?: 0, it.substringAfter('|', "").ifBlank { null }) }
    }.toMap().also { linkCache = it }

    /** null = not asked yet, 0 inside = the owner said that Mikai does not have it */
    fun link(animeId: Int): Catalog.Link? = links()[animeId]

    @Synchronized fun putLink(animeId: Int, l: Catalog.Link) {
        val all = links()
        p.edit().putString("mk_$animeId", "${l.mikai}|${l.poster ?: ""}").apply()
        linkCache = all + (animeId to l)
    }

    /** the site does not let us in: until when it is left alone, and which refusal in a row this is */
    var siteClosed: Long
        get() = p.getLong("site_closed", 0)
        set(v) = p.edit().putLong("site_closed", v).apply()
    var siteRefused: Int
        get() = p.getInt("site_refused", 0)
        set(v) = p.edit().putInt("site_refused", v).apply()

    // ---- openings, in seconds; marked once for the whole anime
    class Opening(val a: Int, val b: Int, val auto: Boolean, val at: Long) {
        fun json(): JSONObject = JSONObject().put("a", a).put("b", b).put("auto", auto)
    }

    fun opening(animeId: Int): Opening? = p.getString("op_$animeId", null)?.let { s ->
        try { JSONObject(s).let { Opening(it.getInt("a"), it.getInt("b"), it.optBoolean("auto", true), it.optLong("t", 1)) } } catch (e: Exception) { null }
    }

    fun allOpenings(): Map<Int, Opening> = p.all.keys.filter { it.startsWith("op_") }
        .mapNotNull { k -> k.substring(3).toIntOrNull()?.let { id -> opening(id)?.let { id to it } } }.toMap()

    /** v = null: forget. Also what comes from the PC. */
    fun putOpening(animeId: Int, v: JSONObject?, t: Long) {
        val ok = v != null && v.optInt("a", -1) >= 0 && v.optInt("b") > v.optInt("a")
        p.edit().putString("op_$animeId", if (ok) Opening(v!!.optInt("a"), v.optInt("b"), v.optBoolean("auto", true), t).json().put("t", t).toString() else null).apply()
    }

    fun setOpening(animeId: Int, o: Opening?) {
        if (animeId == 0) return
        val now = System.currentTimeMillis()
        val v = o?.json()
        putOpening(animeId, v, now)
        Sync.put("o:$animeId", v ?: JSONObject().put("gone", true), now)
    }

    // ---- lists
    var listsJson: String
        get() = p.getString("lists", "[]") ?: "[]"
        set(v) = p.edit().putString("lists", v).apply()

    /** 0 = any time, 1 = today, otherwise the last N days */
    var listDays: Int
        get() = p.getInt("list_days", 0)
        set(v) = p.edit().putInt("list_days", v).apply()

    var listNewestFirst: Boolean
        get() = p.getBoolean("list_newest", true)
        set(v) = p.edit().putBoolean("list_newest", v).apply()

    // ---- settings
    var seekStep: Int
        get() = p.getInt("seek_step", 10)
        set(v) = p.edit().putInt("seek_step", v).apply()

    var skipLen: Int
        get() = p.getInt("skip_len", 85)
        set(v) = p.edit().putInt("skip_len", v).apply()

    const val BEST = -1

    /** 0 = auto, BEST = always the top version, otherwise max height */
    var maxQuality: Int
        get() = p.getInt("max_quality", 0)
        set(v) = p.edit().putInt("max_quality", v).apply()

    var autoNext: Boolean
        get() = p.getBoolean("auto_next", true)
        set(v) = p.edit().putBoolean("auto_next", v).apply()

    /** "rating" or "news_read" */
    var seasonSort: String
        get() = p.getString("season_sort", "rating") ?: "rating"
        set(v) = p.edit().putString("season_sort", v).apply()

    // ---- progress
    private fun key(url: String) = url.hashCode().toString()

    fun savePos(url: String, pos: Long, dur: Long) {
        if (dur <= 0) return
        val now = System.currentTimeMillis()
        putProgress(key(url), pos, dur, now)
        if (!url.startsWith("file:")) Sync.put("p:" + key(url), Sync.progress(pos, dur), now)
    }

    fun pos(url: String): Long = p.getLong("pos_" + key(url), 0)
    fun dur(url: String): Long = p.getLong("dur_" + key(url), 0)
    fun at(url: String): Long = p.getLong("at_" + key(url), 0)

    fun isWatched(url: String): Boolean {
        val d = dur(url)
        return d > 0 && pos(url) >= d * 0.9
    }

    fun isStarted(url: String): Boolean = pos(url) > 30_000 && !isWatched(url)

    // ---- chosen source per anime
    fun lastSource(animeId: Int): String? = p.getString("src_$animeId", null)
    fun setLastSource(animeId: Int, sourceId: String) {
        if (animeId == 0 || lastSource(animeId) == sourceId) return
        val now = System.currentTimeMillis()
        putSource(animeId, sourceId, now)
        Sync.put("s:$animeId", JSONObject().put("src", sourceId), now)
    }

    // ---- history
    fun historyJson(): JSONArray = try { JSONArray(p.getString("history", "[]")) } catch (e: Exception) { JSONArray() }

    private fun entries(): List<JSONObject> = historyJson().let { a -> (0 until a.length()).mapNotNull { a.optJSONObject(it) } }

    private fun saveHistory(list: List<JSONObject>) = p.edit().putString("history", JSONArray(list.take(20)).toString()).apply()

    fun history(): List<AnimeItem> = entries().map { o ->
        AnimeItem(
            o.optInt("id"), o.optString("title"), o.optString("url"),
            o.optString("poster").ifBlank { null }, o.optString("episode").ifBlank { null }
        )
    }

    fun addHistory(item: AnimeItem, episode: String, iframe: String) {
        val now = System.currentTimeMillis()
        val o = JSONObject().put("id", item.id).put("title", item.title).put("url", item.url)
            .put("poster", item.poster ?: "").put("episode", episode).put("p", key(iframe)).put("t", now)
        saveHistory(listOf(o) + entries().filter { it.optString("url") != item.url })
        Sync.put("h:" + item.url, Sync.history(o), now)
    }

    fun removeHistory(url: String) {
        saveHistory(entries().filter { it.optString("url") != url })
        Sync.put("h:$url", JSONObject().put("url", url).put("gone", true))
    }

    /** from the PC; null = removed there */
    fun putHistory(url: String, v: JSONObject?, t: Long) {
        val rest = entries().filter { it.optString("url") != url }
        if (v == null) { saveHistory(rest); return }
        val all = (rest + Sync.history(v).put("t", t)).withIndex()
        // records without a date are older than any with one and keep their order
        saveHistory(all.sortedByDescending { (i, o) -> o.optLong("t", 1000L - i) }.map { it.value })
    }
}

/** What is currently being watched (shared between screens). */
object Session {
    var anime: AnimeItem? = null
    var episodes: List<Episode> = emptyList()
    var index: Int = 0
    /** all dubs of the anime, so the player can switch between them */
    var sources: List<Source> = emptyList()
    var source: Int = 0
}
