package ua.zevs.anitubetv

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import android.widget.ImageView
import okhttp3.Request

object ImageLoader {
    private val cache = object : LruCache<String, Bitmap>(24 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }

    /** [other]: where the same picture is when the site does not give it */
    fun load(view: ImageView, url: String?, other: String? = null) {
        view.tag = url
        view.setImageDrawable(null)
        if (url.isNullOrBlank()) { if (!other.isNullOrBlank()) load(view, other); return }
        cache.get(url)?.let { view.setImageBitmap(it); return }
        Bg.run({ runCatching { fetch(url) }.getOrNull() ?: other?.let { fetch(it) } }) { r ->
            val bmp = r.getOrNull() ?: return@run
            cache.put(url, bmp)
            if (view.tag == url) view.setImageBitmap(bmp)
        }
    }

    private fun fetch(url: String): Bitmap? {
        if (Net.closed(url)) return null
        val req = Request.Builder().url(url).header("User-Agent", Net.UA).apply { if (url.startsWith(Net.BASE)) header("Referer", Net.BASE + "/") }.build()
        val bytes = Net.client.newCall(req).execute().use { Net.saw(url, it.code); if (it.isSuccessful) it.body?.bytes() else null } ?: return null
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, o)
        var sample = 1
        while (o.outWidth / (sample * 2) >= 300) sample *= 2
        val o2 = BitmapFactory.Options().apply { inSampleSize = sample; inPreferredConfig = Bitmap.Config.RGB_565 }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, o2)
    }
}
