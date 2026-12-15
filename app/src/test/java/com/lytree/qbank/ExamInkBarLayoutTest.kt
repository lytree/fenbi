package com.lytree.qbank

import android.view.LayoutInflater
import android.view.View
import com.lytree.qbank.databinding.ActivityExamBinding
import org.junit.Assert.assertEquals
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
}
