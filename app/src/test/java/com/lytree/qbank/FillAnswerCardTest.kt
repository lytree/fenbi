package com.lytree.qbank

import android.content.ContextWrapper
import android.view.LayoutInflater
import android.widget.EditText
import android.widget.TextView
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.R
import com.lytree.qbank.databinding.ItemQuestionPageBinding
import com.lytree.qbank.engine.Policy
import com.lytree.qbank.ui.exam.QuestionCardBinder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class FillAnswerCardTest {

    private val context = RuntimeEnvironment.getApplication().apply { setTheme(R.style.Theme_QBank) }
    private lateinit var binding: ItemQuestionPageBinding

    private fun bind(
        q: Question,
        answers: MutableMap<Long, String>,
        state: AnswerState? = null,
        readOnly: Boolean = false,
        reveal: Boolean = false
    ): ItemQuestionPageBinding {
        binding = ItemQuestionPageBinding.inflate(LayoutInflater.from(context))
        QuestionCardBinder.bind(
            b = binding,
            position = 0,
            q = q,
            answers = answers,
            marked = emptySet(),
            favorites = emptySet(),
            revealAnswers = reveal,
            policy = Policy.DEFAULT,
            fontScale = 1f,
            cb = QuestionCardBinder.Callbacks(
                onMarkToggle = {}, onFavoriteToggle = {}, onInkClicked = {},
                onNoteClicked = {}, onAnswerChanged = {}
            ),
            readOnly = readOnly,
            answerState = state
        )
        return binding
    }

    private fun edits(binding: ItemQuestionPageBinding): List<EditText> {
        val out = ArrayList<EditText>()
        fun visit(view: android.view.View) {
            if (view is EditText) out.add(view)
            if (view is android.view.ViewGroup) {
                for (i in 0 until view.childCount) visit(view.getChildAt(i))
            }
        }
        visit(binding.optionsBox)
        return out
    }

    @Test
    fun three_blanks_keep_position_after_rebind_and_edit() {
        val response = ResponseSpec(kind = "blanks", expectedCount = 3)
        val q = Question(
            id = 7, type = QuestionType.FILL, stem = "三空", answer = "甲||乙||丙",
            responseJson = response.toJson().toString()
        )
        val answers = mutableMapOf<Long, String>()
        bind(q, answers)
        val fields = edits(binding)
        assertEquals(3, fields.size)
        fields[0].setText("一")
        fields[1].setText("二")
        fields[2].setText("三")
        assertEquals("一||二||三", answers[7])

        // 模拟 ViewHolder 回收后绑定另一题，再绑回本题：先清容器、后 setText，不能串值。
        val other = q.copy(id = 8, stem = "另一题", answer = "子||丑||寅")
        bind(other, mutableMapOf())
        bind(q, answers, AnswerState.blanks(7, listOf("一", "二", "三"), 1))
        assertEquals(listOf("一", "二", "三"), edits(binding).map { it.text.toString() })
        assertEquals("第 1 空", fields[0].hint)
        assertTrue(fields.all { it.minHeight >= (48 * context.resources.displayMetrics.density).toInt() })
    }

    @Test
    fun clearing_all_blanks_is_unanswered_and_keeps_partial_positions() {
        val q = Question(
            id = 71, type = QuestionType.FILL, stem = "两空", answer = "甲||乙",
            responseJson = ResponseSpec(kind = "blanks", expectedCount = 2).toJson().toString()
        )
        val answers = mutableMapOf<Long, String>()
        val fields = edits(bind(q, answers))
        fields[1].setText("乙")
        assertEquals("||乙", answers[q.id])
        fields[1].setText("")
        assertEquals("", answers[q.id])
        val judged = com.lytree.qbank.engine.Judge.judge(q, "||", state = AnswerState.blanks(q.id, listOf("", "")))
        val legacy = com.lytree.qbank.engine.Judge.judge(q.copy(responseJson = ResponseSpec(kind = "blanks").toJson().toString()), "||")
        val summary = com.lytree.qbank.engine.Judge.summarize(listOf(judged, legacy))
        assertEquals(0, summary.answered)
        assertEquals(2, summary.blank)
        assertEquals(0, summary.wrong)
        assertEquals(0.0, summary.score, 0.0)
    }

    @Test
    fun number_field_has_unit_and_invalid_format_is_editable() {
        val response = ResponseSpec(
            kind = "number",
            number = com.lytree.qbank.data.model.NumberSpec(unit = "m", unitRequired = true)
        )
        val q = Question(
            id = 9, type = QuestionType.FILL, stem = "长度", answer = "10",
            responseJson = response.toJson().toString()
        )
        val answers = mutableMapOf<Long, String>()
        bind(q, answers)
        val fields = edits(binding)
        assertEquals(2, fields.size)
        assertEquals("", fields[1].text.toString())
        assertEquals("单位（必填）", fields[1].hint.toString())
        fields[0].setText("10.5")
        assertEquals("10.5", answers[9])
        fields[1].setText("m")
        assertEquals("10.5 m", answers[9])

        fields[0].setText("1..2")
        assertEquals("1..2 m", answers[9])
        val statuses = ArrayList<String>()
        fun collect(view: android.view.View) {
            if (view is TextView && view.text.contains("格式")) statuses += view.text.toString()
            if (view is android.view.ViewGroup) for (i in 0 until view.childCount) collect(view.getChildAt(i))
        }
        collect(binding.optionsBox)
        assertTrue(statuses.any { it.contains("数值格式") })
        fields[0].setText("")
        assertEquals("", answers[q.id])
    }

    @Test
    fun read_only_fill_does_not_attach_editing() {
        val q = Question(id = 10, type = QuestionType.FILL, stem = "只读", answer = "甲")
        val answers = mutableMapOf(10L to "甲")
        bind(q, answers, readOnly = true, reveal = true)
        val field = edits(binding).single()
        assertEquals("甲", field.text.toString())
        assertEquals(null, field.keyListener)
    }
    @Test
    fun multiple_blanks_summary_displays_numbered_values_without_changing_wire_answer() {
        val q = Question(id = 11, type = QuestionType.FILL, stem = "两空", answer = "甲||乙",
            responseJson = ResponseSpec(kind = "blanks", expectedCount = 2).toJson().toString())
        val answers = mutableMapOf(11L to "甲||丙")
        val result = bind(q, answers, AnswerState.blanks(11, listOf("甲", "丙")), readOnly = true, reveal = true)
        assertEquals("1. 甲　2. 乙", result.answerBlock.summary.tvCorrectValue.text.toString())
        assertEquals("1. 甲　2. 丙", result.answerBlock.summary.tvMineValue.text.toString())
        assertEquals("甲||丙", answers[11L])
    }

}
