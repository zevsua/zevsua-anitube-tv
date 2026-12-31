package ua.zevs.anitubetv

import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.ImageView
import android.widget.TextView
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.RecyclerView

class AnimeActivity : TvActivity() {

    private lateinit var message: TextView
    private lateinit var loading: View
    private lateinit var play: View
    private lateinit var episodesPanel: View
    private lateinit var aboutPanel: View
    private lateinit var episodes: RecyclerView
    private lateinit var episodesAdapter: EpisodeAdapter

    private var details: Details? = null
    private var current = 0
    private lateinit var item: AnimeItem

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Store.init(this)
        setContentView(R.layout.activity_anime)

        val url = intent.getStringExtra("url") ?: run { finish(); return }
        item = AnimeItem(Anitube.animeId(url), intent.getStringExtra("title") ?: "", url, intent.getStringExtra("poster"))

        message = findViewById(R.id.message)
        loading = findViewById(R.id.loading)
        play = findViewById(R.id.play)
        episodesPanel = findViewById(R.id.episodesPanel)
        aboutPanel = findViewById(R.id.aboutPanel)
        episodes = findViewById(R.id.episodes)

        findViewById<TextView>(R.id.title).text = item.title
        ImageLoader.load(findViewById(R.id.poster), item.poster, Store.link(item.id)?.poster)

        episodesAdapter = EpisodeAdapter(::play)
        episodes.layoutManager = GridLayoutManager(this, 6)
        episodes.adapter = episodesAdapter
        episodes.itemAnimator = null

        play.setOnClickListener { play(nextIndex()) }
        findViewById<View>(R.id.all).setOnClickListener { showAll() }
        findViewById<View>(R.id.voice).setOnClickListener { askVoice() }
        findViewById<View>(R.id.mark).setOnClickListener { MainActivity.askList(this, item) { refresh() } }
        findViewById<View>(R.id.about).setOnClickListener {
            aboutPanel.visibility = View.VISIBLE
            aboutPanel.requestFocus()
        }
        load()
    }

    override fun onResume() {
        super.onResume()
        // the dub could be switched in the player
        details?.let { d ->
            Catalog.find(d.sources, Store.lastSource(d.id)).let { if (it >= 0) current = it }
        }
        refresh()
        if (episodesPanel.visibility == View.VISIBLE) showAll()
        Sync.onChange = {
            details?.let { d -> Catalog.find(d.sources, Store.lastSource(d.id)).let { if (it >= 0) current = it } }
            refresh()
        }
        Sync.run()
    }

    override fun onPause() {
        super.onPause()
        Sync.onChange = null
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        when {
            aboutPanel.visibility == View.VISIBLE -> { aboutPanel.visibility = View.GONE; findViewById<View>(R.id.about).requestFocus() }
            episodesPanel.visibility == View.VISIBLE -> {
                episodesPanel.visibility = View.GONE
                findViewById<View>(R.id.main).visibility = View.VISIBLE
                findViewById<View>(R.id.all).requestFocus()
            }
            else -> {
                @Suppress("DEPRECATION")
                super.onBackPressed()
            }
        }
    }

    private fun load() {
        loading.visibility = View.VISIBLE
        message.visibility = View.GONE
        refresh()
        findViewById<View>(R.id.mark).requestFocus()
        Bg.run({ Catalog.details(item) }) { r ->
            if (isDestroyed) return@run
            loading.visibility = View.GONE
            r.onSuccess { d ->
                details = d
                if (item.title.isBlank()) {
                    item = item.copy(title = d.title)
                    findViewById<TextView>(R.id.title).text = d.title
                }
                if (item.poster == null && d.poster != null) {
                    item = item.copy(poster = d.poster)
                    ImageLoader.load(findViewById<ImageView>(R.id.poster), d.poster)
                } else if (findViewById<ImageView>(R.id.poster).drawable == null) ImageLoader.load(findViewById(R.id.poster), item.poster, d.poster)
                findViewById<TextView>(R.id.description).text = d.description
                current = Catalog.chosen(d)
                refresh()
                if (d.sources.isEmpty()) {
                    message.text = "Серій поки немає, або сайт показує їх лише після входу."
                    message.visibility = View.VISIBLE
                } else play.requestFocus()
            }.onFailure {
                message.text = "Помилка: ${it.message}\nНатисни OK, щоб повторити."
                message.visibility = View.VISIBLE
                message.isFocusable = true
                message.setOnClickListener { Net.again(); load() }
                message.requestFocus()
            }
        }
    }

    private fun source(): Source? = details?.sources?.getOrNull(current)

    /** The episode that was started, else the first one after the last watched, else the first. */
    private fun nextIndex(): Int {
        val eps = source()?.episodes ?: return 0
        val lastTouched = eps.indexOfLast { Store.isWatched(it.iframe) || Store.isStarted(it.iframe) }
        return when {
            lastTouched < 0 -> 0
            Store.isStarted(eps[lastTouched].iframe) -> lastTouched
            lastTouched + 1 < eps.size -> lastTouched + 1
            else -> lastTouched
        }
    }

    private fun refresh() {
        fun meta(id: Int, t: String) { findViewById<TextView>(id).text = t }
        val src = source()
        val has = src != null && src.episodes.isNotEmpty()
        for (id in listOf(R.id.play, R.id.all, R.id.voice)) findViewById<View>(id).visibility = if (has) View.VISIBLE else View.GONE
        findViewById<View>(R.id.about).visibility = if (details?.description.isNullOrBlank()) View.GONE else View.VISIBLE
        findViewById<View>(R.id.mark).visibility = if (item.id == 0) View.GONE else View.VISIBLE
        meta(R.id.markMeta, Lists.name(Lists.status(item.id)) ?: "немає")
        val top = findViewById<TextView>(R.id.meta)
        top.visibility = if (has) View.VISIBLE else View.GONE
        if (src == null || !has) return
        val eps = src.episodes
        val i = nextIndex()
        val ep = eps[i]
        val short = EpisodeAdapter.shortName(ep.name)
        val name = if (short.firstOrNull()?.isDigit() == true && short.length <= 5) "серію $short" else ep.name
        val started = Store.isStarted(ep.iframe)
        findViewById<TextView>(R.id.playText).text = (if (started) "Продовжити " else "Дивитися ") + name
        meta(R.id.playMeta, if (started) "з ${clock(Store.pos(ep.iframe))}" else "")
        meta(R.id.allMeta, eps.size.toString())
        meta(R.id.voiceMeta, src.row().let { if (it.meta.isEmpty()) it.title else "${it.title}, ${it.meta}" })
        val watched = eps.count { Store.isWatched(it.iframe) }
        top.text = if (watched > 0) "Переглянуто $watched з ${eps.size}" else "Серій: ${eps.size}"
    }

    private fun showAll() {
        val src = source() ?: return
        findViewById<TextView>(R.id.episodesTitle).text = item.title
        episodesAdapter.set(src.episodes)
        // hidden, otherwise the arrows could move the focus behind the panel
        findViewById<View>(R.id.main).visibility = View.INVISIBLE
        episodesPanel.visibility = View.VISIBLE
        episodes.focusRow(nextIndex())
    }

    private fun askVoice() {
        val d = details ?: return
        SidePanel.show(this, "Озвучка", d.sources.map { s -> s.row().let { it.copy(meta = listOf(it.meta, "${s.episodes.size}").filter { t -> t.isNotEmpty() }.joinToString(" · ")) } }, current) {
            current = it
            Store.setLastSource(d.id, d.sources[it].id)
            refresh()
        }
    }

    private fun play(pos: Int) {
        val d = details ?: return
        val src = source() ?: return
        if (pos !in src.episodes.indices) return
        Store.setLastSource(d.id, src.id)
        Session.anime = item.copy(title = item.title.ifBlank { d.title })
        Session.sources = d.sources
        Session.source = current
        Session.episodes = src.episodes
        Session.index = pos
        startActivity(Intent(this, PlayerActivity::class.java))
    }
}
