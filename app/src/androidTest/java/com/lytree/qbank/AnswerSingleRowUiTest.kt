package com.lytree.qbank

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.ContextThemeWrapper
import android.view.LayoutInflater
import android.view.View
import android.widget.LinearLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.databinding.ViewFbAnswerSummaryBinding
import com.lytree.qbank.ui.exam.AnswerSummary
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Actual Android text layout and scrolling: synthetic content only, no database reads/writes. */
@RunWith(AndroidJUnit4::class)
class AnswerSingleRowUiTest {
    @Test fun shortWrongAndLongAnswersStayOneRowAtNarrowAndNormalWidths() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = ContextThemeWrapper(instrumentation.targetContext, R.style.Theme_QBank)
        val density = context.resources.displayMetrics.density
        instrumentation.runOnMainSync {
            val b = ViewFbAnswerSummaryBinding.inflate(LayoutInflater.from(context))
            fun layout(dp: Int) {
                val width = (dp * density).toInt()
                b.root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
                b.root.layout(0, 0, b.root.measuredWidth, b.root.measuredHeight)
            }
            fun image(name: String) {
                val bmp = Bitmap.createBitmap(b.root.width, b.root.height, Bitmap.Config.ARGB_8888)
                b.root.draw(Canvas(bmp))
                File(context.filesDir, name).outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG,100,it) }
                bmp.recycle()
            }
            val q = Question(type = QuestionType.SINGLE, answer = "B")
            AnswerSummary.bind(b,q,"A",AnswerResult(q,"A",0.0,1.0,false,false))
            layout(360)
            assertEquals(LinearLayout.HORIZONTAL,b.answerColumns.orientation)
            assertEquals(b.correctGroup.top,b.mineGroup.top)
            assertEquals(1,b.tvCorrectValue.lineCount)
            assertEquals(1,b.tvMineValue.lineCount)
            assertEquals("B",b.tvCorrectValue.text.toString())
            assertEquals("A",b.tvMineValue.text.toString())
            assertFalse(b.answerRowScroll.canScrollHorizontally(1))
            assertEquals(context.getColor(R.color.fb_success),b.tvCorrectValue.currentTextColor)
            assertEquals(context.getColor(R.color.fb_danger),b.tvMineValue.currentTextColor)
            image("answer-row-short.png")
            val long = "参考答案甲乙\n第二行完整内容".repeat(8)
            val mine = "我的完整作答".repeat(14)
            val fill=Question(type=QuestionType.FILL,answer=long)
            AnswerSummary.bind(b,fill,mine,AnswerResult(fill,mine,0.0,1.0,false,false),
                displayCorrectAnswer=long,displayUserAnswer=mine,fontScale=1.5f)
            layout(220)
            assertEquals(LinearLayout.HORIZONTAL,b.answerColumns.orientation)
            assertEquals(LinearLayout.HORIZONTAL,b.correctGroup.orientation)
            assertEquals(LinearLayout.HORIZONTAL,b.mineGroup.orientation)
            assertEquals(1,b.tvCorrectValue.lineCount)
            assertEquals(1,b.tvMineValue.lineCount)
            assertEquals(long,b.tvCorrectValue.text.toString())
            assertEquals(mine,b.tvMineValue.text.toString())
            assertTrue(b.answerRowScroll.canScrollHorizontally(1))
            b.answerRowScroll.scrollTo(b.answerColumns.width,0)
            assertTrue(b.answerRowScroll.scrollX>0)
            image("answer-row-overflow.png")
            AnswerSummary.bind(b,q,"A",AnswerResult(q,"A",0.0,1.0,false,false),night=true)
            layout(360)
            assertEquals(0,b.answerRowScroll.scrollX)
            assertEquals(context.getColor(R.color.fb_night_success),b.tvCorrectValue.currentTextColor)
            assertEquals(context.getColor(R.color.fb_night_danger),b.tvMineValue.currentTextColor)
            image("answer-row-night.png")
        }
    }
}
