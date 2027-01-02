package ua.zevs.anitubetv

import android.util.Base64

data class Stream(
    val url: String,
    val headers: Map<String, String>,
    val subtitle: String? = null
)

object Extractors {

    private const val ANITUBE_REFERER = "https://anitube.in.ua/"

    /**
     * The address of the video for our own player: files, direct links, Ashdi and Tortuga, which write it on their page.
     * null inside = the others: their own page is shown instead, see PageVideo.
     */
    fun resolve(iframe: String, cb: (Stream?) -> Unit): Cancelable {
        val handle = Cancelable()
        Bg.run({ direct(iframe) }) { r -> if (!handle.cancelled) cb(r.getOrNull()) }
        return handle
    }

    private fun direct(iframe: String): Stream? {
        val lower = iframe.lowercase()
        return try {
            when {
                lower.startsWith("file://") || lower.startsWith("content://") -> Stream(iframe, emptyMap())
                Regex("\\.(m3u8|mp4)(\\?|$)").containsMatchIn(lower) ->
                    Stream(iframe, mapOf("User-Agent" to Net.UA, "Referer" to ANITUBE_REFERER))
                lower.contains("ashdi.") -> ashdi(iframe)
                lower.contains("tortuga.") -> tortuga(iframe)
                else -> null
            }
        } catch (e: Exception) {
            null
        }
    }

    private fun unescape(s: String) = s.replace("\\/", "/").replace("\\u0026", "&").trim()

    private fun ashdi(url: String): Stream? {
        val html = Net.get(url, mapOf("Referer" to ANITUBE_REFERER))
        val file = Regex("[\"']?file[\"']?\\s*:\\s*[\"']([^\"']+)[\"']").find(html)?.groupValues?.get(1)
            ?.let { unescape(it) } ?: return null
        val sub = Regex("[\"']?subtitle[\"']?\\s*:\\s*[\"']([^\"']*)[\"']").find(html)?.groupValues?.get(1)
            ?.let { unescape(it) }?.takeIf { it.isNotBlank() }
        val link = pickQuality(file) ?: return null
        if (!link.startsWith("http")) return null
        return Stream(
            link,
            mapOf("User-Agent" to Net.UA, "Referer" to "https://ashdi.vip/", "Origin" to "https://ashdi.vip"),
            sub?.let { pickQuality(it) }
        )
    }

    private fun tortuga(url: String): Stream? {
        val page = url.replace(Regex("https?://tortuga\\.[a-z]{2,4}/vod/"), "https://tortuga.tw/vod/")
        val html = Net.get(page, mapOf("Referer" to ANITUBE_REFERER))
        val enc = Regex("file:\\s*\"([^\"]*)\"").find(html)?.groupValues?.get(1) ?: return null
        val link = if (enc.startsWith("http")) enc else {
            val clean = enc.replace("=", "")
            val bytes = Base64.decode(clean, Base64.NO_WRAP or Base64.NO_PADDING)
            String(bytes, Charsets.UTF_8).reversed()
        }
        if (!link.startsWith("http")) return null
        return Stream(link, mapOf("User-Agent" to Net.UA, "Referer" to "https://tortuga.tw/", "Origin" to "https://tortuga.tw"))
    }

    /** PlayerJS strings may look like "[1080p]url1,[720p]url2". Pick the best one. */
    private fun pickQuality(file: String): String? {
        if (!file.startsWith("[")) return file.split(" or ").first().trim()
        val items = Regex("\\[([^\\]]*)\\]([^,\\[]+)").findAll(file).map {
            val q = Regex("(\\d{3,4})").find(it.groupValues[1])?.value?.toIntOrNull() ?: 0
            q to it.groupValues[2].split(" or ").first().trim()
        }.toList()
        return items.maxByOrNull { it.first }?.second
    }
}

class Cancelable {
    @Volatile var cancelled = false
    fun cancel() { cancelled = true }
}
