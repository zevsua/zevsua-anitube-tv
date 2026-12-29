package ua.zevs.anitubetv

import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.util.AttributeSet
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView

/** One big line of a list: title on the left, short note on the right. */
data class Row(val title: String, val meta: String = "")

class RowAdapter(
    private val onClick: (Int) -> Unit,
    private val onLong: ((Int) -> Unit)? = null,
    private val onFocus: ((Int) -> Unit)? = null
) : RecyclerView.Adapter<RowAdapter.VH>() {

    val rows = ArrayList<Row>()

    fun set(list: List<Row>) {
        rows.clear(); rows.addAll(list); notifyDataSetChanged()
    }

    fun add(list: List<Row>) {
        val start = rows.size
        rows.addAll(list); notifyItemRangeInserted(start, list.size)
    }

    class VH(v: View) : RecyclerView.ViewHolder(v) {
        val title: TextView = v.findViewById(R.id.title)
        val meta: TextView = v.findViewById(R.id.meta)
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val h = VH(LayoutInflater.from(parent.context).inflate(R.layout.item_row, parent, false))
        h.itemView.setOnClickListener { h.bindingAdapterPosition.takeIf { it >= 0 }?.let(onClick) }
        if (onLong != null) h.itemView.setOnLongClickListener { h.bindingAdapterPosition.takeIf { it >= 0 }?.let(onLong); true }
        h.itemView.setOnFocusChangeListener { _, has ->
            if (has) h.bindingAdapterPosition.takeIf { it >= 0 }?.let { onFocus?.invoke(it) }
        }
        return h
    }

    override fun getItemCount() = rows.size

    override fun onBindViewHolder(h: VH, position: Int) {
        val r = rows[position]
        h.title.text = r.title
        h.meta.text = r.meta
        h.meta.visibility = if (r.meta.isBlank()) View.GONE else View.VISIBLE
    }
}

/** Menu with big lines that slides over the right side of the screen. Replaces the small system dialogs. */
object SidePanel {
    fun show(a: Activity, title: String, rows: List<Row>, selected: Int = 0, onClose: (() -> Unit)? = null, onPick: (Int) -> Unit): Dialog {
        val d = Dialog(a, R.style.PanelTheme)
        d.setContentView(R.layout.panel)
        d.window?.let { w ->
            val dm = a.resources.displayMetrics
            w.setLayout((430 * dm.density).toInt(), WindowManager.LayoutParams.MATCH_PARENT)
            w.setGravity(Gravity.END)
            w.setDimAmount(0.45f)
        }
        d.findViewById<TextView>(R.id.panelTitle).text = title
        val list = d.findViewById<RecyclerView>(R.id.panelList)
        list.layoutManager = LinearLayoutManager(a)
        list.itemAnimator = null
        var picked = false
        list.adapter = RowAdapter({ i -> if (!picked) { picked = true; d.dismiss(); onPick(i) } }).apply { set(rows) }
        d.setOnDismissListener { if (!picked) onClose?.invoke() }
        d.show()
        list.focusRow(selected)
        return d
    }
}

/** Scrolls to the row and puts the focus on it. */
fun RecyclerView.focusRow(pos: Int) {
    val count = adapter?.itemCount ?: 0
    if (count == 0) return
    val p = pos.coerceIn(0, count - 1)
    (layoutManager as? LinearLayoutManager)?.scrollToPositionWithOffset(p, if (p == 0) 0 else height / 3)
    // the row may not be laid out yet
    post(object : Runnable {
        var tries = 0
        override fun run() {
            val row = findViewHolderForAdapterPosition(p)?.itemView
            if (row != null) row.requestFocus() else if (tries++ < 10) postDelayed(this, 30)
        }
    })
}

/** Coming back up from the list always lands on the open tab, not on the nearest one. */
class TabsRow @JvmOverloads constructor(c: Context, a: AttributeSet? = null) : LinearLayout(c, a) {
    override fun addFocusables(views: ArrayList<View>, direction: Int, focusableMode: Int) {
        val sel = (0 until childCount).map { getChildAt(it) }.firstOrNull { it.isSelected }
        if (hasFocus() || sel == null) super.addFocusables(views, direction, focusableMode) else views.add(sel)
    }
}
