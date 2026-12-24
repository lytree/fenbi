package com.lytree.qbank

import android.view.MotionEvent
import com.lytree.qbank.ui.annotation.InkOverlay
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class ExamInkTest {
    @Test
    fun sharedMaterialAndAdjacentCardsRespectBoundQuestion() {
        var question = 1L
        val ink = InkOverlay(RuntimeEnvironment.getApplication()).apply {
            layout(0, 0, 1000, 1000)
            restrictToBoundQuestion = true
            railVisible = false
            materialScroll = androidx.core.widget.NestedScrollView(context)
            scrollTargetResolver = { _, _ -> error("标注时不应触发边缘滚动") }
            anchorSource = {
                listOf(
                    InkOverlay.Anchor(InkOverlay.TargetKind.MATERIAL, question, 0f, 0f, 500f, 1000f),
                    InkOverlay.Anchor(1L, 500f, 0f, 500f, 500f),
                    InkOverlay.Anchor(2L, 500f, 500f, 500f, 500f)
                )
            }
            bindQuestion(question)
            writeMode = true
        }
        fun stroke(x: Float, y: Float) {
            for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
                val event = MotionEvent.obtain(1, 2, action, x, y, 0)
                assertTrue(ink.onTouchEvent(event))
                event.recycle()
            }
        }
        stroke(999f, 300f)
        stroke(750f, 750f)
        assertEquals(1, ink.strokeCount)
        stroke(1f, 600f)
        assertEquals(1, ink.strokeCount)
        question = 2L
        ink.bindQuestion(question)
        assertEquals(0, ink.strokeCount)
        stroke(1f, 600f)
        assertEquals(1, ink.strokeCount)
        ink.clear()
        ink.bindMaterial(1L)
        assertEquals(1, ink.strokeCount)
        ink.bindQuestion(1L)
        assertEquals(1, ink.strokeCount)
    }
}
