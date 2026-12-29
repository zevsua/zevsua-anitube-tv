package ua.zevs.anitubetv

import android.content.res.ColorStateList
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView

/** [color] normally, dark while the line is focused (focused = yellow background). */
private fun View.focusable(color: Int) = ColorStateList(
    arrayOf(intArrayOf(android.R.attr.state_focused), intArrayOf()),
    intArrayOf(context.getColor(R.color.bg), color)
)

class TextAdapter(private val onClick: (Int) -> Unit) : RecyclerView.Adapter<TextAdapter.VH>() {

    val items = ArrayList<String>()
    val colors = ArrayList<Int?>()

    fun set(list: List<String>, colorList: List<Int?> = emptyList()) {
        items.clear(); items.addAll(list)
        colors.clear(); colors.addAll(colorList)
        notifyDataSetChanged()
    }

    class VH(v: View) : RecyclerView.ViewHolder(v) {
        val text: TextView = v as TextView
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
        VH(LayoutInflater.from(parent.context).inflate(R.layout.item_text, parent, false))

    override fun getItemCount() = items.size

    override fun onBindViewHolder(h: VH, position: Int) {
        h.text.text = items[position]
        h.text.setTextColor(h.text.focusable(colors.getOrNull(position) ?: h.text.context.getColor(R.color.text)))
        h.itemView.setOnClickListener { h.bindingAdapterPosition.takeIf { it >= 0 }?.let(onClick) }
    }
}

/** Big numbered tiles. */
class EpisodeAdapter(private val onClick: (Int) -> Unit) : RecyclerView.Adapter<EpisodeAdapter.VH>() {
    private var items: List<Episode> = emptyList()

    fun set(list: List<Episode>) { items = list; notifyDataSetChanged() }

    class VH(v: View) : RecyclerView.ViewHolder(v) {
        val number: TextView = v.findViewById(R.id.number)
        val mark: TextView = v.findViewById(R.id.mark)
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
        VH(LayoutInflater.from(parent.context).inflate(R.layout.item_episode, parent, false))

    override fun getItemCount() = items.size

    override fun onBindViewHolder(h: VH, position: Int) {
        val e = items[position]
        val n = shortName(e.name)
        h.number.text = n
        h.number.textSize = if (n.length <= 4) 46f else 21f
        val c = h.itemView.context
        val watched = Store.isWatched(e.iframe)
        val started = Store.isStarted(e.iframe)
        h.mark.text = when {
            watched -> "✓ готово"
            started -> "▶ ${clock(Store.pos(e.iframe))}"
            else -> ""
        }
        h.mark.visibility = if (watched || started) View.VISIBLE else View.GONE
        val color = c.getColor(if (watched) R.color.watched else if (started) R.color.accent else R.color.text)
        h.number.setTextColor(h.number.focusable(color))
        h.mark.setTextColor(h.mark.focusable(color))
        h.itemView.setOnClickListener { h.bindingAdapterPosition.takeIf { it >= 0 }?.let(onClick) }
    }

    companion object {
        /** "Серія 7" / "7 серія" -> "7", anything else stays as it is */
        fun shortName(name: String): String =
            Regex("^(?:серія|серия|епізод)?\\s*№?\\s*(\\d+(?:[.-]\\d+)?)\\s*(?:серія|серия|епізод)?$", RegexOption.IGNORE_CASE)
                .find(name.trim())?.groupValues?.get(1) ?: name.trim()
    }
}

fun clock(ms: Long): String {
    val t = ms / 1000
    val h = t / 3600
    val m = (t % 3600) / 60
    val s = t % 60
    return if (h > 0) String.format("%d:%02d:%02d", h, m, s) else String.format("%d:%02d", m, s)
}
