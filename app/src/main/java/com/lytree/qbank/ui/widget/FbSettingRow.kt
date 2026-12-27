package com.lytree.qbank.ui.widget

import com.lytree.qbank.ui.*

import android.content.Context
import android.util.AttributeSet
import android.util.TypedValue
import android.view.Gravity
import android.view.LayoutInflater
import android.widget.LinearLayout
import android.widget.TextView
import com.lytree.qbank.R

/**
 * 设置首页的入口行：标题 + 一行状态摘要 + 右侧 chevron。
 *
 * 摘要只放「现在是什么状态」，例如登录账号、本地备份份数、当前字号；
 * 具体表单放在二级页，首页保持一屏可扫完。
 */
class FbSettingRow @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : LinearLayout(context, attrs, defStyleAttr) {

    private val tvTitle: TextView
    private val tvSummary: TextView

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = resources.getDimensionPixelSize(R.dimen.fb_row_h)
        setPadding(0, dp(6), 0, dp(6))
        val ripple = TypedValue()
        context.theme.resolveAttribute(android.R.attr.selectableItemBackground, ripple, true)
        setBackgroundResource(ripple.resourceId)
        isClickable = true
        isFocusable = true

        LayoutInflater.from(context).inflate(R.layout.view_fb_setting_row, this, true)
        tvTitle = findViewById(R.id.tvSettingTitle)
        tvSummary = findViewById(R.id.tvSettingSummary)
    }

    fun showOpenLabel() {
        findViewById<android.view.View>(R.id.ivSettingArrow).visibility = GONE
        addView(TextView(context).apply {
            setText(R.string.training_open)
            setBackgroundResource(R.drawable.bg_fb_btn_ghost)
            setTextColor(context.getColor(R.color.fb_primary))
            textSize = 13f
            setPadding(dp(10), dp(4), dp(10), dp(4))
        })
    }

    fun setTitle(text: CharSequence) {
        tvTitle.text = text
    }

    fun setSummary(text: CharSequence) {
        tvSummary.text = text
        tvSummary.visibility = if (text.isBlank()) GONE else VISIBLE
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density + 0.5f).toInt()
}
