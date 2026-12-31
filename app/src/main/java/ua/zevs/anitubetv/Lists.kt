package ua.zevs.anitubetv

import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

/** "Переглядаю", "Заплановано" and "Подивився". Status codes are the ones anitube.in.ua uses for its own lists. */
object Lists {
    const val NONE = 0
    const val WILL = 2
    const val WATCH = 3
    const val SEEN = 4
    /** in the order of the menus */
    val STATUSES = listOf(WATCH, WILL, SEEN)

    data class Entry(
        val id: Int,
        val title: String,
        val url: String,
        val poster: String?,
        val status: Int,
        /** when it was added; 0 = came from the site, which doesn't tell the date */
        val added: Long,
        /** not sent to the site yet */
        val dirty: Boolean,
        /** changed while logged out */
        val offline: Boolean
    ) {
        fun item() = AnimeItem(id, title, url, poster)
    }

    private var cache: ArrayList<Entry>? = null

    fun name(status: Int): String? = when (status) {
        WATCH -> "Переглядаю"
        WILL -> "Заплановано"
        SEEN -> "Подивився"
        else -> null
    }

    fun toJson(list: List<Entry>): String {
        val arr = JSONArray()
        list.forEach {
            arr.put(
                JSONObject().put("id", it.id).put("title", it.title).put("url", it.url)
                    .put("poster", it.poster ?: "").put("status", it.status).put("added", it.added)
                    .put("dirty", it.dirty).put("offline", it.offline)
            )
        }
        return arr.toString()
    }

    fun fromJson(s: String): ArrayList<Entry> {
        val out = ArrayList<Entry>()
        val arr = try { JSONArray(s) } catch (e: Exception) { return out }
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.add(
                Entry(
                    o.optInt("id"), o.optString("title"), o.optString("url"), o.optString("poster").ifBlank { null },
                    o.optInt("status"), o.optLong("added"), o.optBoolean("dirty"), o.optBoolean("offline")
                )
            )
        }
        return out
    }

    /** Main thread only, like everything that changes the lists. */
    fun all(): List<Entry> = cache ?: fromJson(Store.listsJson).also { cache = it }

    fun replace(list: List<Entry>) {
        if (Sync.on) tellSync(all(), list)
        save(list)
    }

    /** What changed for the user goes to the PC as well, whoever changed it: a button here or the site. */
    private fun tellSync(old: List<Entry>, new: List<Entry>) {
        val was = old.associateBy { it.id }
        val now = new.associateBy { it.id }
        for (e in new) if ((was[e.id]?.status ?: NONE) != e.status) Sync.put("l:${e.id}", Sync.list(e), maxOf(1L, e.added))
        for (e in old) if (e.status != NONE && e.id !in now) Sync.put("l:${e.id}", Sync.list(e.copy(status = NONE, added = System.currentTimeMillis())))
    }

    /** A change made on the PC. If there is an account here, it will be passed on to the site too. */
    fun fromSync(item: AnimeItem, status: Int, added: Long) {
        val old = all().firstOrNull { it.id == item.id }
        val rest = all().filter { it.id != item.id }
        val same = (old?.status ?: NONE) == status
        val entry = when {
            same && old != null -> old.copy(added = added)
            status == NONE && (!Account.loggedIn || item.id < 0) -> null
            else -> Entry(item.id, item.title, item.url, item.poster ?: old?.poster, status, added, item.id > 0, !Account.loggedIn)
        }
        save(if (entry == null) rest else listOf(entry) + rest)
    }

    private fun save(list: List<Entry>) {
        cache = ArrayList(list)
        Store.listsJson = toJson(list)
    }

    fun status(id: Int): Int = all().firstOrNull { it.id == id }?.status ?: NONE

    fun set(item: AnimeItem, status: Int, now: Long = System.currentTimeMillis()) {
        if (item.id == 0) return
        val old = all().firstOrNull { it.id == item.id }
        if ((old?.status ?: NONE) == status) return
        val rest = all().filter { it.id != item.id }
        // a removed title stays (hidden) until the site knows about it
        // the site knows nothing of what only Mikai has (a number below zero)
        val entry = if (status == NONE && (!Account.loggedIn || item.id < 0)) null
        else Entry(item.id, item.title, item.url, item.poster ?: old?.poster, status, now, item.id > 0, !Account.loggedIn)
        replace(if (entry == null) rest else listOf(entry) + rest)
    }

    /** days: 0 = any time, 1 = today, otherwise the last N days. */
    fun filter(list: List<Entry>, status: Int, days: Int, newestFirst: Boolean, now: Long = System.currentTimeMillis()): List<Entry> {
        val ofStatus = list.filter { it.status == status }
        val dated = ofStatus.filter { it.added > 0 }
        val from = when (days) {
            0 -> 0L
            1 -> Calendar.getInstance().apply {
                timeInMillis = now
                set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
            }.timeInMillis
            else -> now - days * 86_400_000L
        }
        val shown = dated.filter { it.added >= from }
        val sorted = if (newestFirst) shown.sortedByDescending { it.added } else shown.sortedBy { it.added }
        return if (days == 0) sorted + ofStatus.filter { it.added <= 0 } else sorted
    }

    class Merge(val entries: List<Entry>, val push: List<Entry>)

    /**
     * Joins local lists with the ones from the site. Never deletes anything locally: a half-loaded
     * page must not wipe the lists. remote = null when the site lists could not be read.
     */
    fun merge(local: List<Entry>, remote: List<Pair<AnimeItem, Int>>?, firstSync: (Int) -> Boolean, now: Long): Merge {
        if (remote == null) return Merge(local, local.filter { it.dirty && !it.offline })
        val byId = LinkedHashMap<Int, Pair<AnimeItem, Int>>()
        remote.forEach { if (it.first.id != 0) byId[it.first.id] = it }
        val out = ArrayList<Entry>()
        val push = ArrayList<Entry>()
        for (e in local) {
            val r = byId.remove(e.id)
            when {
                e.id < 0 -> out.add(e)
                !e.dirty -> out.add(if (r != null && r.second != e.status) e.copy(status = r.second, added = now) else e)
                r != null && r.second == e.status -> out.add(e.copy(dirty = false, offline = false))
                // chosen on the projector before logging in, but further along on the site (planned < watching < seen)
                e.offline && r != null && e.status != NONE && r.second > e.status -> out.add(e.copy(status = r.second, added = 0, dirty = false, offline = false))
                e.status == NONE && r == null -> {}
                else -> { out.add(e); push.add(e) }
            }
        }
        for ((item, status) in byId.values) {
            out.add(Entry(item.id, item.title, item.url, item.poster, status, if (firstSync(status)) 0 else now, false, false))
        }
        return Merge(out, push)
    }

    /** The site accepted [sent]: forget the "dirty" mark unless it was changed again meanwhile. */
    fun markSent(sent: Entry) {
        val cur = all().firstOrNull { it.id == sent.id } ?: return
        if (cur.status != sent.status) return
        replace(
            if (sent.status == NONE) all().filter { it.id != sent.id }
            else all().map { if (it.id == sent.id) it.copy(dirty = false, offline = false) else it }
        )
    }
}
