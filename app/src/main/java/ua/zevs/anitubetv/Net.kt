package ua.zevs.anitubetv

import android.os.Handler
import android.os.Looper
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.FormBody
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

object Net {
    const val BASE = "https://anitube.in.ua"
    const val UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"

    private val cookieStore = ConcurrentHashMap<String, MutableList<Cookie>>()

    val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .followRedirects(true)
        .cookieJar(object : CookieJar {
            override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
                val list = cookieStore.getOrPut(url.host) { mutableListOf() }
                synchronized(list) {
                    for (c in cookies) {
                        list.removeAll { it.name == c.name }
                        if (c.expiresAt > System.currentTimeMillis()) list.add(c)
                    }
                }
            }

            override fun loadForRequest(url: HttpUrl): List<Cookie> {
                val list = cookieStore[url.host] ?: return emptyList()
                synchronized(list) { return list.filter { it.matches(url) } }
            }
        })
        .build()

    class HttpError(val code: Int) : IOException("HTTP $code")

    // ---- the site closes the door for the whole home when it is asked too often: after a refusal it is left alone for a while
    class Closed(until: Long) : IOException("сайт не пускає, програма не турбує його до " + java.text.SimpleDateFormat("HH:mm", java.util.Locale.US).format(java.util.Date(until)))

    private val SILENCE = longArrayOf(30, 60, 180, 360) // minutes, each next refusal costs more
    private var refusals = 0

    private fun ofSite(url: String) = url.startsWith("$BASE/")
    fun closed(url: String): Boolean = ofSite(url) && System.currentTimeMillis() < Store.siteClosed

    @Synchronized fun saw(url: String, code: Int) {
        if (!ofSite(url)) return
        if (code == 403 || code == 429) {
            // one page may be closed for its own reasons, two in a row are about us
            if (++refusals < 2 && code == 403) return
            if (System.currentTimeMillis() < Store.siteClosed) return
            Store.siteClosed = System.currentTimeMillis() + SILENCE[Store.siteRefused.coerceIn(0, 3)] * 60_000
            Store.siteRefused++
            refusals = 1
        } else if (code < 400) { refusals = 0; if (Store.siteRefused > 0) { Store.siteRefused = 0; Store.siteClosed = 0 } }
    }

    /** The owner asks to try right now. */
    fun again() { Store.siteClosed = 0 }

    private fun send(r: Request): String {
        val url = r.url.toString()
        if (closed(url)) throw Closed(Store.siteClosed)
        client.newCall(r).execute().use {
            saw(url, it.code)
            if (!it.isSuccessful) throw HttpError(it.code)
            return it.body?.string() ?: ""
        }
    }

    // ---- account cookies of the site
    private val siteUrl = "$BASE/".toHttpUrl()
    private val siteHost = siteUrl.host

    fun clearCookies() { cookieStore.remove(siteHost) }

    fun hasLoginCookie(): Boolean {
        val list = cookieStore[siteHost] ?: return false
        synchronized(list) {
            return listOf("dle_user_id", "dle_password").all { n -> list.any { it.name == n && it.value.isNotBlank() && it.value != "deleted" } }
        }
    }

    fun exportCookies(): Set<String> {
        val list = cookieStore[siteHost] ?: return emptySet()
        synchronized(list) { return list.map { it.toString() }.toSet() }
    }

    fun importCookies(saved: Set<String>) {
        val list = saved.mapNotNull { Cookie.parse(siteUrl, it) }.toMutableList()
        if (list.isNotEmpty()) cookieStore[siteHost] = list
    }

    fun get(url: String, headers: Map<String, String> = emptyMap()): String {
        val b = Request.Builder().url(fix(url)).header("User-Agent", UA)
            .header("Accept-Language", "uk-UA,uk;q=0.9,en;q=0.6")
        headers.forEach { (k, v) -> b.header(k, v) }
        return send(b.build())
    }

    fun post(url: String, form: Map<String, String>, headers: Map<String, String> = emptyMap()): String {
        val fb = FormBody.Builder()
        form.forEach { (k, v) -> fb.add(k, v) }
        val b = Request.Builder().url(fix(url)).post(fb.build()).header("User-Agent", UA)
            .header("Accept-Language", "uk-UA,uk;q=0.9,en;q=0.6")
        headers.forEach { (k, v) -> b.header(k, v) }
        return send(b.build())
    }

    /** Makes absolute https URL from relative / protocol-relative one. */
    fun fix(url: String): String {
        val u = url.trim()
        return when {
            u.startsWith("//") -> "https:$u"
            u.startsWith("/") -> BASE + u
            u.startsWith("http://") || u.startsWith("https://") -> u
            else -> "$BASE/$u"
        }
    }
}

/** Tiny background runner. */
object Bg {
    private val pool = Executors.newFixedThreadPool(3)
    val main = Handler(Looper.getMainLooper())

    fun <T> run(work: () -> T, done: (Result<T>) -> Unit) {
        pool.execute {
            val r = runCatching(work)
            main.post { done(r) }
        }
    }
}
