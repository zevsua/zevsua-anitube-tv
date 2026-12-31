package ua.zevs.anitubetv

import org.json.JSONObject
import org.jsoup.Jsoup
import org.jsoup.nodes.Document
import java.io.IOException
import java.net.URLEncoder

/**
 * anitube.in.ua account. The password is sent to the site once and never stored:
 * only the login cookies are kept, the same way a browser does it.
 */
object Account {
    class SessionExpired : IOException("Вхід на anitube застарів. Увійди ще раз.")

    val loggedIn: Boolean get() = Store.accountName != null
    val name: String? get() = Store.accountName

    private var syncing = false

    private fun userName(doc: Document): String? =
        doc.selectFirst("#logform div.log_ava > img, #logform .log_ava img")?.attr("alt")?.trim()?.ifBlank { null }

    fun login(user: String, password: String, done: (Result<String>) -> Unit) {
        Net.again()
        Bg.run({
            Net.clearCookies()
            val html = Net.post(
                Net.BASE + "/",
                mapOf("login" to "submit", "login_name" to user, "login_password" to password),
                mapOf("Referer" to Net.BASE + "/")
            )
            if (!Net.hasLoginCookie()) throw IOException("Сайт не прийняв логін або пароль.")
            userName(Jsoup.parse(html)) ?: userName(Jsoup.parse(Net.get(Net.BASE + "/"))) ?: user
        }) { r ->
            r.onSuccess {
                Store.accountName = it
                Store.accountCookies = Net.exportCookies()
                Store.lastSync = 0
                Store.broughtLists = emptySet()
            }.onFailure { Net.clearCookies() }
            done(r)
        }
    }

    fun logout() {
        Net.clearCookies()
        Store.accountName = null
        Store.accountCookies = emptySet()
        Store.lastSync = 0
        Store.broughtLists = emptySet()
    }

    private fun send(e: Lists.Entry) {
        val body = Net.post(
            Net.BASE + "/mylists/",
            mapOf("news_id" to e.id.toString(), "status_id" to e.status.toString()),
            mapOf("Referer" to e.url, "X-Requested-With" to "XMLHttpRequest")
        )
        val o = JSONObject(body)
        if (!o.optBoolean("success", false)) throw IOException(o.optString("message").ifBlank { "сайт не зберіг зміну" })
    }

    private fun loadList(user: String, kind: String): List<AnimeItem> {
        val base = "${Net.BASE}/mylists/" + URLEncoder.encode(user, "UTF-8").replace("+", "%20") + "/$kind/page/"
        val out = ArrayList<AnimeItem>()
        val seen = HashSet<Int>()
        var page = 1
        var max = 1
        while (page <= minOf(max, 60)) {
            val html = try { Net.get("$base$page/") } catch (e: Net.HttpError) {
                if (e.code == 404) break else throw e
            }
            val doc = Jsoup.parse(html, Net.BASE)
            max = maxOf(max, Anitube.maxPage(doc))
            val fresh = Anitube.parseList(doc).filter { it.id != 0 && seen.add(it.id) }
            if (fresh.isEmpty()) break
            out.addAll(fresh)
            page++
            Thread.sleep(1000) // the site does not like many requests at once
        }
        return out
    }

    /** Sends local changes to the site and brings the lists from it. */
    fun sync(force: Boolean, done: ((Result<Unit>) -> Unit)? = null) {
        val user = name ?: return
        if (syncing) { done?.invoke(Result.failure(IOException("Синхронізація вже триває"))); return }
        if (!force && System.currentTimeMillis() - Store.lastSync < 6 * 3600_000L) return
        if (force) Net.again()
        syncing = true
        Bg.run({
            val home = Jsoup.parse(Net.get(Net.BASE + "/"))
            if (userName(home) == null) throw SessionExpired()
            loadList(user, "watch").map { it to Lists.WATCH } + loadList(user, "will").map { it to Lists.WILL } +
                    loadList(user, "seen").map { it to Lists.SEEN }
        }) { r ->
            if (name != user) { syncing = false; return@run }
            if (r.exceptionOrNull() is SessionExpired) { syncing = false; done?.invoke(Result.failure(r.exceptionOrNull()!!)); return@run }
            val now = System.currentTimeMillis()
            val brought = Store.broughtLists
            val m = Lists.merge(Lists.all(), r.getOrNull(), { "$it" !in brought }, now)
            Lists.replace(m.entries)
            if (r.isSuccess) { Store.broughtLists = Lists.STATUSES.map { "$it" }.toSet(); Store.lastSync = now }
            push(m.push) { err ->
                syncing = false
                Store.accountCookies = Net.exportCookies()
                val e = r.exceptionOrNull() ?: err
                done?.invoke(if (e == null) Result.success(Unit) else Result.failure(e))
            }
        }
    }

    private fun push(list: List<Lists.Entry>, done: (Throwable?) -> Unit) {
        if (list.isEmpty()) { done(null); return }
        Bg.run({
            val ok = ArrayList<Lists.Entry>()
            var err: Throwable? = null
            for (e in list) {
                try { send(e); ok.add(e) } catch (x: Exception) { err = x; break }
                Thread.sleep(500)
            }
            ok to err
        }) { r ->
            r.getOrNull()?.first?.forEach { Lists.markSent(it) }
            done(r.exceptionOrNull() ?: r.getOrNull()?.second)
        }
    }

    /** Right after a change in the app. A failure is not fatal: the next sync retries it. */
    fun pushChange(id: Int, done: (Throwable?) -> Unit) {
        if (!loggedIn) { done(null); return }
        val e = Lists.all().firstOrNull { it.id == id && it.dirty } ?: run { done(null); return }
        push(listOf(e), done)
    }
}
