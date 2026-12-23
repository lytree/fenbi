package com.lytree.qbank

import android.view.LayoutInflater
import android.view.View
import android.widget.LinearLayout
import com.lytree.qbank.databinding.FragmentStudyBinding
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import kotlin.math.roundToInt

@RunWith(RobolectricTestRunner::class)
class StudyOverviewLayoutTest {
    @Test fun compactMetricsUseOneRowOnWideScreensAndKeepTouchTargets() {
        val context = RuntimeEnvironment.getApplication().apply { setTheme(R.style.Theme_QBank) }
        val b = FragmentStudyBinding.inflate(LayoutInflater.from(context))
        val density = context.resources.displayMetrics.density
        fun measure(width: Int): Int {
            b.overviewBox.measure(View.MeasureSpec.makeMeasureSpec((width * density).roundToInt(), View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec((800 * density).roundToInt(), View.MeasureSpec.AT_MOST))
            return b.overviewBox.measuredHeight
        }
        val narrow = measure(360)
        assertEquals(LinearLayout.VERTICAL, b.overviewMetrics.orientation)
        assertEquals((14 * density).roundToInt(), b.overviewBox.paddingTop + b.overviewBox.paddingBottom)
        val wide = measure(1000)
        assertEquals(LinearLayout.HORIZONTAL, b.overviewMetrics.orientation)
        assertTrue("width-adapted height: ${wide / density}dp vs ${narrow / density}dp", wide < narrow)
        listOf(b.quickDue, b.quickWrong, b.quickFavorite, b.quickPending).forEach {
            assertTrue(it.isClickable)
            assertTrue(it.measuredHeight >= (48 * density).roundToInt())
        }
        measure(360)
        assertEquals(LinearLayout.VERTICAL, b.overviewMetrics.orientation)
    }
}
