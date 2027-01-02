package ua.zevs.anitubetv

import android.annotation.SuppressLint
import android.app.Activity
import android.net.http.SslError
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import org.json.JSONTokener

/** What the remote control needs from a video, whoever plays it. */
interface Video {
    val position: Long
    /** 0 = not known yet */
    val duration: Long
    val playing: Boolean
    /** not paused; may still be loading */
    val wants: Boolean
    val buffered: Long
    fun seekTo(ms: Long)
    fun play()
    fun pause()
}

/**
 * An episode on the page of its own player (Moon, Fenix and others), as that player shows it, with its ad.
 * The page is not touched, only its <video> is asked where it is and told to go on, to stop or to jump.
 */
@SuppressLint("SetJavaScriptEnabled")
class PageVideo(activity: Activity, private val under: View, private val url: String, private val startAt: Long, private val on: Events) : Video {
    interface Events {
        fun ready()
        fun changed()
        fun ended()
        fun ad()
        /** [network]: there is no connection, another player would not help */
        fun failed(why: String, network: Boolean)
    }

    private var web: WebView? = null
    private var at = 0L
    private var seen = 0L
    private var opened = SystemClock.elapsedRealtime()
    private var nudges = 0
    private var settle = 0
    private var ready = false
    private var finished = false
    var width = 0; private set
    var height = 0; private set

    override var duration = 0L; private set
    override var playing = false; private set
    override var wants = true; private set
    override var buffered = 0L; private set
    /** the page is asked twice a second, in between the time goes by itself */
    override val position: Long
        get() = if (playing) (at + SystemClock.elapsedRealtime() - seen).coerceAtMost(maxOf(duration, at)) else at

    private val poll = object : Runnable {
        override fun run() {
            web?.evaluateJavascript(STATE) { r -> if (web != null) { read(r); Bg.main.removeCallbacks(this); Bg.main.postDelayed(this, 500) } }
        }
    }

    init {
        val w = WebView(activity)
        web = w
        w.settings.javaScriptEnabled = true
        w.settings.domStorageEnabled = true
        w.settings.mediaPlaybackRequiresUserGesture = false
        w.settings.userAgentString = Net.UA
        w.setBackgroundColor(0xFF000000.toInt())
        // the keys of the remote stay with us
        w.isFocusable = false
        w.isFocusableInTouchMode = false
        w.webViewClient = object : WebViewClient() {
            // ad redirects: the page of the player must stay
            override fun shouldOverrideUrlLoading(view: WebView, r: WebResourceRequest) =
                r.isForMainFrame && r.url.host != android.net.Uri.parse(url).host

            override fun onReceivedError(view: WebView, r: WebResourceRequest, e: WebResourceError) {
                if (r.isForMainFrame) fail("Немає зв'язку з плеєром", e.errorCode in listOf(ERROR_HOST_LOOKUP, ERROR_CONNECT, ERROR_TIMEOUT, ERROR_IO))
            }

            override fun onReceivedHttpError(view: WebView, r: WebResourceRequest, e: WebResourceResponse) {
                if (r.isForMainFrame) fail("Плеєр не показує цю серію", false)
            }

            override fun onReceivedSslError(view: WebView, h: SslErrorHandler, e: SslError) = h.cancel()

            /** 1 GB of memory: a heavy page may be killed by the system, the app must live on */
            override fun onRenderProcessGone(view: WebView, d: RenderProcessGoneDetail): Boolean {
                fail("Плеєру не вистачило пам'яті", false)
                return true
            }
        }
        (under.parent as ViewGroup).let { it.addView(w, it.indexOfChild(under) + 1, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)) }
        w.loadUrl(url, mapOf("Referer" to Net.BASE + "/"))
        Bg.main.postDelayed(poll, 1000)
    }

    private fun fail(why: String, network: Boolean) {
        if (web == null) return
        stop()
        on.failed(why, network)
    }

    internal fun read(answer: String?) {
        val s = try { JSONObject(JSONTokener(answer ?: "").nextValue() as String) } catch (_: Exception) { null }
        if (s?.optBoolean("ad") == true) {
            opened = SystemClock.elapsedRealtime()
            on.ad()
            return
        }
        if (s == null) {
            val waited = SystemClock.elapsedRealtime() - opened
            if (ready) return
            // many players load the video only after the big button in the middle is pressed
            if (waited > 4000 + nudges * 7000L && nudges < 5) { nudges++; tap() }
            if (waited > 45_000) fail("Плеєр мовчить", false)
            return
        }
        val was = playing
        at = s.optLong("pos")
        seen = SystemClock.elapsedRealtime()
        duration = s.optLong("dur")
        playing = !s.optBoolean("paused") && !s.optBoolean("ended")
        buffered = s.optLong("buf")
        width = s.optInt("w")
        height = s.optInt("h")
        if (!ready) {
            ready = true
            settle = 6
            // the page has its own memory of the place; ours is the one shared with the PC
            if (kotlin.math.abs(at - startAt) > 5000) seekTo(startAt)
            if (wants) play()
            on.ready()
            return
        }
        if (settle > 0) { settle--; if (kotlin.math.abs(at - startAt) > 15_000) seekTo(startAt) else if (wants && !playing) play() }
        else if (playing) wants = true else if (!s.optBoolean("wait")) wants = false
        if (was != playing) on.changed()
        if (s.optBoolean("ended") || duration - at < 600) { if (!finished) { finished = true; on.ended() } } else if (duration - at > 2000) finished = false
    }

    private fun tap() {
        val w = web ?: return
        val t = SystemClock.uptimeMillis()
        for (a in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val e = MotionEvent.obtain(t, t + if (a == MotionEvent.ACTION_UP) 60 else 0, a, w.width / 2f, w.height / 2f, 0)
            w.dispatchTouchEvent(e)
            e.recycle()
        }
    }

    private fun tell(js: String) { web?.evaluateJavascript("(()=>{const v=$FIND;if(v){$js}})()", null) }

    override fun seekTo(ms: Long) {
        at = ms; seen = SystemClock.elapsedRealtime()
        tell("v.currentTime=Math.max(0,Math.min(${ms / 1000.0},v.duration-1))")
    }

    /** by the owner's hand: the place at the start is no longer kept */
    fun jump(ms: Long) { settle = 0; seekTo(ms) }

    override fun play() { wants = true; tell("const p=v.play();if(p&&p.catch)p.catch(()=>{})") }
    override fun pause() { wants = false; settle = 0; tell("v.pause()") }

    fun sleep() { pause(); web?.onPause() }
    fun wake() { web?.onResume() }

    fun stop() {
        Bg.main.removeCallbacks(poll)
        val w = web ?: return
        web = null
        try {
            w.stopLoading()
            (w.parent as? ViewGroup)?.removeView(w)
            w.destroy()
        } catch (_: Exception) {
        }
    }

    companion object {
        /** The longest video of the page: ads are short and must not count as watching. */
        const val FIND = "(()=>{let b=null;for(const v of document.querySelectorAll('video'))if(v.duration>60&&(!b||v.duration>b.duration))b=v;return b})()"
        const val STATE = "(()=>{if([...document.querySelectorAll('video')].some(v=>v.duration>0&&v.duration<=60&&!v.paused&&!v.ended))return JSON.stringify({ad:true});" +
            "const v=$FIND;if(!v)return null;let b=0;try{for(let i=0;i<v.buffered.length;i++)if(v.buffered.start(i)<=v.currentTime+1)b=Math.max(b,v.buffered.end(i))}catch(e){}" +
            "const m=x=>Math.round((isFinite(x)?x:0)*1000);" +
            "return JSON.stringify({pos:m(v.currentTime),dur:m(v.duration),buf:m(b),paused:v.paused,ended:v.ended,wait:v.seeking||v.readyState<3,w:v.videoWidth,h:v.videoHeight})})()"
    }
}
