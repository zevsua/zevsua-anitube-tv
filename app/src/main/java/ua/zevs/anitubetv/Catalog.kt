package ua.zevs.anitubetv

import java.io.IOException

/**
 * Where anime and episodes come from: Mikai first, anitube when Mikai is silent or does not have it.
 * Which anime of Mikai is which of anitube: the PC program tells what it knows, the rest is found by the name.
 */
object Catalog {
    class Link(val mikai: Int, val poster: String?)

    /** Mikai did not answer: until when to go straight to anitube */
    @Volatile private var down = 0L

    private fun <T> either(mikai: () -> T, site: () -> T): T {
        if (System.currentTimeMillis() < down) try { return site() } catch (_: Exception) { return mikai() }
        try { return mikai() } catch (e: Exception) {
            down = System.currentTimeMillis() + 60_000
            try { return site() } catch (s: Exception) { throw if (s is Net.Closed) e else s }
        }
    }

    fun latest(page: Int): List<AnimeItem> = either({ own(Mikai.latest(page)) }, { Anitube.latest(page) })
    fun season(tag: String, sort: String): List<AnimeItem> = either({ own(Mikai.season(tag, sort)) }, { Anitube.season(tag, sort) })
    fun search(q: String): List<AnimeItem> = either({
        // rare things are only on the site
        own(Mikai.search(q)).ifEmpty { try { Anitube.search(q) } catch (e: Exception) { emptyList() } }
    }, { Anitube.search(q) })

    /** What is in my lists already goes under its own number and address. */
    private fun own(list: List<AnimeItem>): List<AnimeItem> {
        val links = Store.links()
        val mine = HashMap<Int, AnimeItem>()
        for (a in Store.history() + Lists.all().map { it.item() }) if (a.id > 0) links[a.id]?.let { if (it.mikai > 0) mine[it.mikai] = a }
        return list.map { a -> mine[-a.id]?.let { a.copy(id = it.id, url = it.url) } ?: a }
    }

    private val asked = HashSet<Int>()

    /** The number of Mikai, 0 = it is not there or it is not clear which one. */
    fun link(item: AnimeItem): Int {
        if (item.id < 0) return -item.id
        Store.link(item.id)?.let { return it.mikai }
        if (item.id == 0 || item.title.isBlank() || synchronized(asked) { item.id in asked }) return 0
        val names = item.title.split(Regex("\\s/\\s")).map { it.substringBefore('(').trim() }.filter { it.length > 2 }.ifEmpty { listOf(item.title) }
        for (n in names) {
            val hit = Match.look(item.title, Match.Index(Mikai.find(n))) ?: continue
            Store.putLink(item.id, Link(hit.id, hit.poster))
            return hit.id
        }
        synchronized(asked) { asked.add(item.id) }
        return 0
    }

    fun details(item: AnimeItem): Details = load(item).let { it.copy(sources = join(it.sources)) }

    private fun load(item: AnimeItem): Details {
        var d: Details? = null
        var silent: Exception? = null
        try { link(item).let { if (it > 0) d = Mikai.details(it, item) } } catch (e: Exception) { silent = e }
        d?.let { if (it.sources.isNotEmpty() || item.id < 0) return it }
        if (item.id < 0) throw silent ?: IOException("в Mikai цього аніме вже немає")
        try { return Anitube.details(item.url).let { s -> d?.copy(sources = s.sources) ?: s } } catch (e: Exception) {
            d?.let { return it }
            throw if (silent == null && (e is Net.Closed || (e as? Net.HttpError)?.code in listOf(403, 429)))
                IOException("сайт не пускає, а в Mikai це аніме не знайшлося. Знайди його в Mikai через програму на ПК, і воно відкриється тут") else silent ?: e
        }
    }

    // ---- dubs. Mikai and the site name them alike, only the numbers differ

    /** "Озвучення|Рідний Голос|Ashdi" */
    private fun parts(s: Source): List<String> {
        if (s.id.count { it == '|' } == 2) return s.id.split('|')
        val r = s.row()
        val m = r.meta.split(", ")
        return listOf(m.first(), r.title, m.last())
    }

    private val RANK = listOf("ashdi", "tortuga", "fenix", "moon")

    /**
     * One dub lies in several players, and each of them may lack some episodes. Every source gets all the episodes of its dub:
     * those its player does not have are taken from another one. The same as joinPlayers in the PC program.
     */
    fun join(sources: List<Source>): List<Source> {
        val out = sources.toMutableList()
        fun player(s: Source) = parts(s)[2]
        fun rank(s: Source) = RANK.indexOf(low(player(s))).let { if (it < 0) 9 else it }
        for (g in sources.indices.groupBy { i -> parts(sources[i]).let { it[0].startsWith("суб", true) to it[1] } }.values) {
            val film = g.all { sources[it].episodes.size == 1 }
            fun num(e: Episode) = if (film) 1f else EpisodeAdapter.shortName(e.name).toFloatOrNull()
            // where the episodes are not simply numbered nothing is guessed
            val has = g.associateWith { i -> sources[i].episodes.mapNotNull { e -> num(e)?.let { it to e } }.toMap() }.filter { (i, m) -> m.size == sources[i].episodes.size }
            val best = has.entries.sortedBy { rank(sources[it.key]) }
            val all = has.values.flatMap { it.keys }.distinct().sorted()
            for ((i, m) in has) out[i] = sources[i].copy(episodes = all.map { n ->
                val from = if (n in m) i to m else best.first { n in it.value }.toPair()
                from.second.getValue(n).copy(player = player(sources[from.first]), alts = best.filter { n in it.value }.map { Episode.Alt(it.value.getValue(n).iframe, player(sources[it.key])) })
            })
        }
        return out
    }

    private fun low(t: String) = t.lowercase().filter { it.isLetterOrDigit() }

    /** Which of the sources is [name]: its number on the site or "kind|studio|player". -1 = none */
    fun find(sources: List<Source>, name: String?): Int {
        if (name.isNullOrEmpty()) return -1
        sources.indexOfFirst { it.id == name }.let { if (it >= 0) return it }
        val want = name.split('|')
        if (want.size != 3) return -1
        fun sub(k: String) = k.startsWith("суб", true)
        val same = sources.indices.filter { i -> parts(sources[i]).let { sub(it[0]) == sub(want[0]) && low(it[1]) == low(want[1]) } }
        return same.firstOrNull { low(parts(sources[it])[2]) == low(want[2]) } ?: same.firstOrNull() ?: -1
    }

    /** The dub chosen last, else the one watched last, else the first. */
    fun chosen(d: Details): Int {
        find(d.sources, Store.lastSource(d.id)).let { if (it >= 0) return it }
        var best = 0
        var last = 0L
        d.sources.forEachIndexed { i, s -> s.episodes.forEach { e -> Store.at(e.iframe).let { if (it > last) { last = it; best = i } } } }
        return best
    }
}
