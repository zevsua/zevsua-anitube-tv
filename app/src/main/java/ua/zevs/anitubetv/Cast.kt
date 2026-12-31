package ua.zevs.anitubetv

import android.app.Activity
import android.content.Intent
import android.os.SystemClock
import android.widget.Toast
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * "Open on the projector" of the PC program. While any screen of AniTube is visible, one request
 * waits at the server; the server answers it as soon as the PC sends an episode.
 */
object Cast {
    private var screen: Activity? = null
    private var call: Call? = null
    private var opening = 0

    // the server holds the request for 25 seconds
    private val http by lazy {
        Net.client.newBuilder().connectTimeout(4, TimeUnit.SECONDS).readTimeout(35, TimeUnit.SECONDS).build()
    }
    private val listen = Runnable { listen() }
    private val stop = Runnable { if (screen == null) { call?.cancel(); call = null } }

    fun show(a: Activity) {
        screen = a
        Bg.main.removeCallbacks(stop)
        if (call == null) again(0)
    }

    fun hide(a: Activity) {
        if (screen !== a) return
        screen = null
        // moving from one screen to another is not leaving
        Bg.main.postDelayed(stop, 1500)
    }

    private fun again(ms: Long) {
        Bg.main.removeCallbacks(listen)
        Bg.main.postDelayed(listen, ms)
    }

    private fun listen() {
        val url = Store.syncUrl
        if (screen == null || url == null || call != null) return
        val c = http.newCall(
            Request.Builder().url("$url/wait").header("X-Anitube-Sync", "1")
                .post("{}".toRequestBody("application/json".toMediaType())).build()
        )
        call = c
        val started = SystemClock.elapsedRealtime()
        fun done(cmd: JSONObject?, pause: Long) = Bg.main.post {
            if (call !== c) return@post
            call = null
            if (cmd != null) open(cmd)
            again(pause)
        }
        c.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) { done(null, 10_000) }
            override fun onResponse(call: Call, response: Response) {
                val o = response.use { r -> if (r.isSuccessful) runCatching { JSONObject(r.body?.string() ?: "") }.getOrNull() else null }
                // an old server does not know the question: ask rarely. An instant empty answer must not become a storm
                if (o == null) done(null, 60_000)
                else done(o.optJSONObject("cmd"), if (SystemClock.elapsedRealtime() - started < 1000) 1000 else 0)
            }
        })
    }

    private fun say(t: String) { screen?.let { Toast.makeText(it, t, Toast.LENGTH_LONG).show() } }

    /** Where the episode is: the dub chosen on the PC, else any other that has the same episode. */
    fun find(d: Details, src: String, episode: String): Pair<Int, Int>? {
        val name = EpisodeAdapter.shortName(episode)
        val chosen = Catalog.find(d.sources, src)
        val order = d.sources.indices.sortedBy { if (it == chosen) 0 else 1 }
        for (i in order) {
            val j = d.sources[i].episodes.indexOfFirst { EpisodeAdapter.shortName(it.name) == name }
            if (j >= 0) return i to j
        }
        return null
    }

    private fun open(cmd: JSONObject) {
        val url = cmd.optString("url")
        // whatever comes from the network, only pages of the site are opened
        if (!url.startsWith(Net.BASE + "/") && !url.startsWith(Mikai.URL)) return
        val item = AnimeItem(Anitube.animeId(url), cmd.optString("title"), url, cmd.optString("poster").ifBlank { null })
        if (item.id > 0 && cmd.optInt("m") > 0 && Store.link(item.id)?.mikai != cmd.optInt("m")) Store.putLink(item.id, Catalog.Link(cmd.optInt("m"), null))
        val id = ++opening
        say("З ПК: " + cmd.optString("title"))
        Bg.run({ Catalog.details(item) }) { r ->
            val a = screen
            if (id != opening || a == null) return@run
            val d = r.getOrNull()
            val at = d?.let { find(it, cmd.optString("src"), cmd.optString("episode")) }
            if (d == null || at == null) { say(if (d == null) "Не вдалося відкрити серію з ПК" else "Такої серії не знайшлося"); return@run }
            Store.setLastSource(d.id, d.sources[at.first].id)
            Session.anime = item.copy(title = item.title.ifBlank { d.title }, poster = item.poster ?: d.poster)
            Session.sources = d.sources
            Session.source = at.first
            Session.episodes = d.sources[at.first].episodes
            Session.index = at.second
            a.startActivity(
                Intent(a, PlayerActivity::class.java).putExtra("at", cmd.optLong("pos"))
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP) // an episode that is on now gives way
            )
        }
    }
}
