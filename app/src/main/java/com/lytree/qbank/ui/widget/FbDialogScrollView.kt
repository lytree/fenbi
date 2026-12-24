package com.lytree.qbank.ui.widget

import com.lytree.qbank.ui.*

import android.content.Context
import android.util.AttributeSet
import android.widget.ScrollView

/** `ScrollView` with a measured height cap; short content keeps wrapping, long content scrolls. */
class FbDialogScrollView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : ScrollView(context, attrs, defStyleAttr) {

    var maxHeightPx: Int = Int.MAX_VALUE
        set(value) {
            field = value.coerceAtLeast(0)
            requestLayout()
        }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val maxH = maxHeightPx
        if (maxH == Int.MAX_VALUE) {
            super.onMeasure(widthMeasureSpec, heightMeasureSpec)
            return
        }

        val mode = MeasureSpec.getMode(heightMeasureSpec)
        val size = MeasureSpec.getSize(heightMeasureSpec)
        val constrainedSize = if (mode == MeasureSpec.UNSPECIFIED) {
            maxH
        } else {
            minOf(size, maxH)
        }
        val constrainedSpec = MeasureSpec.makeMeasureSpec(constrainedSize, MeasureSpec.AT_MOST)
        super.onMeasure(widthMeasureSpec, constrainedSpec)
    }
}
