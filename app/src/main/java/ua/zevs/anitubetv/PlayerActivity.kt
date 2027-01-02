package ua.zevs.anitubetv

import android.net.Uri
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.widget.ProgressBar
import android.widget.TextView
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.ui.PlayerView

@OptIn(UnstableApi::class)
class PlayerActivity : TvActivity() {

    private lateinit var playerView: PlayerView
    private lateinit var loading: View
    private lateinit var loadingText: TextView
    private lateinit var bigToast: TextView
    private lateinit var osd: View
    private lateinit var osdTitle: TextView
    private lateinit var osdEpisode: TextView
    private lateinit var osdPos: TextView
    private lateinit var osdDur: TextView
    private lateinit var osdBar: ProgressBar
    private lateinit var buttons: View
    private lateinit var seekBox: View
    private lateinit var seekTime: TextView
    private lateinit var seekDelta: TextView

    private var player: ExoPlayer? = null
    private lateinit var dataSourceFactory: OkHttpDataSource.Factory
    private var resolving: Cancelable? = null
    /** the page of a player that does not go in ours; null = our own player */
    private var page: PageVideo? = null
    private val own = object : Video {
        override val position get() = player?.currentPosition ?: 0
        override val duration get() = (player?.duration ?: 0).coerceAtLeast(0)
        override val playing get() = player?.isPlaying == true
        override val wants get() = player?.playWhenReady == true
        override val buffered get() = player?.bufferedPosition ?: 0
        override fun seekTo(ms: Long) { player?.seekTo(ms) }
        override fun play() { player?.play() }
        override fun pause() { player?.pause() }
    }
    private val video: Video get() = page ?: own
    private fun seek(ms: Long) { page?.jump(ms) ?: own.seekTo(ms) }

    /** the address of the episode in the player it is played in, and the players that did not work this time */
    private var address = ""
    private val bad = HashSet<String>()

    private var index = 0
    private var currentUrl: String? = null
    private var errorState = false
    private var okDownAt = 0L
    private var okLongHandled = false

    /** where the arrows have brought us; the video itself jumps once, after the button is released */
    private var seekTarget = -1L
    private var seekFrom = 0L
    private var seekHeldSince = 0L
    private var lastSeekStep = 0L

    private var retries = 0
    private var retryPos = 0L
    private var retryWaiting = false
    private var onScreen = false
    private var playingSince = 0L

    /** the opening is skipped by itself once per episode: whoever goes back wants to see it */
    private var openingDone = false
    private var markFrom = -1

    private val commitSeek = Runnable { applySeek() }
    private val retry = Runnable { playEpisode(index, retryPos) }
    private val syncTick = object : Runnable {
        override fun run() { Sync.run(); Bg.main.postDelayed(this, 60_000) }
    }
    private val hideOsd = Runnable { if (video.playing) hideOsd() }
    private val hideToast = Runnable { bigToast.visibility = View.GONE }
    private val ticker = object : Runnable {
        override fun run() {
            updateOsd()
            saveProgress()
            autoSkip()
            if (playingSince > 0 && System.currentTimeMillis() - playingSince > 15_000) retries = 0
            Bg.main.postDelayed(this, 1000)
        }
    }
    private var tick = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Store.init(this)
        setContentView(R.layout.activity_player)

        playerView = findViewById(R.id.playerView)
        loading = findViewById(R.id.loading)
        loadingText = findViewById(R.id.loadingText)
        bigToast = findViewById(R.id.bigToast)
        osd = findViewById(R.id.osd)
        osdTitle = findViewById(R.id.osdTitle)
        osdEpisode = findViewById(R.id.osdEpisode)
        osdPos = findViewById(R.id.osdPos)
        osdDur = findViewById(R.id.osdDur)
        osdBar = findViewById(R.id.osdBar)
        buttons = findViewById(R.id.buttons)
        seekBox = findViewById(R.id.seekBox)
        seekTime = findViewById(R.id.seekTime)
        seekDelta = findViewById(R.id.seekDelta)

        if (Session.episodes.isEmpty()) { finish(); return }
        index = Session.index.coerceIn(0, Session.episodes.size - 1)

        dataSourceFactory = OkHttpDataSource.Factory(Net.client).setUserAgent(Net.UA)
        buildPlayer()
        osdTitle.text = Session.anime?.title ?: ""
        setUpButtons()
        // "open on the projector" says where to begin
        playEpisode(index, if (savedInstanceState == null) intent.getLongExtra("at", -1) else -1)
        Bg.main.post(ticker)
    }

    private fun buildPlayer() {
        val trackSelector = DefaultTrackSelector(this)
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(15_000, 40_000, 1_500, 3_000)
            .setTargetBufferBytes(48 * 1024 * 1024) // the projector has 1 GB of RAM
            .build()
        val p = ExoPlayer.Builder(this)
            .setTrackSelector(trackSelector)
            .setLoadControl(loadControl)
            .setMediaSourceFactory(DefaultMediaSourceFactory(DefaultDataSource.Factory(this, dataSourceFactory)))
            .build()
        p.setAudioAttributes(AudioAttributes.DEFAULT, true)
        p.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) {
                when (state) {
                    Player.STATE_BUFFERING -> { loadingText.text = ""; loading.visibility = View.VISIBLE }
                    Player.STATE_READY -> loading.visibility = View.GONE
                    Player.STATE_ENDED -> onEnded()
                    else -> {}
                }
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) { if (page == null) playingChanged(isPlaying) }

            override fun onVideoSizeChanged(videoSize: VideoSize) = updateEpisodeLabel()

            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) = updatePauseButton()

            override fun onPlayerError(error: PlaybackException) {
                val url = currentUrl
                // a refusal by the server (dead link) is worth two tries, a lost connection - more
                val tries = when {
                    url == null || url.startsWith("file://") -> 0
                    error.errorCode == PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS -> 2
                    error.errorCode in 2000..2999 -> RETRY_DELAYS.size
                    else -> 0
                }
                if (retries < tries) {
                    retryPos = p.currentPosition
                    loadingText.text = "Зв'язок пропав, пробую ще раз…"
                    loading.visibility = View.VISIBLE
                    scheduleRetry()
                    return
                }
                val lost = error.errorCode in 2000..2999 && error.errorCode != PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS
                if (!lost && otherPlayer(p.currentPosition)) return
                showError("Помилка відтворення: ${error.errorCodeName}\n${error.cause?.message ?: ""}")
            }
        })
        playerView.player = p
        player = p
        applyQuality()
    }

    private fun playingChanged(now: Boolean) {
        playingSince = if (now) System.currentTimeMillis() else 0
        if (!now) { showOsd(sticky = true); saveProgress(force = true) } else showOsd()
        updatePauseButton()
    }

    private fun applyQuality() {
        val p = player ?: return
        val q = Store.maxQuality
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
            .setMaxVideoSize(Int.MAX_VALUE, if (q > 0) q else Int.MAX_VALUE)
            // "best": always the top version, "auto" may take a worse one to match the connection
            .setForceHighestSupportedBitrate(q == Store.BEST)
            .build()
    }

    /** "4 серія, 1080p": shows which version of the video is really playing */
    private fun updateEpisodeLabel() {
        val pg = page
        val size = player?.videoSize
        val quality = if (currentUrl == null) null else if (pg != null) qualityName(pg.width, pg.height) else if (size != null) qualityName(size.width, size.height) else null
        osdEpisode.text = listOfNotNull(episode().name, quality).joinToString(", ")
    }

    private fun scheduleRetry() {
        retryWaiting = true
        if (onScreen) Bg.main.postDelayed(retry, RETRY_DELAYS[retries++])
    }

    private fun episode() = Session.episodes[index]

    /** startAt < 0: continue from the saved position */
    private fun playEpisode(i: Int, startAt: Long = -1, alt: String? = null) {
        if (i !in Session.episodes.indices) return
        Bg.main.removeCallbacks(retry)
        retryWaiting = false
        cancelSeek()
        if (startAt < 0) retries = 0
        saveProgress(force = true)
        resolving?.cancel()
        if (i != index || startAt < 0) { openingDone = false; markFrom = -1 }
        index = i
        Session.index = i
        errorState = false
        val ep = episode()
        address = alt ?: (if (ep.player in bad) ep.alts.firstOrNull { it.player !in bad }?.iframe else null) ?: ep.iframe
        currentUrl = null
        page?.stop()
        page = null
        player?.stop()
        updateEpisodeLabel()
        loadingText.text = "${ep.name}\nОтримую відео…"
        loading.visibility = View.VISIBLE
        showOsd(sticky = true)
        Session.anime?.let { if (!it.url.startsWith("local:")) Store.addHistory(it, ep.name, address) }

        resolving = Extractors.resolve(address) { r -> if (r != null) startStream(r, startAt) else startPage(startAt) }
    }

    /** What is the name of the player in which it is played now. */
    private fun playerName() = episode().let { e -> e.alts.firstOrNull { it.iframe == address }?.player ?: e.player }

    /** This player does not work: the same episode, from the same second, in another one. false = there is none. */
    private fun otherPlayer(at: Long): Boolean {
        val name = playerName()
        bad.add(name)
        val next = episode().alts.firstOrNull { it.player !in bad } ?: return false
        toast("$name не відповідає, пробую ${next.player}")
        playEpisode(index, if (at > 5000) at else -1, next.iframe)
        return true
    }

    /** seconds to continue from, when nobody said otherwise */
    private fun savedPlace(): Long {
        val key = episode().key
        val saved = Store.pos(key)
        val dur = Store.dur(key)
        return if (saved > 30_000 && (dur == 0L || saved < dur - 60_000)) saved else 0
    }

    private fun startPage(startAt: Long) {
        val from = if (startAt >= 0) startAt else savedPlace()
        val url = address
        loadingText.text = "${episode().name}\nВідкриваю плеєр ${playerName()}…"
        fun mine() = page != null && address == url
        try {
            page = PageVideo(this, playerView, url, from, object : PageVideo.Events {
                override fun ready() {
                    if (!mine()) return
                    currentUrl = url
                    retries = 0
                    loading.visibility = View.GONE
                    updateEpisodeLabel()
                    if (startAt < 0 && from > 0) toast("Продовжено з ${clock(from)}")
                    if (!onScreen) page?.pause()
                    showOsd()
                }
                override fun changed() { if (mine()) { playingChanged(page!!.playing); updateEpisodeLabel() } }
                override fun ended() { if (mine()) this@PlayerActivity.onEnded() }
                override fun ad() { if (mine()) { loading.visibility = View.GONE; osdEpisode.text = "Реклама плеєра, серія почнеться за мить" } }
                override fun failed(why: String, network: Boolean) {
                    if (!mine()) return
                    val at = if (currentUrl != null) page!!.position else startAt
                    saveProgress(force = true)
                    page = null
                    currentUrl = null
                    // still offline: keep trying from the same place
                    if (network && startAt >= 0 && retries in 1 until RETRY_DELAYS.size) { retryPos = startAt; scheduleRetry() }
                    else if (network || !otherPlayer(at)) showError(why)
                }
            })
        } catch (e: Exception) {
            // the system has no WebView or is updating it
            page = null
            if (!otherPlayer(startAt)) showError("Плеєр ${playerName()} на цьому пристрої не відкривається")
        }
    }

    private fun startStream(s: Stream, startAt: Long) {
        val p = player ?: return
        val props = s.headers.filterKeys { !it.equals("User-Agent", true) }
        dataSourceFactory.setDefaultRequestProperties(props)

        val uri = if (s.url.startsWith("file://")) Uri.fromFile(java.io.File(s.url.removePrefix("file://")))
        else Uri.parse(s.url)
        val b = MediaItem.Builder().setUri(uri)
        if (s.url.lowercase().contains(".m3u8")) b.setMimeType(MimeTypes.APPLICATION_M3U8)
        val sub = s.subtitle
        if (!sub.isNullOrBlank() && sub.startsWith("http")) {
            val l = sub.lowercase()
            val mime = when {
                l.contains(".vtt") -> MimeTypes.TEXT_VTT
                l.contains(".srt") -> MimeTypes.APPLICATION_SUBRIP
                l.contains(".ass") || l.contains(".ssa") -> MimeTypes.TEXT_SSA
                else -> null
            }
            if (mime != null) {
                b.setSubtitleConfigurations(
                    listOf(
                        MediaItem.SubtitleConfiguration.Builder(Uri.parse(sub))
                            .setMimeType(mime).setLanguage("uk")
                            .setSelectionFlags(C.SELECTION_FLAG_DEFAULT).build()
                    )
                )
            }
        }
        val saved = savedPlace()
        currentUrl = address
        p.setMediaItem(b.build())
        if (startAt >= 0) p.seekTo(startAt)
        else if (saved > 0) {
            p.seekTo(saved)
            toast("Продовжено з ${clock(saved)}")
        }
        p.prepare()
        p.playWhenReady = onScreen
    }

    private fun onEnded() {
        val ep = currentUrl ?: return
        val d = video.duration
        if (d > 0) Store.savePos(ep, d, d)
        if (Store.autoNext && index + 1 < Session.episodes.size) {
            toast("Наступна серія ▶")
            playEpisode(index + 1)
        } else if (index + 1 >= Session.episodes.size) {
            toast("Це остання серія")
            showOsd(sticky = true)
        } else showOsd(sticky = true)
    }

    /** asked by hand: every player deserves one more try */
    private fun again() { bad.clear(); playEpisode(index) }

    private fun showError(msg: String) {
        errorState = true
        loading.visibility = View.VISIBLE
        loadingText.text = "$msg\n\nOK: спробувати ще раз.  ↓: інша озвучка"
        showOsd(sticky = true)
    }

    // ---------------------------------------------------------------- keys

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val code = event.keyCode
        if (buttons.visibility == View.VISIBLE) panelKey(event)?.let { return it }
        val isOk = code == KeyEvent.KEYCODE_DPAD_CENTER || code == KeyEvent.KEYCODE_ENTER ||
                code == KeyEvent.KEYCODE_NUMPAD_ENTER
        if (isOk) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                if (event.repeatCount == 0) { okDownAt = System.currentTimeMillis(); okLongHandled = false }
                else if (!okLongHandled && System.currentTimeMillis() - okDownAt > 600) {
                    okLongHandled = true; showMenu()
                }
            } else if (event.action == KeyEvent.ACTION_UP && !okLongHandled) {
                if (errorState) again() else togglePause()
            }
            return true
        }
        if (event.action != KeyEvent.ACTION_DOWN) return super.dispatchKeyEvent(event)
        when (code) {
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_MEDIA_REWIND -> { seekKey(event, -1); return true }
            KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> { seekKey(event, 1); return true }
            KeyEvent.KEYCODE_DPAD_UP -> {
                if (event.repeatCount == 0) skipOpening()
                return true
            }
            KeyEvent.KEYCODE_DPAD_DOWN -> {
                if (event.repeatCount == 0) openButtons()
                return true
            }
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_SPACE, KeyEvent.KEYCODE_MEDIA_PLAY,
            KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                if (event.repeatCount == 0) togglePause(); return true
            }
            KeyEvent.KEYCODE_MEDIA_NEXT, KeyEvent.KEYCODE_CHANNEL_UP, KeyEvent.KEYCODE_PAGE_DOWN -> {
                if (event.repeatCount == 0) nextEpisode(); return true
            }
            KeyEvent.KEYCODE_MEDIA_PREVIOUS, KeyEvent.KEYCODE_CHANNEL_DOWN, KeyEvent.KEYCODE_PAGE_UP -> {
                if (event.repeatCount == 0) prevEpisode(); return true
            }
            KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_ESCAPE -> {
                // back = return to the episode / dub list (AnimeActivity)
                if (event.repeatCount == 0) { saveProgress(force = true); finish() }
                return true
            }
            KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_INFO, KeyEvent.KEYCODE_SETTINGS,
            KeyEvent.KEYCODE_GUIDE, KeyEvent.KEYCODE_TV_CONTENTS_MENU -> {
                if (event.repeatCount == 0) showMenu(); return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    // ---------------------------------------------------------------- button panel

    private fun setUpButtons() {
        fun on(id: Int, f: () -> Unit) = findViewById<View>(id).setOnClickListener { f(); keepButtons() }
        on(R.id.btnBack) { step(-Store.seekStep) }
        on(R.id.btnForward) { step(Store.seekStep) }
        on(R.id.btnPause) { if (errorState) again() else togglePause() }
        on(R.id.btnSkip) { skipOpening() }
        on(R.id.btnEpisodes) { showEpisodeList() }
        on(R.id.btnVoice) { showVoices() }
        findViewById<View>(R.id.btnVoice).visibility = if (Session.sources.size > 1) View.VISIBLE else View.GONE
    }

    /** While the buttons are open the arrows walk between them. null = not a key of the panel. */
    private fun panelKey(e: KeyEvent): Boolean? {
        val down = e.action == KeyEvent.ACTION_DOWN
        when (e.keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_DPAD_CENTER,
            KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                if (down) keepButtons()
                // "false" is important here: then the system itself moves the focus
                return super.dispatchKeyEvent(e)
            }
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_ESCAPE -> {
                if (down && e.repeatCount == 0) closeButtons()
                return true
            }
            KeyEvent.KEYCODE_DPAD_DOWN -> return true
        }
        return null
    }

    private fun openButtons() {
        buttons.visibility = View.VISIBLE
        updatePauseButton()
        keepButtons()
        findViewById<View>(if (errorState && Session.sources.size > 1) R.id.btnVoice else R.id.btnPause).requestFocus()
    }

    private fun keepButtons() {
        osd.visibility = View.VISIBLE
        updateOsd()
        Bg.main.removeCallbacks(hideOsd)
        Bg.main.postDelayed(hideOsd, 8000)
    }

    private fun closeButtons() {
        buttons.visibility = View.GONE
        showOsd()
    }

    private fun updatePauseButton() {
        val paused = !video.wants
        findViewById<TextView>(R.id.btnPause).apply {
            text = if (paused) "Далі" else "Пауза"
            setCompoundDrawablesWithIntrinsicBounds(0, if (paused) R.drawable.ic_play else R.drawable.ic_pause, 0, 0)
        }
    }

    // ---------------------------------------------------------------- seeking

    /** One press = one step; held = steps get longer with time. */
    private fun seekKey(e: KeyEvent, direction: Int) {
        val now = System.currentTimeMillis()
        if (e.repeatCount == 0) seekHeldSince = now
        else if (now - lastSeekStep < 110) return
        lastSeekStep = now
        val held = now - seekHeldSince
        step(direction * Store.seekStep * when { held > 4000 -> 3; held > 1800 -> 2; else -> 1 })
    }

    private fun step(seconds: Int) {
        if (currentUrl == null) return
        val dur = video.duration.takeIf { it > 0 } ?: Long.MAX_VALUE
        if (seekTarget < 0) { seekFrom = video.position; seekTarget = seekFrom }
        seekTarget = (seekTarget + seconds * 1000L).coerceIn(0, maxOf(0, dur - 1000))
        val delta = (seekTarget - seekFrom) / 1000
        val abs = kotlin.math.abs(delta)
        seekTime.text = (if (delta < 0) "« " else "» ") + clock(seekTarget)
        seekDelta.text = (if (delta < 0) "−" else "+") + (if (abs >= 60) "${abs / 60} хв ${abs % 60} с" else "$abs с")
        seekBox.visibility = View.VISIBLE
        bigToast.visibility = View.GONE
        if (buttons.visibility == View.VISIBLE) keepButtons() else showOsd()
        Bg.main.removeCallbacks(commitSeek)
        Bg.main.postDelayed(commitSeek, 550)
    }

    private fun applySeek() {
        val t = seekTarget
        cancelSeek()
        if (t >= 0 && currentUrl != null) seek(t)
        updateOsd()
    }

    private fun cancelSeek() {
        Bg.main.removeCallbacks(commitSeek)
        seekTarget = -1
        seekBox.visibility = View.GONE
    }

    private fun skipOpening() {
        if (currentUrl == null) return
        val o = opening()
        val len = if (o != null) o.b - o.a else Store.skipLen
        val from = if (seekTarget >= 0) seekTarget else video.position
        openingDone = true
        cancelSeek()
        val dur = video.duration.takeIf { it > 0 } ?: Long.MAX_VALUE
        val inside = o != null && from >= (o.a - 5) * 1000L && from < (o.b - 1) * 1000L
        val target = (if (inside) o!!.b * 1000L else from + len * 1000L).coerceAtMost(maxOf(0, dur - 1000))
        seek(target)
        toast("Опенінг пропущено, ${clock(target)}")
        showOsd()
    }

    private fun opening() = Session.anime?.let { Store.opening(it.id) }

    private fun autoSkip() {
        val p = video
        val o = opening() ?: return
        if (!o.auto || openingDone || markFrom >= 0 || seekTarget >= 0 || currentUrl == null || !p.playing) return
        val pos = p.position / 1000
        if (pos < o.a || pos >= o.b - 3 || p.duration / 1000 < o.b + 60) return
        openingDone = true
        seek(o.b * 1000L)
        toast("Опенінг пропущено")
    }

    /** First the beginning, then the end. */
    private fun markOpening(pos: Int) {
        val a = markFrom
        val id = Session.anime?.id ?: return
        when {
            a < 0 || pos <= a || pos - a > 300 -> { markFrom = pos; toast("Початок: ${clock(pos * 1000L)}. Відкрий меню ще раз у кінці опенінгу") }
            pos - a < 10 -> toast("Закоротко. Познач кінець опенінгу")
            else -> {
                markFrom = -1
                openingDone = true
                Store.setOpening(id, Store.Opening(a, pos, true, 0))
                toast("Опенінг ${clock(a * 1000L)}–${clock(pos * 1000L)}, далі пропускатиму сам")
            }
        }
    }

    private fun togglePause() {
        val p = video
        // "wants", not "playing": the button must work while the video is still loading too
        if (p.wants) { p.pause(); toast("❚❚  Пауза") } else { p.play(); toast("▶") }
        updatePauseButton()
        if (buttons.visibility != View.VISIBLE) showOsd(sticky = !p.wants)
    }

    private fun nextEpisode() {
        if (index + 1 < Session.episodes.size) playEpisode(index + 1) else toast("Це остання серія")
    }

    private fun prevEpisode() {
        if (index > 0) playEpisode(index - 1) else toast("Це перша серія")
    }

    private fun showMenu() {
        val rows = arrayListOf(
            Row("Наступна серія") to { nextEpisode() },
            Row("Попередня серія") to { prevEpisode() },
            Row("Усі серії") to { showEpisodeList() }
        )
        if (Session.sources.size > 1) rows.add(Row("Озвучка") to { showVoices() })
        // the place when the menu was opened, not when the button was found in it
        val here = (video.position / 1000).toInt()
        val id = Session.anime?.id ?: 0
        if (id != 0 && currentUrl != null) {
            rows.add((if (markFrom < 0) Row("Опенінг починається тут", clock(here * 1000L)) else Row("Опенінг закінчується тут", clock(here * 1000L))) to { markOpening(here) })
            opening()?.let { o ->
                rows.add(Row("Автопропуск опенінгу", if (o.auto) "так" else "ні") to { Store.setOpening(id, Store.Opening(o.a, o.b, !o.auto, 0)); toast(if (o.auto) "Не пропускатиму" else "Пропускатиму сам") })
                rows.add(Row("Забути позначки опенінгу") to { Store.setOpening(id, null); toast("Позначки прибрано") })
            }
        }
        rows.add(Row("З початку серії") to { seek(0); toast("З початку") })
        Session.anime?.takeIf { it.id != 0 }?.let { a ->
            rows.add(Row("Мій список", Lists.name(Lists.status(a.id)) ?: "") to { MainActivity.askList(this, a) {} })
        }
        rows.add(Row("Налаштування") to { MainActivity.showSettings(this) { applyQuality() } })
        rows.add(Row("Вийти до аніме") to { finish() })
        SidePanel.show(this, episode().name, rows.map { it.first }) { rows[it].second() }
    }

    private fun showEpisodeList() {
        val rows = Session.episodes.mapIndexed { i, e ->
            Row(e.name, when {
                i == index -> "▶ зараз"
                Store.isWatched(e.key) -> "✓ готово"
                else -> ""
            })
        }
        SidePanel.show(this, "Серії", rows, index) { playEpisode(it) }
    }

    /** Another dub of the same episode, from the same second. */
    private fun showVoices() {
        val sources = Session.sources
        val rows = sources.mapIndexed { i, s -> s.row().let { if (i == Session.source) it.copy(meta = "▶ " + it.meta) else it } }
        SidePanel.show(this, "Озвучка", rows, Session.source) { i ->
            if (i == Session.source) return@show
            val number = EpisodeAdapter.shortName(episode().name)
            val eps = sources[i].episodes
            val same = eps.indexOfFirst { EpisodeAdapter.shortName(it.name) == number }
            if (same < 0) { toast("Тут ще немає цієї серії"); return@show }
            val pos = if (currentUrl != null) video.position else -1
            saveProgress(force = true)
            currentUrl = null
            Session.source = i
            Session.episodes = eps
            index = same
            Session.anime?.let { Store.setLastSource(it.id, sources[i].id) }
            retries = 0
            bad.clear() // chosen by hand: try them again
            playEpisode(same, if (pos > 5000) pos else -1)
        }
    }

    // ---------------------------------------------------------------- OSD

    private fun hideOsd() {
        osd.visibility = View.GONE
        buttons.visibility = View.GONE
    }

    private fun showOsd(sticky: Boolean = false) {
        osd.visibility = View.VISIBLE
        updateOsd()
        Bg.main.removeCallbacks(hideOsd)
        if (!sticky) Bg.main.postDelayed(hideOsd, 4000)
    }

    private fun updateOsd() {
        if (osd.visibility != View.VISIBLE) return
        val p = video
        val dur = p.duration
        val pos = if (seekTarget >= 0) seekTarget else p.position
        osdPos.text = clock(pos)
        osdDur.text = if (dur > 0) clock(dur) else "--:--"
        osdBar.progress = if (dur > 0) (pos * 1000 / dur).toInt() else 0
        osdBar.secondaryProgress = if (dur > 0) (p.buffered * 1000 / dur).toInt() else 0
    }

    private fun toast(text: String) {
        bigToast.text = text
        bigToast.visibility = View.VISIBLE
        Bg.main.removeCallbacks(hideToast)
        Bg.main.postDelayed(hideToast, 1300)
    }

    private fun saveProgress(force: Boolean = false) {
        tick++
        if (!force && tick % 5 != 0) return
        val url = currentUrl ?: return
        val dur = video.duration
        val pos = video.position
        if (dur > 0 && pos > 0) Store.savePos(url, pos, dur)
    }

    override fun onPause() {
        super.onPause()
        onScreen = false
        Bg.main.removeCallbacks(syncTick)
        Bg.main.removeCallbacks(retry)
        saveProgress(force = true)
        player?.pause()
        page?.sleep()
        Sync.run()
    }

    override fun onResume() {
        super.onResume()
        onScreen = true
        page?.wake()
        Bg.main.postDelayed(syncTick, 60_000)
        if (retryWaiting) Bg.main.postDelayed(retry, 500)
    }

    override fun onDestroy() {
        super.onDestroy()
        Bg.main.removeCallbacks(ticker)
        Bg.main.removeCallbacks(hideOsd)
        Bg.main.removeCallbacks(hideToast)
        Bg.main.removeCallbacks(retry)
        Bg.main.removeCallbacks(commitSeek)
        resolving?.cancel()
        page?.stop()
        page = null
        player?.release()
        player = null
    }

    companion object {
        /** by width too: wide films are 1920x800 and still count as 1080p */
        fun qualityName(w: Int, h: Int): String? {
            val lines = maxOf(h, w * 9 / 16)
            return if (lines <= 0) null else "${listOf(2160, 1440, 1080, 720, 480, 360, 240).minByOrNull { kotlin.math.abs(it - lines) }}p"
        }

        private val RETRY_DELAYS = longArrayOf(2_000, 4_000, 8_000, 15_000, 15_000, 20_000)
    }
}
