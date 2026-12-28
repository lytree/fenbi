package com.lytree.qbank.ui

import com.lytree.qbank.ui.layout.ScreenAdapt
import com.lytree.qbank.ui.layout.applySystemBarColors
import com.lytree.qbank.ui.layout.applySystemBarIcons

import android.content.Intent
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.lytree.qbank.R
import com.lytree.qbank.databinding.ActivityAnswerCardBinding
import com.lytree.qbank.databinding.ItemCardNumBinding

/** 答题卡弹层与末页共享题号状态，解析模式保留原卷题号。 */
class AnswerCardActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_COUNT = "count"
        const val EXTRA_ANSWERED = "answered"
        const val EXTRA_PARTIAL = "partial"
        const val EXTRA_MARKED = "marked"
        const val EXTRA_FAVORITE = "favorite"
        const val EXTRA_GROUPS = "groups"
        const val EXTRA_CURRENT = "current"
        const val EXTRA_NUMBERS = "reviewNumbers"
        const val EXTRA_WRONG = "reviewWrong"
        const val EXTRA_PENDING = "reviewPending"
        const val EXTRA_JUMP = "jump"
        const val EXTRA_READ_ONLY = "readOnly"
        const val EXTRA_SUBMIT = "submit"
        /** 夜间模式：答题页切了夜间再开答题卡，弹层不能还是白的 */
        const val EXTRA_NIGHT = "night"
    }

    private lateinit var binding: ActivityAnswerCardBinding
    private val adapter = CardAdapter()
    /** 正在播放收起动画：避免连点「关闭 / 遮罩 / 题号」触发两次 finish */
    private var dismissing = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 手机锁竖屏 / 平板跟随旋转（方向锁是 Activity 级的，答题页锁了这里也要跟着锁）
        ScreenAdapt.applyOrientation(this)
        binding = ActivityAnswerCardBinding.inflate(layoutInflater)
        setContentView(binding.root)

        // 弹层是透明窗口（见 Theme.QBank.Popup），系统栏不能各画一条主题白带，
        // 否则答题页顶部会多出一条白边、看着像「换了屏」
        applyWindowBars()

        val count = intent.getIntExtra(EXTRA_COUNT, 0)
        val answered = intent.getIntArrayExtra(EXTRA_ANSWERED)?.toSet() ?: emptySet()
        val partial = intent.getIntArrayExtra(EXTRA_PARTIAL)?.toSet().orEmpty()
        val marked = intent.getIntArrayExtra(EXTRA_MARKED)?.toSet() ?: emptySet()
        val favorite = intent.getIntArrayExtra(EXTRA_FAVORITE)?.toSet() ?: emptySet()
        val groups = intent.getStringArrayListExtra(EXTRA_GROUPS) ?: arrayListOf()
        val current = intent.getIntExtra(EXTRA_CURRENT, -1)
        val night = intent.getBooleanExtra(EXTRA_NIGHT, false)
        applyNightMode(night)

        binding.btnClose.setOnClickListener { dismiss() }
        // 点遮罩关闭（弹层本身吞掉点击，避免误触）
        binding.root.setOnClickListener { dismiss() }
        binding.sheet.setOnClickListener { /* 吞掉，避免误触关闭 */ }
        // 返回键同样走收起动画
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = dismiss()
        })

        val lm = binding.configureCardGrid(adapter, night)
        binding.cardStats.text = cardStats(count, answered.size, marked.size, partial.size)
        adapter.onClick = { pos ->
            setResult(RESULT_OK, Intent().putExtra(EXTRA_JUMP, pos))
            dismiss()
        }
        val numbers = intent.getIntArrayExtra(EXTRA_NUMBERS)
        val review = numbers != null
        val wrong = intent.getIntArrayExtra(EXTRA_WRONG)?.toSet().orEmpty()
        val pending = intent.getIntArrayExtra(EXTRA_PENDING)?.toSet().orEmpty()
        val all = (0 until count).toList()
        val states = all.map { i ->
            when {
                i in partial -> R.string.card_partial
                i in pending -> R.string.card_pending
                i in wrong -> R.string.card_wrong
                i !in answered -> R.string.card_blank
                review -> R.string.card_correct
                else -> R.string.card_done
            }
        }
        adapter.submit(all, states, numbers, marked, favorite, groups, current)
        lm.scrollToPositionWithOffset(adapter.currentRow().coerceAtLeast(0), 0)
        if (review || intent.getBooleanExtra(EXTRA_READ_ONLY, false)) {
            binding.btnSubmit.visibility = View.GONE
        } else binding.btnSubmit.setOnClickListener {
            setResult(RESULT_OK, Intent().putExtra(EXTRA_SUBMIT, true))
            dismiss()
        }

        // edge-to-edge：给弹层底部留出导航栏高度，避免「交卷」被手势条压住
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(binding.sheet) { v, insets ->
            val bottom = insets.getInsets(
                androidx.core.view.WindowInsetsCompat.Type.navigationBars()
            ).bottom
            v.setPadding(v.paddingLeft, v.paddingTop, v.paddingRight, bottom)
            insets
        }
        androidx.core.view.ViewCompat.requestApplyInsets(binding.root)

        playEnterAnimation()
    }

    /**
     * 透明窗口上的系统栏：底色取遮罩色、图标转白。
     * 不这么做的话，主题里的白色状态栏会在答题页上方压出一条白带，
     * 「答题卡只是弹出来」的感觉就没了。
     */
    private fun applyWindowBars() {
        // 导航栏交给系统透明处理：弹层自己按 insets 让出底部，别叠一层深色条
        window.applySystemBarColors(
            statusBar = androidx.core.content.ContextCompat.getColor(this, R.color.fb_sheet_mask),
            navigationBar = android.graphics.Color.TRANSPARENT,
        )
        window.applySystemBarIcons(darkIcons = false)
    }

    /** 进场：像底部抽屉一样从屏幕下方滑上来（<200ms，答题页始终在后面可见） */
    private fun playEnterAnimation() {
        // 首帧就先把弹层丢到屏幕下方，否则会「先闪一下完整弹层、再滑上来」
        binding.sheet.translationY = resources.displayMetrics.heightPixels.toFloat()
        binding.sheet.post {
            binding.sheet.animate().translationY(0f).setDuration(200L).start()
        }
    }

    /**
     * 收起：弹层滑回屏幕下方 + 遮罩淡出，动画走完再 finish。
     * 跳题 / 交卷的结果已经 setResult，finish 时照常回传，不影响答题页的后续动作。
     */
    private fun dismiss() {
        if (dismissing) return
        dismissing = true
        binding.sheet.animate()
            .translationY(binding.sheet.height.toFloat().coerceAtLeast(1f))
            .setDuration(160L)
            .withEndAction { finish() }
            .start()
        binding.root.animate().alpha(0f).setDuration(160L).start()
    }

    override fun finish() {
        super.finish()
        // 弹层自己滑入滑出，别再叠一层 Activity 转场（默认转场会把答题页一起推走）
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
    }

    /** 夜间配色：弹层底、标题行、标题与关闭图标跟着答题页一起换 */
    private fun applyNightMode(night: Boolean) {
        if (!night) return
        binding.sheet.setBackgroundResource(R.drawable.bg_fb_sheet_night)
        binding.header.setBackgroundColor(
            androidx.core.content.ContextCompat.getColor(this, R.color.fb_night_card)
        )
        binding.tvCardTitle.setTextColor(
            androidx.core.content.ContextCompat.getColor(this, R.color.fb_night_text)
        )
        binding.btnClose.setColorFilter(
            androidx.core.content.ContextCompat.getColor(this, R.color.fb_night_icon)
        )
        binding.btnSubmit.backgroundTintList = null
        binding.btnSubmit.setBackgroundResource(R.drawable.bg_fb_submit_wide_night)
        binding.btnSubmit.setTextColor(
            androidx.core.content.ContextCompat.getColorStateList(this, R.color.fb_button_text_night)
        )
    }
}

internal fun cardStats(total: Int, answered: Int, marked: Int, partial: Int): String =
    "已答 ${answered - partial} / $total    ·    未答 ${total - answered}    ·    标记 $marked 项" +
        if (partial > 0) "    ·    部分作答 $partial" else ""

class SummaryHolder(parent: ViewGroup) : RecyclerView.ViewHolder(
    LayoutInflater.from(parent.context).inflate(R.layout.activity_answer_card, parent, false)
) {
    val card = ActivityAnswerCardBinding.bind(itemView)
    val grid = CardAdapter(summary = true)
    var gridWidthDp = 0

    init {
        card.header.visibility = View.GONE
        card.root.setBackgroundColor(android.graphics.Color.TRANSPARENT)
        val params = card.sheet.layoutParams as androidx.constraintlayout.widget.ConstraintLayout.LayoutParams
        params.matchConstraintPercentHeight = 1f
        card.sheet.layoutParams = params
        card.list.itemAnimator = null
    }
}

internal fun ActivityAnswerCardBinding.configureCardGrid(adapter: CardAdapter, night: Boolean): GridLayoutManager {
    val ctx = root.context
    adapter.night = night
    cardStats.setTextColor(ctx.getColor(if (night) R.color.fb_night_text_body else R.color.fb_text_secondary))
    list.setBackgroundColor(ctx.getColor(if (night) R.color.fb_night_card else R.color.fb_card_bg))
    val resources = root.resources
    val density = resources.displayMetrics.density
    val cell = if (adapter.summary) (resources.getDimension(R.dimen.fb_card_num_size) / density).toInt() + 10 else 60
    fun columns(contentDp: Int) = (contentDp / cell).coerceAtLeast(1)
    val manager = GridLayoutManager(ctx, columns(resources.configuration.screenWidthDp - 20))
    manager.spanSizeLookup = object : GridLayoutManager.SpanSizeLookup() {
        override fun getSpanSize(position: Int) = if (adapter.isGroup(position)) manager.spanCount else 1
    }
    list.addOnLayoutChangeListener { view, left, _, right, _, _, _, _, _ ->
        val content = ((right - left - view.paddingLeft - view.paddingRight) / density).toInt()
        val next = columns(content)
        if (manager.spanCount != next) manager.spanCount = next
    }
    if (!adapter.summary) {
        list.setHasFixedSize(true)
        list.itemAnimator = null
        list.recycledViewPool.setMaxRecycledViews(1, 64)
    }
    list.layoutManager = manager
    list.adapter = adapter
    return manager
}

/** 答题卡适配器。按分组标题把题号切成若干「标题 + 网格」的段。 */
class CardAdapter(val summary: Boolean = false) : RecyclerView.Adapter<RecyclerView.ViewHolder>() {

    private sealed class Row {
        data class Group(val label: String) : Row()
        data class Num(
            val position: Int,
            val number: Int,
            val state: Int,
            val marked: Boolean,
            val favorite: Boolean
        ) : Row()
    }

    private var rows: List<Row> = emptyList()
    private var current = -1
    var onClick: ((Int) -> Unit)? = null
    /** 夜间模式：未答题号底色与分组标题配色 */
    var night: Boolean = false

    fun isGroup(position: Int) = rows.getOrNull(position) is Row.Group

    fun submit(
        positions: List<Int>,
        states: List<Int>,
        numbers: IntArray?,
        marked: Set<Int>,
        favorite: Set<Int>,
        groups: List<String>,
        current: Int
    ) {
        val out = ArrayList<Row>()
        var lastGroup: String? = null
        for (i in positions) {
            val g = groups.getOrNull(i) ?: "未分类"
            if (!summary && g != lastGroup) {
                out.add(Row.Group(g))
                lastGroup = g
            }
            out.add(
                Row.Num(
                    position = i,
                    number = (numbers?.getOrNull(i) ?: i) + 1,
                    state = states[i],
                    marked = i in marked,
                    favorite = i in favorite
                )
            )
        }
        rows = out
        this.current = current
        notifyDataSetChanged()
    }

    fun currentRow() = rows.indexOfFirst { it is Row.Num && it.position == current }

    class GroupVH(val label: android.widget.TextView) : RecyclerView.ViewHolder(label)
    class NumVH(val binding: ItemCardNumBinding) : RecyclerView.ViewHolder(binding.root)

    override fun getItemViewType(position: Int) = if (rows[position] is Row.Group) 0 else 1

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RecyclerView.ViewHolder {
        val inflater = LayoutInflater.from(parent.context)
        return if (viewType == 0) {
            val tv = inflater.inflate(R.layout.item_card_group, parent, false) as android.widget.TextView
            GroupVH(tv)
        } else {
            val b = ItemCardNumBinding.inflate(inflater, parent, false)
            NumVH(b)
        }
    }

    override fun getItemCount() = rows.size

    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
        when (val row = rows[position]) {
            is Row.Group -> {
                val label = (holder as GroupVH).label
                label.text = row.label
                label.setTextColor(
                    androidx.core.content.ContextCompat.getColor(
                        label.context,
                        if (night) R.color.fb_night_text_meta else R.color.fb_text_group
                    )
                )
            }
            is Row.Num -> {
                val b = (holder as NumVH).binding
                val ctx = b.root.context
                val isCurrent = row.position == current
                val answered = row.state == R.string.card_done
                b.tvNum.text = row.number.toString()
                b.root.contentDescription = buildList {
                    add("第 ${row.number} 题")
                    add(ctx.getString(row.state))
                    if (isCurrent) add("当前题")
                    if (row.marked) add("已标记")
                    if (row.favorite) add("已收藏")
                }.joinToString("，")

                val fill = when (row.state) {
                    R.string.card_wrong -> R.color.fb_danger
                    R.string.card_correct -> R.color.fb_success
                    R.string.card_pending, R.string.card_partial -> R.color.fb_warning
                    R.string.card_done -> when {
                        summary && night -> R.color.fb_night_primary
                        summary -> R.color.fb_primary_solid
                        night -> R.color.fb_night_primary_bg
                        else -> R.color.fb_primary_bg
                    }
                    else -> if (night) R.color.fb_night_card_num_blank_bg else R.color.fb_card_bg
                }
                b.tvNum.background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(ctx.getColor(fill))
                    val outline = if (isCurrent) {
                        if (night) R.color.fb_night_primary else R.color.fb_primary
                    } else if (night) R.color.fb_night_border_strong else R.color.fb_primary_ring
                    if (!summary || !answered) {
                        val width = (if (isCurrent) 2 else 1) * ctx.resources.displayMetrics.density
                        setStroke(width.toInt(), ctx.getColor(outline))
                    }
                }
                val textColor = when {
                    row.state == R.string.card_blank -> if (night) R.color.fb_night_card_num_blank_text else R.color.fb_card_num_blank_text
                    answered && summary -> if (night) R.color.fb_night_text_on_primary else R.color.fb_text_on_primary
                    answered -> if (night) R.color.fb_night_primary else R.color.fb_primary
                    else -> R.color.fb_text_on_primary
                }
                b.tvNum.setTextColor(ctx.getColor(textColor))
                b.vMark.imageTintList = android.content.res.ColorStateList.valueOf(ctx.getColor(R.color.practice_current))
                b.vFav.backgroundTintList = android.content.res.ColorStateList.valueOf(ctx.getColor(R.color.practice_favorite))
                b.vMark.visibility = if (row.marked) View.VISIBLE else View.GONE
                b.vFav.visibility = if (row.favorite) View.VISIBLE else View.GONE
                b.root.setOnClickListener { onClick?.invoke(row.position) }
            }
        }
    }
}
