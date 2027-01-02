package com.lytree.qbank.ui.widget

import com.lytree.qbank.ui.*

import android.app.Activity
import android.content.Context
import android.util.AttributeSet
import android.util.TypedValue
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.DrawableRes
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.lytree.qbank.R

/**
 * 全站统一标题栏。
 *
 * 视觉口径与答题页顶栏完全一致（白底 44dp / 细线图标 28dp / 标题 17sp 加粗），
 * 状态栏高度自动并入 padding，避免 Android 15 强制 edge-to-edge 后被状态栏压住。
 *
 * ```kotlin
 * titleBar.setTitle("导入试卷")
 * titleBar.showBack(true)
 * titleBar.addTextAction("全选") { toggleAll() }
 * ```
 */
class FbTitleBar @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0
) : FrameLayout(context, attrs, defStyleAttr) {

    private val tvTitle: TextView
    private val btnBack: ImageView
    private val actions: LinearLayout
    private val divider: View
    private val timerPill: View
    private val tvTimer: TextView
    private val icTimer: ImageView

    private val density = resources.displayMetrics.density
    private var baseHeight = resources.getDimensionPixelSize(R.dimen.fb_bar_h)
    private var lastInset = -1

    internal fun setPracticeHeight() {
        baseHeight = resources.getDimensionPixelSize(R.dimen.fb_ink_bar_h)
        layoutParams = layoutParams.apply { height = baseHeight + paddingTop }
    }

    /** Tab 页样式的标题左边距（px）；0 表示还没切到「左对齐大标题」 */
    private var pageTitleMarginStart = 0

    /** 返回键回调；不设置时默认 finish() */
    var onBack: (() -> Unit)? = null

    init {
        setBackgroundColor(ContextCompat.getColor(context, R.color.fb_bar_bg))
        LayoutInflater.from(context).inflate(R.layout.view_fb_title_bar, this, true)
        tvTitle = findViewById(R.id.tvTitle)
        btnBack = findViewById(R.id.btnBack)
        actions = findViewById(R.id.barActions)
        divider = findViewById(R.id.barDivider)
        timerPill = findViewById(R.id.timerPill)
        tvTimer = findViewById(R.id.tvTimer)
        icTimer = findViewById(R.id.icTimer)

        btnBack.setOnClickListener {
            onBack?.invoke() ?: (context as? Activity)?.finish()
        }
        ViewCompat.setOnApplyWindowInsetsListener(this) { v, insets ->
            val top = insets.getInsets(WindowInsetsCompat.Type.statusBars()).top
            if (top != lastInset) {
                lastInset = top
                v.setPadding(v.paddingLeft, top, v.paddingRight, 0)
                v.layoutParams?.let { lp ->
                    lp.height = baseHeight + top
                    v.layoutParams = lp
                }
            }
            insets
        }
        ViewCompat.requestApplyInsets(this)
    }

    fun setTitle(title: CharSequence?) {
        tvTitle.text = title
    }

    fun fitTitleBetweenActions() {
        androidx.core.widget.TextViewCompat.setAutoSizeTextTypeUniformWithConfiguration(
            tvTitle, 10, 17, 1, TypedValue.COMPLEX_UNIT_SP
        )
        actions.addOnLayoutChangeListener { _, left, _, _, _, _, _, _, _ ->
            tvTitle.setPadding(btnBack.right, 0, (width - left).coerceAtLeast(0), 0)
        }
    }

    /**
     * 顶栏计时胶囊（返回键右侧的「🕐 01:08」）。
     * 传 null 或空串即隐藏——默认就是隐藏的，只有分屏这类专注作答的页面会打开。
     */
    fun setTimer(text: CharSequence?, textColor: Int = 0) {
        val show = !text.isNullOrBlank()
        timerPill.visibility = if (show) View.VISIBLE else View.GONE
        if (!show) return
        tvTimer.text = text
        if (textColor != 0) {
            tvTimer.setTextColor(textColor)
            icTimer.setColorFilter(textColor)
        }
    }

    /** Tab 页左对齐，默认隐藏返回键。紧凑模式给下方的筛选栏留出空间。 */
    fun usePageTitleStyle(marginStart: Int = 16, compact: Boolean = false) {
        if (compact) {
            baseHeight = resources.getDimensionPixelSize(R.dimen.fb_compact_bar_h)
            layoutParams = layoutParams.apply { height = baseHeight + paddingTop }
            actions.layoutParams = (actions.layoutParams as LayoutParams).apply {
                marginEnd = (marginStart * density).toInt() - resources.getDimensionPixelSize(R.dimen.fb_space_4)
            }
            showDivider(false)
        }
        val lp = tvTitle.layoutParams as LayoutParams
        lp.width = ViewGroup.LayoutParams.WRAP_CONTENT
        lp.height = ViewGroup.LayoutParams.WRAP_CONTENT
        lp.gravity = Gravity.START or Gravity.CENTER_VERTICAL
        lp.marginStart = (marginStart * density).toInt()
        tvTitle.layoutParams = lp
        tvTitle.gravity = Gravity.START or Gravity.CENTER_VERTICAL
        tvTitle.setPadding(0, 0, 0, 0)
        tvTitle.setTextSize(
            TypedValue.COMPLEX_UNIT_PX,
            resources.getDimension(if (compact) R.dimen.fb_text_bar_title else R.dimen.fb_text_page_title)
        )
        btnBack.visibility = View.GONE
        pageTitleMarginStart = (marginStart * density).toInt()
        applyPageTitleMargin()
    }

    fun showBack(show: Boolean) {
        btnBack.visibility = if (show) View.VISIBLE else View.GONE
        // 二级页也可能是 Tab 页样式（设置 / 备份 / 导图）：标题要跟着让开返回键
        applyPageTitleMargin()
    }

    /**
     * 左对齐大标题时，返回键占住「13dp 边距 + 28dp 图标」这一块，
     * 标题得从它右侧 8dp 起排——否则图标直接压在第一个字上。
     * 只在 [usePageTitleStyle] 用过的页面里生效，居中标题本来就有 56dp padding，不用管。
     */
    private fun applyPageTitleMargin() {
        if (pageTitleMarginStart <= 0) return
        val target = if (btnBack.visibility == View.VISIBLE) {
            resources.getDimensionPixelSize(R.dimen.fb_bar_padding_left) +
                resources.getDimensionPixelSize(R.dimen.fb_bar_item_width) +
                resources.getDimensionPixelSize(R.dimen.fb_space_8)
        } else {
            pageTitleMarginStart
        }
        val lp = tvTitle.layoutParams as LayoutParams
        if (lp.marginStart == target) return
        lp.marginStart = target
        tvTitle.layoutParams = lp
    }

    fun showDivider(show: Boolean) {
        divider.visibility = if (show) View.VISIBLE else View.GONE
    }

    /**
     * 夜间配色（只给自带夜间开关的全屏页用，比如夜读导图）。
     *
     * 默认仍是白底黑字：本 App 的夜间是「页面自己换色」，不走系统 DayNight，
     * 所以标题栏也要由调用方显式告知，不能靠资源限定符自动变。
     */
    fun applyNightMode(on: Boolean) {
        setBackgroundColor(ContextCompat.getColor(context, if (on) R.color.fb_night_bar else R.color.fb_bar_bg))
        tvTitle.setTextColor(ContextCompat.getColor(context, if (on) R.color.fb_night_text else R.color.fb_text_title))
        // 图标本身是 @color/fb_icon 描边，靠 tint 换色；关掉时恢复成原色
        btnBack.setColorFilter(
            ContextCompat.getColor(context, if (on) R.color.fb_night_icon else R.color.fb_icon)
        )
        divider.setBackgroundColor(
            ContextCompat.getColor(context, if (on) R.color.fb_night_divider else R.color.fb_divider)
        )
    }

    fun clearActions() = actions.removeAllViews()

    /**
     * 右侧动作区整体显隐。
     *
     * 分屏这类「只看材料 + 题目」的专注版式里，动作区会把标题与卷面挤窄，整块收起来；
     * 收起后标题右侧没人占位，两侧让位宽度改成一样，题号才是真居中。
     * 重新显示时 [fitTitleBetweenActions] 的布局回调会把右侧让位宽度按动作区宽度算回来。
     */
    fun showActions(show: Boolean) {
        actions.visibility = if (show) View.VISIBLE else View.GONE
        if (show) return
        tvTitle.setPadding(tvTitle.paddingLeft, 0, tvTitle.paddingLeft, 0)
    }

    /** 右侧文字动作（主蓝 13sp），最后一个动作不再留右边距 */
    fun addTextAction(text: CharSequence, onClick: () -> Unit): TextView {
        val tv = TextView(context).apply {
            this.text = text
            setTextSize(
                TypedValue.COMPLEX_UNIT_PX,
                resources.getDimension(R.dimen.fb_text_body_sm)
            )
            setTextColor(ContextCompat.getColor(context, R.color.fb_primary))
            includeFontPadding = false
            gravity = Gravity.CENTER
            setPadding(
                resources.getDimensionPixelSize(R.dimen.fb_space_8),
                resources.getDimensionPixelSize(R.dimen.fb_space_4),
                resources.getDimensionPixelSize(R.dimen.fb_space_8),
                resources.getDimensionPixelSize(R.dimen.fb_space_4)
            )
            isClickable = true
            minWidth = (48 * density).toInt()
            minHeight = (48 * density).toInt()
            setOnClickListener { onClick() }
        }
        actions.addView(tv)
        return tv
    }

    /**
     * 右侧图标动作：48dp 触控容器内放置 28dp 视觉图标。
     * [touchWidth] 可收窄（解析页单题模式要在动作区再塞两颗星，顶栏宽度有限）。
     */
    fun addIconAction(
        @DrawableRes icon: Int,
        desc: CharSequence?,
        touchWidth: Int = (48 * density).toInt(),
        onClick: () -> Unit
    ): ImageView {
        val touch = (48 * density).toInt()
        val iv = ImageView(context).apply {
            layoutParams = LinearLayout.LayoutParams(touchWidth, touch)
            setImageResource(icon)
            contentDescription = desc
            val pad = resources.getDimensionPixelSize(R.dimen.fb_space_8)
            setPadding(pad, pad, pad, pad)
            isClickable = true
            setOnClickListener { onClick() }
        }
        actions.addView(iv)
        return iv
    }

}
