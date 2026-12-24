package com.lytree.qbank

import android.view.LayoutInflater
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.databinding.ViewFbAnswerBlockBinding
import com.lytree.qbank.ui.exam.AnswerBlock
import com.lytree.qbank.ui.widget.AnswerDisplayPolicy
import com.lytree.qbank.ui.widget.WrappingRow
import com.lytree.qbank.ui.record.reportWrongIndices
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class FenbiResponsiveAnswerTest {
    private val context = RuntimeEnvironment.getApplication().apply { setTheme(R.style.Theme_QBank) }

    @Test fun longResponsesStackAndAllLayoutTypesRemainReadable() {
        assertFalse(AnswerDisplayPolicy.stackAnswers(true, "A", "B", 1f))
        assertTrue(AnswerDisplayPolicy.stackAnswers(true, "A", "B", 1.5f))
        assertTrue(AnswerDisplayPolicy.stackAnswers(true, "A,B,C,D,E,F", "B", 1f))
        for (type in QuestionType.entries) {
            assertEquals(!type.hasOptions, AnswerDisplayPolicy.stackAnswers(type.hasOptions, "A", "B", 1f))
        }
        val b = ViewFbAnswerBlockBinding.inflate(LayoutInflater.from(context))
        val q = Question(type = QuestionType.SUBJECTIVE, answer = "参考答案".repeat(40), analysis = "完整解析")
        AnswerBlock.bind(b, q, "本次长文".repeat(50), savedResult = AnswerResult(q, "文本", 0.0, 10.0, false, false, pendingReview = true))
        assertEquals(LinearLayout.VERTICAL, b.summary.answerColumns.orientation)
        assertEquals(View.VISIBLE, b.summary.mineGroup.visibility)
        assertTrue(b.summary.tvResult.text.toString().contains("待人工评分"))
        val short = Question(type = QuestionType.SINGLE, answer = "B", analysis = "解析")
        AnswerBlock.bind(b, short, "B", savedResult = AnswerResult(short, "B", 1.0, 1.0, true, false))
        assertEquals(LinearLayout.HORIZONTAL, b.summary.answerColumns.orientation)
        assertEquals(View.GONE, b.summary.mineGroup.visibility)
        AnswerBlock.bind(b, short, "A", savedResult = AnswerResult(short, "A", 0.0, 1.0, false, false))
        assertEquals(View.VISIBLE, b.summary.mineGroup.visibility)
    }

    @Test fun solutionPanelActuallyCollapsesAndFontSizeIsApplied() {
        val b = ViewFbAnswerBlockBinding.inflate(LayoutInflater.from(context))
        val q = Question(type = QuestionType.SINGLE, answer = "A", analysis = "这是解析")
        AnswerBlock.bind(b, q, "B", fontScale = 1f)
        val original = b.analysis.tvAnalysis.textSize
        assertEquals(View.VISIBLE, b.analysis.tvAnalysis.visibility)
        b.analysis.btnAnalysisHeader.performClick()
        assertEquals(View.GONE, b.analysis.tvAnalysis.visibility)
        b.analysis.btnAnalysisHeader.performClick()
        assertEquals(View.VISIBLE, b.analysis.tvAnalysis.visibility)
        AnswerBlock.bind(b, q, "B", fontScale = 1.5f)
        assertEquals(original * 1.5f, b.analysis.tvAnalysis.textSize, 0.01f)
    }

    @Test fun chipsWrapAtNarrowPaneWidthWithoutClipping() {
        val row = WrappingRow(context)
        repeat(5) {
            row.addView(TextView(context).apply {
                text = "较长分类标签 $it"
                minimumWidth = 70
            })
        }
        row.measure(View.MeasureSpec.makeMeasureSpec(100, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
        row.layout(0, 0, row.measuredWidth, row.measuredHeight)
        assertTrue(row.getChildAt(4).top > row.getChildAt(0).top)
        for (i in 0 until row.childCount) {
            assertTrue(row.getChildAt(i).right <= row.width)
            assertTrue(row.getChildAt(i).bottom <= row.height)
        }
    }

    @Test fun wrongCountUsesTheSameIndicesAsWrongReviewIncludingPartial() {
        val q = Question(answer = "BC")
        val base = AnswerResult(q, "B", 0.0, 1.0, false, false)
        val r = ExamRecord(results = listOf(base, base.copy(partial = true),
            base.copy(pendingReview = true), base.copy(pending = true),
            base.copy(userAnswer = ""), base.copy(correct = true)))
        assertEquals(listOf(0, 1), reportWrongIndices(r))
    }
}
