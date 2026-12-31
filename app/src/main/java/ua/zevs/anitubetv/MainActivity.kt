package ua.zevs.anitubetv

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.app.AlertDialog
import android.widget.EditText
import android.widget.ImageView
import android.widget.TextView
import android.widget.Toast
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MainActivity : TvActivity() {

    /** [status]: which of my lists the tab shows */
    private enum class Tab(val id: Int, val status: Int = Lists.NONE) {
        CONTINUE(R.id.tabContinue), NEW(R.id.tabNew), SEASONS(R.id.tabSeasons), WATCH(R.id.tabWatch, Lists.WATCH),
        WILL(R.id.tabWill, Lists.WILL), SEEN(R.id.tabSeen, Lists.SEEN), SEARCH(R.id.tabSearch);

        val mine get() = status != Lists.NONE
    }

    private lateinit var tabs: TabsRow
    private lateinit var list: RecyclerView
    private lateinit var filter: TextView
    private lateinit var message: TextView
    private lateinit var progress: View
    private lateinit var preview: View
    private lateinit var previewPoster: ImageView
    private lateinit var previewMeta: TextView
    private lateinit var previewTitle: TextView
    private lateinit var adapter: RowAdapter

    private var tab = Tab.NEW
    private var items = ArrayList<AnimeItem>()
    /** grows with every opened list: answers for a list that is no longer open are dropped */
    private var request = 0
    private var page = 0
    private var loadingMore = false
    private var endReached = false
    private var season = ""
    private var query = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Store.init(this)
        setContentView(R.layout.activity_main)
        tabs = findViewById(R.id.tabs)
        list = findViewById(R.id.list)
        filter = findViewById(R.id.filter)
        message = findViewById(R.id.message)
        progress = findViewById(R.id.progress)
        preview = findViewById(R.id.preview)
        previewPoster = findViewById(R.id.previewPoster)
        previewMeta = findViewById(R.id.previewMeta)
        previewTitle = findViewById(R.id.previewTitle)

        adapter = RowAdapter({ openAnime(items[it]) }, ::askItem, ::onRowFocus)
        list.layoutManager = LinearLayoutManager(this)
        list.adapter = adapter
        list.itemAnimator = null

        findViewById<View>(R.id.tabContinue).setOnClickListener { showContinue() }
        findViewById<View>(R.id.tabNew).setOnClickListener { showLatest() }
        findViewById<View>(R.id.tabSeasons).setOnClickListener { showSeason(season.ifBlank { Anitube.seasons(1).first() }) }
        Tab.values().filter { it.mine }.forEach { t -> findViewById<View>(t.id).setOnClickListener { showMyList(t) } }
        findViewById<View>(R.id.tabSearch).setOnClickListener { askSearch() }
        findViewById<View>(R.id.tabSettings).setOnClickListener { showSettings(this) }
        filter.setOnClickListener { if (tab == Tab.SEASONS) askSeason() else if (tab == Tab.SEARCH) askSearch() else askPeriod() }

        if (!openFrom(intent)) { if (Store.history().isEmpty()) showLatest() else showContinue() }
        Account.sync(force = false) { r -> onSynced(r) }
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        openFrom(intent)
    }

    private fun openFrom(i: Intent?): Boolean {
        val s = i?.getStringExtra("season") ?: return false
        showSeason(s.ifBlank { Anitube.seasons(1).first() })
        return true
    }

    override fun onResume() {
        super.onResume()
        // the lists could change on the anime page
        refreshMine()
        Sync.onChange = { refreshMine() }
        Sync.run()
    }

    override fun onPause() {
        super.onPause()
        Sync.onChange = null
    }

    private fun refreshMine() {
        if (tab == Tab.CONTINUE) {
            refreshLocal(Store.history()) { it.info ?: "" }
            if (items.isNotEmpty()) message.visibility = View.GONE
        }
        if (tab.mine) fillMyList(focus = false)
    }

    /** Back: list -> tabs -> exit. */
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (!tabs.hasFocus()) findViewById<View>(tab.id).requestFocus()
        else {
            @Suppress("DEPRECATION")
            super.onBackPressed()
        }
    }

    // ---------------------------------------------------------------- lists

    /** Clears the screen for another list and returns the number of the request. */
    private fun open(t: Tab, filterText: String?): Int {
        tab = t
        Tab.values().forEach { findViewById<View>(it.id).isSelected = it == t }
        filter.text = filterText ?: ""
        filter.visibility = if (filterText == null) View.GONE else View.VISIBLE
        message.visibility = View.GONE
        progress.visibility = View.GONE
        loadingMore = false
        items = ArrayList()
        adapter.set(emptyList())
        preview.visibility = View.INVISIBLE
        return ++request
    }

    private fun fill(list: List<AnimeItem>, meta: (AnimeItem) -> String) {
        items = ArrayList(list)
        adapter.set(list.map { Row(it.title, meta(it)) })
        if (list.isEmpty()) preview.visibility = View.INVISIBLE
    }

    private fun load(id: Int, empty: String, work: () -> List<AnimeItem>, done: ((List<AnimeItem>) -> Unit)? = null) {
        progress.visibility = View.VISIBLE
        Bg.run(work) { r ->
            if (id != request) return@run
            progress.visibility = View.GONE
            r.onSuccess {
                fill(it) { a -> a.episodes ?: "" }
                done?.invoke(it)
                if (it.isEmpty()) showMessage(empty) else this.list.focusRow(0)
            }.onFailure { showError(it) }
        }
    }

    private fun showContinue() {
        open(Tab.CONTINUE, null)
        fill(Store.history()) { it.info ?: "" }
        if (items.isEmpty()) showMessage("Тут з'явиться те, що ти почав дивитися.") else list.focusRow(0)
    }

    private fun showLatest() {
        open(Tab.NEW, null)
        page = 0
        endReached = false
        loadMore()
    }

    private fun loadMore() {
        if (tab != Tab.NEW || loadingMore || endReached) return
        loadingMore = true
        val id = request
        val next = page + 1
        message.visibility = View.GONE
        if (items.isEmpty()) progress.visibility = View.VISIBLE
        Bg.run({ Catalog.latest(next) }) { r ->
            if (id != request) return@run
            loadingMore = false
            progress.visibility = View.GONE
            r.onSuccess { got ->
                page = next
                val known = items.map { it.url }.toHashSet()
                val fresh = got.filter { it.url !in known }
                val first = items.isEmpty()
                if (fresh.isEmpty()) endReached = true
                items.addAll(fresh)
                adapter.add(fresh.map { Row(it.title, it.episodes ?: "") })
                if (first) { if (items.isEmpty()) showError(IOException("сайт не повернув жодного аніме")) else list.focusRow(0) }
            }.onFailure { if (items.isEmpty()) showError(it) }
        }
    }

    private fun sortName(s: String) = if (s == "rating") "за рейтингом" else "за переглядами"

    private fun showSeason(tag: String) {
        season = tag
        val sort = Store.seasonSort
        val id = open(Tab.SEASONS, "$tag, ${sortName(sort)}")
        load(id, "За сезон «$tag» поки нічого немає.", { Catalog.season(tag, sort) })
    }

    private fun askSeason() {
        val seasons = Anitube.seasons(12)
        val rows = listOf(Row("Сортування", if (Store.seasonSort == "rating") "рейтинг" else "перегляди")) +
                seasons.mapIndexed { i, s -> Row(s, if (i == 0) "зараз" else "") }
        SidePanel.show(this, "Сезон", rows, seasons.indexOf(season) + 1) { i ->
            if (i == 0) Store.seasonSort = if (Store.seasonSort == "rating") "news_read" else "rating"
            showSeason(if (i == 0) season else seasons[i - 1])
        }
    }

    // ---- my lists

    private fun showMyList(t: Tab) {
        open(t, "")
        fillMyList(focus = true)
        Account.sync(force = false) { r -> onSynced(r) }
    }

    private fun fillMyList(focus: Boolean) {
        filter.text = "Додано: " + periodName(Store.listDays) + if (Store.listNewestFirst) ", спершу нові" else ", спершу давні"
        val entries = Lists.filter(Lists.all(), tab.status, Store.listDays, Store.listNewestFirst)
        val byId = entries.associateBy { it.id }
        message.visibility = View.GONE
        refreshLocal(entries.map { it.item() }, focus) { dateName(byId.getValue(it.id).added) }
        if (entries.isEmpty()) {
            val any = Lists.all().any { it.status == tab.status }
            showMessage(
                if (any) "За цей час нічого не додано. Вибери інший період у фільтрі вище."
                else "Список порожній. Утримуй OK на будь-якому аніме, щоб додати його сюди.", focusable = false
            )
            if (focus) filter.post { filter.requestFocus() }
        }
    }

    /** Replaces the rows; keeps the focused title in place when the list was already open. */
    private fun refreshLocal(fresh: List<AnimeItem>, focus: Boolean = false, meta: (AnimeItem) -> String) {
        val rows = fresh.map { Row(it.title, meta(it)) }
        if (!focus && rows == adapter.rows) return
        val had = list.hasFocus()
        val pos = list.focusedChild?.let { list.getChildAdapterPosition(it) } ?: 0
        fill(fresh, meta)
        if (focus) list.focusRow(0)
        else if (had) { if (fresh.isEmpty()) findViewById<View>(tab.id).requestFocus() else list.focusRow(pos) }
    }

    private fun periodName(days: Int) = PERIODS.firstOrNull { it.first == days }?.second ?: PERIODS[0].second

    private fun dateName(ms: Long): String {
        if (ms <= 0) return "із сайту"
        val year = SimpleDateFormat("yyyy", UK)
        val d = Date(ms)
        return SimpleDateFormat(if (year.format(d) == year.format(Date())) "d MMM" else "d MMM yyyy", UK).format(d)
    }

    private fun askPeriod() {
        val rows = listOf(Row("Порядок", if (Store.listNewestFirst) "спершу нові" else "спершу давні")) +
                PERIODS.map { Row(it.second.replaceFirstChar { c -> c.uppercase() }, if (it.first == Store.listDays) "✓" else "") } +
                Row("Оновити з сайту", if (!Account.loggedIn) "увійти" else if (Store.lastSync > 0) SimpleDateFormat("d MMM, HH:mm", UK).format(Date(Store.lastSync)) else "")
        SidePanel.show(this, "Коли додано", rows, PERIODS.indexOfFirst { it.first == Store.listDays } + 1) { i ->
            if (i > PERIODS.size) {
                if (Account.loggedIn) refreshFromSite() else startActivity(Intent(this, AccountActivity::class.java))
                return@show
            }
            if (i == 0) Store.listNewestFirst = !Store.listNewestFirst else Store.listDays = PERIODS[i - 1].first
            fillMyList(focus = true)
        }
    }

    /** Asked for by hand: at once, whatever the timetable says. */
    private fun refreshFromSite() {
        fun say(t: String) = Toast.makeText(this, t, Toast.LENGTH_LONG).show()
        say("Оновлюю списки…")
        Account.sync(force = true) { r ->
            if (isDestroyed) return@sync
            val e = r.exceptionOrNull()
            val why = if ((e as? Net.HttpError)?.code == 403) "сайт не пускає" else e?.message?.takeIf { m -> m.any { it in 'а'..'я' } } ?: "немає зв'язку із сайтом"
            say(if (e == null) "Списки оновлено" else "Не вдалося оновити: $why")
            if (tab.mine) fillMyList(focus = false)
        }
        filter.requestFocus()
    }

    private fun onSynced(r: Result<Unit>) {
        if (isDestroyed) return
        r.exceptionOrNull()?.let { if (it is Account.SessionExpired) Toast.makeText(this, it.message, Toast.LENGTH_LONG).show() }
        if (tab.mine) fillMyList(focus = false)
    }

    /** Long OK on a title. */
    private fun askItem(pos: Int) {
        val item = items.getOrNull(pos) ?: return
        val inHistory = tab == Tab.CONTINUE
        askList(this, item, if (inHistory) "Прибрати з «Продовжити»" else null, {
            Store.removeHistory(item.url)
            Sync.run()
            refreshLocal(Store.history()) { it.info ?: "" }
        }) { if (tab.mine) fillMyList(focus = false) }
    }

    // ---------------------------------------------------------------- preview

    private val showPreview = Runnable {
        val a = previewItem ?: return@Runnable
        ImageLoader.load(previewPoster, a.poster, Store.link(a.id)?.poster)
    }
    private var previewItem: AnimeItem? = null

    private fun onRowFocus(pos: Int) {
        val a = items.getOrNull(pos) ?: return
        if (pos >= items.size - 6) list.post { loadMore() }
        previewItem = a
        preview.visibility = View.VISIBLE
        previewTitle.text = a.title
        previewMeta.text = if (a.rating > 0f) "Рейтинг ${ratingText(a.rating)}" else Lists.name(Lists.status(a.id)) ?: ""
        previewMeta.visibility = if (previewMeta.text.isBlank()) View.GONE else View.VISIBLE
        // don't download a poster for every line while the button is held
        previewPoster.setImageDrawable(null)
        Bg.main.removeCallbacks(showPreview)
        Bg.main.postDelayed(showPreview, 140)
    }

    private fun openAnime(item: AnimeItem) {
        startActivity(
            Intent(this, AnimeActivity::class.java)
                .putExtra("url", item.url).putExtra("title", item.title).putExtra("poster", item.poster)
        )
    }

    // ---------------------------------------------------------------- search

    private fun askSearch() = askText(this, "Пошук", "Назва аніме", query, "Шукати", EditorInfo.IME_ACTION_SEARCH, ::doSearch)

    private fun doSearch(q: String) {
        val text = q.trim()
        if (text.length < 2) return
        query = text
        val id = open(Tab.SEARCH, "Пошук: $text")
        load(id, "Нічого не знайдено. Спробуй іншу назву, українською або англійською.", { Catalog.search(text) })
    }

    // ---------------------------------------------------------------- messages

    private fun showMessage(text: String, focusable: Boolean = false) {
        message.text = text
        message.visibility = View.VISIBLE
        message.isFocusable = focusable
        if (!focusable && currentFocus == null) findViewById<View>(tab.id).requestFocus()
    }

    private fun showError(e: Throwable) {
        val why = when {
            e is Net.HttpError -> "сайт відповів помилкою ${e.code}"
            e.message?.any { it in 'а'..'я' } == true -> e.message
            else -> "немає зв'язку із сайтом"
        }
        showMessage("Не вдалося завантажити: $why.\nНатисни OK, щоб повторити.", focusable = true)
        message.setOnClickListener {
            Net.again()
            when (tab) {
                Tab.NEW -> showLatest()
                Tab.SEASONS -> showSeason(season)
                Tab.SEARCH -> doSearch(query)
                else -> {}
            }
        }
        message.requestFocus()
    }

    override fun onDestroy() {
        super.onDestroy()
        request++
        Bg.main.removeCallbacks(showPreview)
    }

    companion object {
        private val UK = Locale("uk")
        private val PERIODS = listOf(
            0 to "весь час", 1 to "сьогодні", 7 to "за тиждень", 30 to "за місяць", 90 to "за 3 місяці", 365 to "за рік"
        )

        fun ratingText(r: Float): String = (if (r % 1f == 0f) r.toInt().toString() else r.toString()).replace('.', ',')

        /** Menu "which list": also used on the anime page. */
        fun askList(a: Activity, item: AnimeItem, extra: String? = null, onExtra: (() -> Unit)? = null, done: () -> Unit) {
            val cur = Lists.status(item.id)
            val actions = ArrayList<Pair<Row, () -> Unit>>()
            fun put(status: Int) {
                Lists.set(item, status)
                Sync.run()
                done()
                if (item.id > 0) Account.pushChange(item.id) { e ->
                    if (e != null) Toast.makeText(a, "На сайт поки не передано, спробую пізніше", Toast.LENGTH_LONG).show()
                }
            }
            for (s in Lists.STATUSES)
                actions.add(Row(Lists.name(s)!!, if (s == cur) "✓" else "") to { put(s) })
            if (cur != Lists.NONE) actions.add(Row("Прибрати зі списку") to { put(Lists.NONE) })
            if (extra != null && onExtra != null) actions.add(Row(extra) to onExtra)
            SidePanel.show(a, item.title, actions.map { it.first }) { actions[it].second() }
        }

        fun showSettings(a: Activity, onDone: (() -> Unit)? = null) {
            val q = Store.maxQuality
            val rows = listOf(
                Row("Акаунт anitube", Account.name ?: "не увійшов"),
                Row("Зв'язок з ПК", if (!Sync.on) "вимкнено" else if (Sync.error != null) "не відповідає" else "увімкнено"),
                Row("Крок перемотки", "${Store.seekStep} с"),
                Row("Довжина опенінгу", "${Store.skipLen} с"),
                Row("Якість", qualityLabel(q)),
                Row("Наступна серія сама", if (Store.autoNext) "так" else "ні")
            )
            val again = { showSettings(a, onDone) }
            SidePanel.show(a, "Меню", rows, if (onDone == null) 0 else 2, onDone) { which ->
                when (which) {
                    0 -> { onDone?.invoke(); a.startActivity(Intent(a, AccountActivity::class.java)) }
                    1 -> askSync(a, again)
                    2 -> choose(a, "Крок перемотки", listOf(5, 10, 15, 20, 30), Store.seekStep, { "$it с" }, again) { Store.seekStep = it }
                    3 -> choose(a, "Довжина опенінгу", listOf(60, 75, 80, 85, 90, 100, 120), Store.skipLen, { "$it с" }, again) { Store.skipLen = it }
                    4 -> choose(a, "Якість", listOf(Store.BEST, 0, 1080, 720, 480), Store.maxQuality, { qualityLabel(it).replaceFirstChar { c -> c.uppercase() } }, again) { Store.maxQuality = it }
                    5 -> { Store.autoNext = !Store.autoNext; again() }
                }
            }
        }

        private fun askSync(a: Activity, again: () -> Unit) {
            fun say(t: String) = Toast.makeText(a, t, Toast.LENGTH_LONG).show()
            fun finish(e: Throwable?) {
                if (a.isDestroyed) return
                say(if (e == null) "Синхронізовано" else "Не вийшло: ${e.message}")
                again()
            }
            val rows = if (Sync.on) listOf(Row("Синхронізувати зараз"), Row("Змінити адресу"), Row("Вимкнути"))
            else listOf(Row("Знайти сервер самому"), Row("Ввести адресу"))
            val title = if (Sync.on) "Сервер ${Store.syncUrl!!.removePrefix("http://")}" else "Синхронізація з ПК"
            SidePanel.show(a, title, rows, 0, again) { i ->
                when (if (Sync.on) i else i + 10) {
                    0 -> Sync.run(::finish)
                    2 -> { Sync.disconnect(); again() }
                    10 -> {
                        say("Шукаю сервер у мережі…")
                        Sync.discover { u ->
                            if (a.isDestroyed) return@discover
                            if (u != null) Sync.connect(u, ::finish) else { say("Сервер не знайдено. Введи його адресу."); again() }
                        }
                    }
                    else -> askText(a, "Адреса сервера", "192.168.0.130", Store.syncUrl?.removePrefix("http://") ?: "192.168.0.", "Підключити") {
                        if (it.isNotBlank()) Sync.connect(it, ::finish)
                    }
                }
            }
        }

        private fun askText(a: Activity, title: String, hint: String, text: String, ok: String, action: Int = EditorInfo.IME_ACTION_DONE, done: (String) -> Unit) {
            val input = EditText(a).apply {
                this.hint = hint
                setSingleLine()
                inputType = InputType.TYPE_CLASS_TEXT
                imeOptions = action or EditorInfo.IME_FLAG_NO_EXTRACT_UI
                textSize = 28f
                setText(text)
                setSelection(this.text.length)
            }
            val dlg = AlertDialog.Builder(a).setTitle(title).setView(input)
                .setPositiveButton(ok) { _, _ -> done(input.text.toString()) }
                .setNegativeButton("Скасувати", null).create()
            input.setOnEditorActionListener { _, id, event ->
                if (id == action || id == EditorInfo.IME_ACTION_DONE || event?.keyCode == KeyEvent.KEYCODE_ENTER) {
                    dlg.dismiss(); done(input.text.toString()); true
                } else false
            }
            dlg.show()
            for (b in listOf(AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE)) dlg.getButton(b)?.textSize = 22f
            input.requestFocus()
        }

        private fun qualityLabel(q: Int) = when (q) {
            Store.BEST -> "найкраща"
            0 -> "авто"
            else -> "до ${q}p"
        }

        private fun choose(a: Activity, title: String, values: List<Int>, current: Int, label: (Int) -> String, again: () -> Unit, set: (Int) -> Unit) {
            SidePanel.show(a, title, values.map { Row(label(it), if (it == current) "✓" else "") }, values.indexOf(current).coerceAtLeast(0), again) {
                set(values[it]); again()
            }
        }
    }
}
