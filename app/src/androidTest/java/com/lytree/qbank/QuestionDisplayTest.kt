package com.lytree.qbank

import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.SystemClock
import android.util.Base64
import android.view.ContextThemeWrapper
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.core.widget.NestedScrollView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.ui.render.ImageLoader
import com.lytree.qbank.ui.annotation.InkOverlay
import com.lytree.qbank.ui.render.MaterialRenderer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class QuestionDisplayTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = ContextThemeWrapper(instrumentation.targetContext, R.style.Theme_QBank)

    @Test
    fun bothMenusGroupFontThemeAndBrowseMode() {
        instrumentation.runOnMainSync {
            for (layout in listOf(R.layout.activity_exam, R.layout.activity_question_review)) {
                val root = LayoutInflater.from(context).inflate(layout, null)
                val font = root.findViewById<View>(R.id.rowFontSize)
                val rows = font.parent as ViewGroup
                assertSame(root.findViewById<View>(R.id.rowDayNight), rows.getChildAt(rows.indexOfChild(font) + 1))
                assertSame(root.findViewById<View>(R.id.rowBrowseMode), rows.getChildAt(rows.indexOfChild(font) + 2))
            }
        }
    }

    @Test
    fun materialHandleScrollsDuringWritingEvenWithQuestionRailOff() {
        instrumentation.runOnMainSync {
            val d = context.resources.displayMetrics.density
            val pane = LinearLayout(context)
            val scroll = NestedScrollView(context)
            scroll.addView(View(context).apply { minimumHeight = 3000 }, 400, ViewGroup.LayoutParams.WRAP_CONTENT)
            pane.addView(scroll, 400, 800)
            fun exact(size: Int) = View.MeasureSpec.makeMeasureSpec(size, View.MeasureSpec.EXACTLY)
            pane.measure(exact(400), exact(800))
            pane.layout(0, 0, 400, 800)
            assertEquals(3000, scroll.getChildAt(0).height)
            assertTrue(scroll.canScrollVertically(1))
            val ink = InkOverlay(context).apply {
                layout(0, 0, 1000, 800)
                railVisible = false
                materialScroll = scroll
                restrictToBoundQuestion = true
                writeMode = true
            }
            val canvas = Canvas(Bitmap.createBitmap(1000, 800, Bitmap.Config.ARGB_8888))
            val now = SystemClock.uptimeMillis()
            fun touch(action: Int, y: Float) {
                val event = MotionEvent.obtain(now, SystemClock.uptimeMillis(), action, 400 - 16 * d, y, 0)
                ink.onTouchEvent(event)
                event.recycle()
            }
            ink.draw(canvas)
            touch(MotionEvent.ACTION_DOWN, 30 * d)
            touch(MotionEvent.ACTION_MOVE, 800f)
            touch(MotionEvent.ACTION_UP, 800f)
            assertEquals(2200, scroll.scrollY)
            ink.draw(canvas)
            touch(MotionEvent.ACTION_DOWN, 800 - 20 * d)
            touch(MotionEvent.ACTION_MOVE, 0f)
            touch(MotionEvent.ACTION_UP, 0f)
            assertEquals(0, scroll.scrollY)
            assertEquals(0, ink.strokeCount)
        }
    }

    @Test
    fun smallPortraitFillsColumnAndKeepsAspectRatio() {
        val bytes = ByteArrayOutputStream()
        Bitmap.createBitmap(20, 40, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, bytes)
        val src = "data:image/png;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
        val ready = CountDownLatch(1)
        ImageLoader.load(context, src, 600) { ready.countDown() }
        assertTrue(ready.await(5, TimeUnit.SECONDS))
        instrumentation.runOnMainSync {
            for ((suffix, width) in listOf("" to 600, "{size=natural}" to 40)) {
                val ref = requireNotNull(MaterialRenderer.parseImageLine("![图]($src)$suffix"))
                val holder = MaterialRenderer.buildImage(
                    context, ref.src, ref.alt, false, maxHeightDp = 100f, reqWidthPx = 600,
                    fillWidth = ref.size == MaterialRenderer.ImageSize.FULL
                ) as ViewGroup
                holder.measure(View.MeasureSpec.makeMeasureSpec(600, View.MeasureSpec.EXACTLY), 0)
                val image = (0 until holder.childCount).map { holder.getChildAt(it) }.filterIsInstance<ImageView>().single()
                assertEquals(width, image.measuredWidth)
                assertEquals(width * 2, image.measuredHeight)
            }
        }
    }
}
