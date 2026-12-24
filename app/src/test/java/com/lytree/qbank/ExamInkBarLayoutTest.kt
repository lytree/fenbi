package com.lytree.qbank

import android.view.LayoutInflater
import android.view.View
import com.lytree.qbank.databinding.ActivityExamBinding
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import com.lytree.qbank.ui.exam.configurePracticeInk
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/**
 * 写画工具条由横跨父容器的约束定位：顶边贴父容器顶、底边贴标题栏底，
 * 所以可见时正好盖住「不限时」那一行标题栏，不再单独占一行卷面。
 */
@RunWith(RobolectricTestRunner::class)
class ExamInkBarLayoutTest {
    @Test
    fun inkBarCoversTopBar() {
        val ctx = RuntimeEnvironment.getApplication().apply { setTheme(R.style.Theme_QBank) }
        val b = ActivityExamBinding.inflate(LayoutInflater.from(ctx))
        val root = b.root
        b.inkBar.root.visibility = View.VISIBLE
        root.measure(
            View.MeasureSpec.makeMeasureSpec(1080, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(1920, View.MeasureSpec.EXACTLY)
        )
        root.layout(0, 0, 1080, 1920)
        assertEquals(0, b.inkBar.root.top)
        assertEquals(b.topBar.bottom, b.inkBar.root.bottom)
    }

    @Test
    fun practiceInkToolsHaveSafeInsetsAndKeepTouchTargetsOnWideAndNarrowWindows() {
        val ctx = RuntimeEnvironment.getApplication().apply { setTheme(R.style.Theme_QBank) }
        val density = ctx.resources.displayMetrics.density
        val b = ActivityExamBinding.inflate(LayoutInflater.from(ctx))
        b.configurePracticeInk()
        b.inkBar.root.visibility = View.VISIBLE
        fun layout(widthDp: Int) {
            val w = (widthDp * density).toInt()
            val h = (640 * density).toInt()
            repeat(3) {
                // Simulate the next traversal after an inset change during layout.
                b.inkBar.inkBarContent.forceLayout()
                b.inkBar.root.forceLayout()
                b.root.forceLayout()
                b.root.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
                b.root.layout(0, 0, w, h)
            }
        }
        for (widthDp in listOf(960,360,320)) {
            layout(widthDp)
            val row = b.inkBar.inkBarContent
            val close = b.inkBar.btnInkClose
            val clear = b.inkBar.btnInkClear
            val expected = (((widthDp - 288) / 2).coerceIn(8,64)*density).toInt()
            assertEquals(expected, row.paddingStart)
            assertEquals(expected, row.paddingEnd)
            assertEquals((48*density).toInt(), close.width)
            assertEquals((48*density).toInt(), clear.width)
            assertTrue("width=$widthDp close.left=${close.left}, inset=$expected", close.left >= expected)
            assertTrue("width=$widthDp right inset=${row.width-clear.right}, expected=$expected", row.width-clear.right >= expected)
            assertTrue(b.inkBar.root.isClickable)
        }
    }
}