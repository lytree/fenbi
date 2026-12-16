package com.lytree.qbank.ui

import android.content.Intent
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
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

/**
 * 答题卡（底部弹层）。对齐参考应用真机抓取（1080x1920 @280dpi）：
 * · 顶部按状态统计、筛选，解析时保留原卷题号
 * · 按模块分组，圆形题号网格（40dp）
 * · 格子状态：已答=雾紫实心 / 未答=浅灰实心 / 当前题=雾紫实心+淡紫环；夜间换晴岚紫与深底；
 *   标记=右上橙点，收藏=下方粉点（对齐真机 answer_card_item_unsure / _collect 角标）
 * · 解析模式只允许跳题或返回
 */
class AnswerCardActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_COUNT = "count"
        const val EXTRA_ANSWERED = "answered"
        const val EXTRA_MARKED = "marked"
        const val EXTRA_FAVORITE = "favorite"
        const val EXTRA_GROUPS = "groups"
        const val EXTRA_CURRENT = "current"
        const val EXTRA_NUMBERS = "reviewNumbers"
        const val EXTRA_WRONG = "reviewWrong"
        const val EXTRA_PENDING = "reviewPending"
        const val EXTRA_JUMP = "jump"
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
        val marked = intent.getIntArrayExtra(EXTRA_MARKED)?.toSet() ?: emptySet()
        val favorite = intent.getIntArrayExtra(EXTRA_FAVORITE)?.toSet() ?: emptySet()
        val groups = intent.getStringArrayListExtra(EXTRA_GROUPS) ?: arrayListOf()
        val current = intent.getIntExtra(EXTRA_CURRENT, -1)
        val night = intent.getBooleanExtra(EXTRA_NIGHT, false)
        applyNightMode(night)
        adapter.night = night

        binding.btnClose.setOnClickListener { dismiss() }
        // 点遮罩关闭（弹层本身吞掉点击，避免误触）
        binding.root.setOnClickListener { dismiss() }
        binding.sheet.setOnClickListener { /* 吞掉，避免误触关闭 */ }
        // 返回键同样走收起动画
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = dismiss()
        })

        // 真机每行 10 个；按实际屏宽自适应，保证格子触摸区至少 48dp。
        // 平板（sw600dp）格子本身放大到 52dp，列数上限也放宽——否则一格 52dp、一行只排 10 列，
        // 800dp 宽的屏上右边会空出一大块。
        val density = resources.displayMetrics.density
        val cellDp = maxOf(
            48f,
            (resources.getDimension(R.dimen.fb_card_num_size)
                + resources.getDimension(R.dimen.fb_card_num_pad) * 2) / density
        )
        val usableDp = resources.configuration.screenWidthDp - 20 // 列表左右各 10dp padding
        val columns = (usableDp / cellDp).toInt().coerceIn(5, 14)

        val lm = GridLayoutManager(this, columns)
        lm.spanSizeLookup = object : GridLayoutManager.SpanSizeLookup() {
            override fun getSpanSize(position: Int): Int =
                if (adapter.isGroup(position)) columns else 1
        }
        binding.list.layoutManager = lm
        binding.list.adapter = adapter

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
                i in pending -> R.string.card_pending
                i in wrong -> R.string.card_wrong
                i !in answered -> R.string.card_blank
                review -> R.string.card_correct
                else -> R.string.card_done
            }
        }
        val filters = linkedMapOf(R.string.card_all to all)
        val labels = if (review) listOf(R.string.card_wrong, R.string.card_correct, R.string.card_blank, R.string.card_pending)
            else listOf(R.string.card_done, R.string.card_blank)
        for (label in labels) filters[label] = all.filter { states[it] == label }
        if (!review) {
            filters[R.string.card_marked] = all.filter { it in marked }
            filters[R.string.card_favorite] = all.filter { it in favorite }
        }
        val accent = getColor(if (night) R.color.fb_night_primary else R.color.fb_primary)
        val soft = getColor(if (night) R.color.fb_night_primary_bg else R.color.fb_primary_bg)
        val contrast = getColor(if (night) R.color.fb_night_text_on_primary else R.color.fb_text_on_primary)
        fun tile(selected: Boolean) = GradientDrawable().apply {
            cornerRadius = 12 * density
            setColor(if (selected) accent else soft)
        }
        fun select(label: Int) {
            for (i in 0 until binding.filters.childCount) {
                val button = binding.filters.getChildAt(i) as Button
                button.isSelected = button.tag == label
                button.background = tile(button.isSelected)
                button.setTextColor(if (button.isSelected) contrast else accent)
            }
            val positions = filters.getValue(label)
            adapter.submit(positions, states, numbers, marked, favorite, groups, current)
            lm.scrollToPositionWithOffset(adapter.currentRow().coerceAtLeast(0), 0)
        }
        for ((label, positions) in filters) {
            val button = Button(this).apply {
                tag = label
                backgroundTintList = null
                text = getString(R.string.card_stat, getString(label), positions.size)
                textSize = 13f
                setPadding(0, 0, 0, 0)
                isEnabled = positions.isNotEmpty()
                alpha = if (isEnabled) 1f else 0.55f
                setOnClickListener { select(label) }
            }
            binding.filters.addView(button, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                setMargins((3 * density).toInt(), 0, (3 * density).toInt(), 0)
            })
        }
        select(R.string.card_all)
        val targets = filters.getValue(if (review) R.string.card_wrong else R.string.card_blank)
        val next = targets.firstOrNull { it > current } ?: targets.firstOrNull()
        binding.btnNextBlank.apply {
            background = tile(false)
            setTextColor(accent)
            if (review) setText(R.string.card_next_wrong)
            if (next == null || next == current) {
                if (review) visibility = View.GONE
                else setText(R.string.card_continue)
                setOnClickListener { dismiss() }
            } else setOnClickListener { adapter.onClick?.invoke(next) }
        }
        if (review) {
            binding.btnSubmit.setText(R.string.card_review)
            binding.btnSubmit.setOnClickListener { dismiss() }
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
        binding.btnSubmit.setBackgroundResource(R.drawable.bg_fb_submit_wide_night)
        binding.btnSubmit.setTextColor(
            androidx.core.content.ContextCompat.getColor(this, R.color.fb_night_text_on_primary)
        )
    }
}

/** 答题卡适配器。按分组标题把题号切成若干「标题 + 网格」的段。 */
class CardAdapter : RecyclerView.Adapter<RecyclerView.ViewHolder>() {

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
            if (g != lastGroup) {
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
            NumVH(ItemCardNumBinding.inflate(inflater, parent, false))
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

                // 夜间已答 / 当前题也必须换成晴岚紫，不能沿用日间深紫和白字。
                b.tvNum.setBackgroundResource(
                    when {
                        isCurrent && night -> R.drawable.bg_num_current_night
                        isCurrent -> R.drawable.bg_num_current
                        answered && night -> R.drawable.bg_num_answered_night
                        answered -> R.drawable.bg_num_answered
                        night -> R.drawable.bg_num_blank_night
                        else -> R.drawable.bg_num_blank
                    }
                )
                b.tvNum.setTextColor(
                    androidx.core.content.ContextCompat.getColor(
                        ctx,
                        when {
                            (isCurrent || answered) && night -> R.color.fb_night_text_on_primary
                            isCurrent || answered -> R.color.fb_text_on_primary
                            night -> R.color.fb_night_card_num_blank_text
                            else -> R.color.fb_card_num_blank_text
                        }
                    )
                )
                if (row.state == R.string.card_wrong || row.state == R.string.card_correct || row.state == R.string.card_pending) {
                    val color = when (row.state) {
                        R.string.card_wrong -> if (night) R.color.fb_night_danger_text else R.color.fb_danger_text
                        R.string.card_correct -> if (night) R.color.fb_night_success_text else R.color.fb_success_text
                        else -> if (night) R.color.fb_night_card_num_marked else R.color.fb_primary
                    }
                    b.tvNum.setTextColor(ctx.getColor(color))
                    b.tvNum.background = GradientDrawable().apply {
                        shape = GradientDrawable.OVAL
                        setColor(ctx.getColor(color) and 0x00ffffff or 0x18000000)
                        if (isCurrent) setStroke((2 * ctx.resources.displayMetrics.density).toInt(), ctx.getColor(color))
                    }
                }
                b.vMark.visibility = if (row.marked) View.VISIBLE else View.GONE
                b.vFav.visibility = if (row.favorite) View.VISIBLE else View.GONE
                b.root.setOnClickListener { onClick?.invoke(row.position) }
            }
        }
    }
}
