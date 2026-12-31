package ua.zevs.anitubetv

import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import org.jsoup.Jsoup

/** The open catalogue of mikai.me (https://api.mikai.me/public/docs) in the shapes that the rest of the app knows. */
object Mikai {
    const val URL = "https://mikai.me/anime/"
    private const val API = "https://api.mikai.me/public/v1"
    private val ORDER = listOf("ashdi", "moon", "fenix", "tortuga")

    /** Mikai asks every program to say its name. */
    var agent = "AniTubeTV (https://github.com/zevsua/zevsua-anitube-tv)"

    private fun get(path: String, vararg q: Pair<String, Any>): JSONObject {
        val url = (API + path).toHttpUrl().newBuilder().apply { q.forEach { (k, v) -> addQueryParameter(k, v.toString()) } }.build()
        val r = Request.Builder().url(url).header("User-Agent", agent).header("X-Attribution", "mikai.me").header("Accept", "application/json").build()
        Net.client.newCall(r).execute().use {
            if (!it.isSuccessful) throw Net.HttpError(it.code)
            return JSONObject(it.body?.string() ?: "")
        }
    }

    private fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
    private fun JSONObject.text(k: String): String? = if (isNull(k)) null else optString(k).trim().ifEmpty { null }
    private fun id(x: JSONObject): Int = x.optJSONObject("ids")?.optInt("mikai") ?: 0

    private fun poster(x: JSONObject): String? = x.optJSONObject("images")?.optJSONObject("poster")?.let { p ->
        listOf("medium", "big", "small").firstNotNullOfOrNull { s -> p.optJSONObject(s)?.let { it.text("webp") ?: it.text("jpg") } }
    }

    private fun rating(x: JSONObject): Float {
        val s = x.optJSONObject("scores") ?: return 0f
        val v = if (s.optInt("mikaiCount") >= 10) s.optDouble("mikai") else if (s.optInt("hikkaCount") >= 10) s.optDouble("hikka") else s.optDouble("mal")
        return if (v.isNaN()) 0f else Math.round(v * 10) / 10f
    }

    /** The number is below zero until it is known which anime of anitube this is. */
    private fun item(x: JSONObject): AnimeItem {
        val t = x.optJSONObject("titles") ?: JSONObject()
        val n = x.optJSONObject("episodes")
        val total = n?.optInt("total") ?: x.optInt("episodes")
        val have = n?.optInt("localized") ?: total
        val episodes = if (total <= 0) null else if (x.optString("status") == "ongoing") "$have з $total" else "$total"
        return AnimeItem(-id(x), t.text("ua") ?: t.text("english") ?: t.text("original") ?: "Без назви", URL + id(x), poster(x), null, rating(x), episodes)
    }

    private fun items(r: JSONObject): List<AnimeItem> = r.optJSONArray("result").objects().filter { id(it) > 0 && !it.optBoolean("isAdult") }.map(::item)

    fun latest(page: Int): List<AnimeItem> = items(get("/anime", "sort" to "updated", "page" to page, "limit" to 40))

    fun search(q: String): List<AnimeItem> = items(get("/anime", "search" to q, "limit" to 60))

    fun season(tag: String, sort: String): List<AnimeItem> {
        val season = mapOf("Зима" to "winter", "Весна" to "spring", "Літо" to "summer", "Осінь" to "autumn")[tag.substringBefore(' ')] ?: throw IllegalArgumentException(tag)
        val out = ArrayList<AnimeItem>()
        var page = 1
        do {
            val r = get("/anime", "seasons" to season, "years" to tag.substringAfter(' '), "sort" to (if (sort == "rating") "mal_rating" else "views"), "page" to page, "limit" to 100)
            out.addAll(items(r))
        } while (page++ < minOf(r.optInt("pages", 1), 4))
        return out
    }

    /** for the matching */
    fun find(q: String): List<Match.Title> = get("/anime", "search" to q, "limit" to 40).optJSONArray("result").objects().filter { id(it) > 0 }.map {
        val t = it.optJSONObject("titles") ?: JSONObject()
        Match.Title(id(it), t.text("ua"), t.text("english"), t.text("original"), it.optInt("year"), it.optString("format"), poster(it))
    }

    fun details(id: Int, item: AnimeItem): Details {
        val x = get("/anime/$id").getJSONObject("result")
        val p = get("/anime/$id/player").optJSONObject("result")
        val card = item(x)
        val about = x.text("description")?.let { Jsoup.parse(it).text() } ?: ""
        val sources = if (p == null || p.optBoolean("licensed")) emptyList() else sources(p.optJSONArray("releases"), x.optString("format") == "movie")
        return Details(item.id, item.title.ifBlank { card.title }, item.url, card.poster, "$about\n\nДані: mikai.me".trim(), sources)
    }

    /** Who voiced it, in which player, which episodes. Voices first, subtitles after them. */
    fun sources(releases: JSONArray?, movie: Boolean): List<Source> {
        val out = ArrayList<Source>()
        for (r in releases.objects()) {
            val studio = r.optJSONArray("teams").objects().mapNotNull { it.text("name") }.joinToString(" + ").ifEmpty { r.text("teamName") ?: "Невідома команда" }
            val kind = if (r.optString("kind") == "sub") "Субтитри" else "Озвучення"
            val eps = r.optJSONArray("episodes").objects().sortedBy { it.optDouble("number", 0.0) }
            val by = LinkedHashMap<String, ArrayList<Episode>>()
            for (e in eps) for (s in e.optJSONArray("sources").objects()) {
                val url = s.optString("embedUrl")
                if (!url.startsWith("https://")) continue
                val list = by.getOrPut(s.optString("provider")) { ArrayList() }
                val name = if (movie && eps.size == 1) "Фільм" else "${e.text("label") ?: e.optInt("number")} серія"
                if (list.none { it.iframe == url }) list.add(Episode(name, url, ""))
            }
            for ((p, list) in by.entries.sortedBy { ORDER.indexOf(it.key).let { i -> if (i < 0) 9 else i } }) {
                val player = p.replaceFirstChar { it.uppercase() }
                val key = "$kind|$studio|$player"
                // a team may have two releases of one kind
                if (out.none { it.id == key }) out.add(Source(key, "$kind › $studio › Плеєр $player", list.map { it.copy(sourceId = key) }))
            }
        }
        return out.sortedBy { it.id.startsWith("Суб") }
    }
}
