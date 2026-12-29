package ua.zevs.anitubetv

import android.os.Bundle
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.TextView

/** Login to anitube.in.ua and syncing of the lists. */
class AccountActivity : TvActivity() {

    private lateinit var info: TextView
    private lateinit var user: EditText
    private lateinit var password: EditText
    private var busy = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Store.init(this)
        setContentView(R.layout.activity_account)
        info = findViewById(R.id.accountInfo)
        user = findViewById(R.id.user)
        password = findViewById(R.id.password)
        password.setOnEditorActionListener { _, action, _ -> if (action == EditorInfo.IME_ACTION_DONE) { login(); true } else false }
        findViewById<View>(R.id.btnLogin).setOnClickListener { login() }
        findViewById<View>(R.id.btnSync).setOnClickListener { sync() }
        findViewById<View>(R.id.btnLogout).setOnClickListener { Account.logout(); show(); user.requestFocus() }
        show()
        (if (Account.loggedIn) findViewById<View>(R.id.btnSync) else user).requestFocus()
    }

    private fun show(note: String? = null) {
        val on = Account.loggedIn
        findViewById<TextView>(R.id.accountTitle).text = if (on) Account.name else "Акаунт anitube"
        for (v in listOf<View>(user, password, findViewById(R.id.btnLogin))) v.visibility = if (on) View.GONE else View.VISIBLE
        for (id in listOf(R.id.btnSync, R.id.btnLogout)) findViewById<View>(id).visibility = if (on) View.VISIBLE else View.GONE
        info.text = note ?: if (on) counts() else
            "Списки «Переглядаю», «Заплановано» і «Подивився» будуть спільні з сайтом. Пароль на проекторі не зберігається."
    }

    private fun counts(): String {
        val all = Lists.all()
        val waiting = all.count { it.dirty }
        return Lists.STATUSES.joinToString(", ") { s -> "${Lists.name(s)}: ${all.count { it.status == s }}" } +
                if (waiting > 0) "\nЩе не передано на сайт: $waiting" else ""
    }

    private fun login() {
        val u = user.text.toString().trim()
        val p = password.text.toString()
        if (busy || u.isEmpty() || p.isEmpty()) { if (!busy) info.text = "Введи логін і пароль."; return }
        busy = true
        info.text = "Входжу…"
        Account.login(u, p) { r ->
            busy = false
            if (isDestroyed) return@login
            r.onSuccess {
                password.setText("")
                show()
                findViewById<View>(R.id.btnSync).requestFocus()
                sync()
            }.onFailure { info.text = "Не вийшло увійти. ${it.message}" }
        }
    }

    private fun sync() {
        info.text = "Синхронізую списки…"
        Account.sync(force = true) { r ->
            if (isDestroyed) return@sync
            show(r.fold({ "Готово. " + counts() }, { "Синхронізація не вдалася: ${it.message}\n${counts()}" }))
        }
    }
}
