package com.lytree.qbank.ui.study

import android.content.Context
import android.util.AttributeSet
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import com.lytree.qbank.R
import kotlin.math.roundToInt

/** Keep both metric groups in one row only when the actual available width can fit them. */
class StudyOverviewMetricsLayout @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : LinearLayout(context, attrs, defStyleAttr) {
    private var wide: Boolean? = null

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val available = View.MeasureSpec.getSize(widthMeasureSpec) - paddingStart - paddingEnd
        val fontScale = resources.configuration.fontScale.coerceAtLeast(1f)
        val horizontal = View.MeasureSpec.getMode(widthMeasureSpec) != View.MeasureSpec.UNSPECIFIED &&
            available >= dp(700f * fontScale)
        if (wide != horizontal) {
            wide = horizontal
            orientation = if (horizontal) HORIZONTAL else VERTICAL
            gravity = if (horizontal) Gravity.CENTER_VERTICAL else Gravity.TOP
            fun group(id: Int, weight: Float) {
                findViewById<View>(id)?.layoutParams?.let { params ->
                    (params as LayoutParams).apply {
                        width = if (horizontal) 0 else LayoutParams.MATCH_PARENT
                        height = LayoutParams.WRAP_CONTENT
                        this.weight = if (horizontal) weight else 0f
                    }
                }
            }
            group(R.id.mainMetrics, 3f)
            group(R.id.quickActions, 4f)
            (findViewById<View>(R.id.quickDivider)?.layoutParams as? LayoutParams)?.apply {
                width = if (horizontal) dp(1f) else LayoutParams.MATCH_PARENT
                height = if (horizontal) dp(36f) else dp(1f)
                marginStart = if (horizontal) dp(8f) else 0
                marginEnd = if (horizontal) dp(8f) else 0
                topMargin = if (horizontal) 0 else dp(4f)
                bottomMargin = 0
            }
        }
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }

    private fun dp(value: Float): Int = (value * resources.displayMetrics.density).roundToInt()
}
