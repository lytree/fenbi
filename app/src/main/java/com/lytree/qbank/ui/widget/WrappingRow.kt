package com.lytree.qbank.ui.widget

import com.lytree.qbank.ui.*

import android.content.Context
import android.util.AttributeSet
import android.view.View
import android.view.ViewGroup

/** Measured-width chips: no hidden off-screen labels, including inside split panes. */
class WrappingRow @JvmOverloads constructor(
    context: Context, attrs: AttributeSet? = null
) : ViewGroup(context, attrs) {
    private val gap = (6 * resources.displayMetrics.density).toInt()
    override fun generateDefaultLayoutParams() = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val limit = MeasureSpec.getSize(widthMeasureSpec).coerceAtLeast(1)
        var x = 0
        var y = 0
        var line = 0
        for (i in 0 until childCount) {
            val child = getChildAt(i)
            if (child.visibility == View.GONE) continue
            child.measure(MeasureSpec.makeMeasureSpec(limit, MeasureSpec.AT_MOST),
                MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
            if (x > 0 && x + child.measuredWidth > limit) {
                y += line + gap
                x = 0
                line = 0
            }
            x += child.measuredWidth + gap
            line = maxOf(line, child.measuredHeight)
        }
        setMeasuredDimension(resolveSize(limit, widthMeasureSpec), resolveSize(y + line, heightMeasureSpec))
    }
    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        var x = 0
        var y = 0
        var line = 0
        val rtl = layoutDirection == View.LAYOUT_DIRECTION_RTL
        for (i in 0 until childCount) {
            val child = getChildAt(i)
            if (child.visibility == View.GONE) continue
            val w = child.measuredWidth
            val h = child.measuredHeight
            if (x > 0 && x + w > width) {
                y += line + gap
                x = 0
                line = 0
            }
            val left = if (rtl) width - x - w else x
            child.layout(left, y, left + w, y + h)
            x += w + gap
            line = maxOf(line, h)
        }
    }
}

/** Pure responsive policy shared with JVM tests. */
internal object AnswerDisplayPolicy {
    fun stackAnswers(hasOptions: Boolean, correct: String, mine: String, fontScale: Float) =
        !hasOptions || correct.length > 10 || mine.length > 10 ||
            correct.contains('\n') || mine.contains('\n') || fontScale > 1.25f
}
