package ua.zevs.anitubetv

import java.text.Normalizer

/** Which anime of Mikai is this one of anitube? The same rules as in the PC program, pc/src/ui/match.js. */
object Match {
    class Title(val id: Int, val ua: String?, val english: String?, val original: String?, val year: Int, val format: String, val poster: String?)

    /** [full]: how many of [names] are the whole name; the rest are the parts of "A / B" */
    class Name(val names: List<String>, val full: Int, var season: Int, var part: Int, val kind: String)

    private val ROMAN = mapOf("ii" to 2, "iii" to 3, "iv" to 4, "v" to 5, "vi" to 6)
    private val I = setOf(RegexOption.IGNORE_CASE)
    private val MARKS = Regex("[ʼ'’`´\"«»“”„]")
    private val OTHER = Regex("[^\\p{L}\\p{N}]+")
    private val TV = Regex("[(\\[]?\\s*(?:TV|ТБ|тб|Тб)\\s*-?\\s*(\\d)?\\s*[)\\]]", I)
    private val PART = Regex("[-–,(\\[]?\\s*(?:частина|part|кур|cour)\\s*(\\d+)\\s*[)\\]]?", I)
    private val PART2 = Regex("[-–,(\\[]?\\s*(\\d+)\\s*(?:частина|part)(?![\\p{L}])\\s*[)\\]]?", I)
    private val SEASON = Regex("[-–,(\\[]?\\s*(\\d+)(?:-?[ийа]{1,2})?\\s*сезон(?![\\p{L}])\\s*[)\\]]?", I)
    private val SEASON2 = Regex("[-–,(\\[]?\\s*(?:сезон|season)\\s*(\\d+)\\s*[)\\]]?", I)
    private val SEASON3 = Regex("[-–,(\\[]?\\s*(\\d+)(?:st|nd|rd|th)\\s*season\\s*[)\\]]?", I)
    private val PLUS = Regex("\\+\\s*(?:OVA|ОВА|ONA|спешл\\p{L}*|спецвипуск\\p{L}*|special\\p{L}*|фільм\\p{L}*)", I)
    private val OVA = Regex("(?<![\\p{L}])(?:OVA|ОВА|OAD|ОАД)(?![\\p{L}])", I)
    private val MOVIE = Regex("[(\\[]\\s*(?:фільм|movie)\\s*[)\\]]", I)
    private val LAST = Regex(" (\\d|ii|iii|iv|v|vi)$")
    private val SLASH = Regex("\\s[/|]\\s|/")

    private fun nfkc(s: String) = Normalizer.normalize(s, Normalizer.Form.NFKC)

    fun plain(s: String): String = nfkc(s.lowercase()).replace(MARKS, "").replace('ґ', 'г').replace('ё', 'е').replace(OTHER, " ").trim()

    fun read(title: String): Name {
        var t = " " + nfkc(title) + " "
        var season = 0
        var part = 0
        var kind = ""
        fun cut(re: Regex, f: (Int) -> Unit) { t = re.replace(t) { m -> f(m.groupValues.getOrNull(1)?.toIntOrNull() ?: 0); " " } }
        val isSeason = { n: Int -> if (season == 0) season = n }
        val isPart = { n: Int -> if (part == 0) part = n }
        cut(TV, isSeason)
        cut(PART, isPart)
        cut(PART2, isPart)
        cut(SEASON, isSeason)
        cut(SEASON2, isSeason)
        cut(SEASON3, isSeason)
        cut(PLUS) {}
        cut(OVA) { if (kind.isEmpty()) kind = "ova" }
        cut(MOVIE) { if (kind.isEmpty()) kind = "movie" }
        val names = LinkedHashSet<String>()
        fun put(x: String) {
            val p = plain(x)
            if (p.isEmpty()) return
            names.add(p)
            // a number at the very end is a season too: "Благословення небожителів 2"
            val m = if (season == 0) LAST.find(p) else null
            val n = m?.groupValues?.get(1)?.let { ROMAN[it] ?: it.toIntOrNull() } ?: 0
            if (n > 1) names.add(p.substring(0, m!!.range.first) + "#" + n)
        }
        put(t)
        val full = names.size
        val pieces = t.split(SLASH)
        if (pieces.size > 1) pieces.forEach { put(it) }
        return Name(names.toList(), full, season, part, kind)
    }

    private class Known(val x: Title) {
        val all = listOfNotNull(x.ua, x.english, x.original).filter { it.isNotBlank() }.map { read(it) }
        val parts: Set<Int>

        init {
            // the Ukrainian name often forgets the season that the original one tells
            val other = listOfNotNull(x.english, x.original).filter { it.isNotBlank() }.map { read(it) }
            val s = other.maxOfOrNull { it.season } ?: 0
            val p = other.maxOfOrNull { it.part } ?: 0
            for (r in all) {
                if (r.season == 0 && r.names.none { '#' in it }) r.season = s
                if (r.part == 0) r.part = p
            }
            parts = all.map { it.part }.toSet()
        }
    }

    private fun keys(r: Name, names: List<String> = r.names) = names.map { if ('#' in it) it else "$it#${maxOf(r.season, 1)}" }
    private fun bare(k: String) = k.substringBefore('#')

    class Index(list: List<Title>) {
        private val map = HashMap<String, LinkedHashSet<Any>>()
        private val parts = HashMap<String, LinkedHashSet<Any>>()
        private val of = HashMap<String, HashSet<String>>()

        init {
            for (x in list) {
                val p = Known(x)
                val group = bare(read(x.original?.ifBlank { null } ?: x.ua ?: "").names.lastOrNull() ?: "")
                for (r in p.all) {
                    for (k in keys(r, r.names.take(r.full))) map.getOrPut(k) { LinkedHashSet() }.add(p)
                    for (k in keys(r, r.names.drop(r.full))) {
                        parts.getOrPut(k) { LinkedHashSet() }.add(p)
                        of.getOrPut(bare(k)) { HashSet() }.add(group)
                    }
                }
            }
        }

        internal fun whole(r: Name): Set<Any> = keys(r, r.names.take(r.full)).flatMapTo(LinkedHashSet()) { map[it] ?: emptySet() }

        /** by one of several names; a part that different anime share ("Доля") names nobody */
        internal fun piece(r: Name): Set<Any> {
            val out = LinkedHashSet<Any>()
            fun own(k: String) = (of[bare(k)]?.size ?: 0) <= 1
            for (k in keys(r, r.names.drop(r.full))) if (own(k)) map[k]?.let { out.addAll(it) }
            for (k in keys(r)) if (own(k)) parts[k]?.let { out.addAll(it) }
            return out
        }
    }

    /** The only one that fits, or null when there are none or several. */
    fun look(title: String, index: Index): Title? {
        val mine = read(title)
        fun pick(found: Set<Any>): List<Known> {
            val l = found.map { it as Known }.filter {
                val f = it.x.format
                !(mine.kind == "movie" && f.isNotEmpty() && f != "movie") && !(mine.kind == "ova" && f.isNotEmpty() && f !in setOf("ova", "ona", "special", "movie"))
            }
            val same = l.filter { if (mine.part > 0) mine.part in it.parts else it.parts.all { p -> p == 0 } }
            return same.ifEmpty { if (mine.part < 2) l.filter { it.parts.all { p -> p < 2 } } else emptyList() }
        }
        var good = pick(index.whole(mine)).ifEmpty { pick(index.piece(mine)) }
        if (good.size > 1 && mine.kind.isEmpty()) good.filter { it.x.format == "tv" || it.x.format == "ona" }.let { if (it.size == 1) good = it }
        return good.singleOrNull()?.x
    }
}
