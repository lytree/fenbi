package com.lytree.qbank

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.databinding.ItemQuestionPageBinding
import com.lytree.qbank.engine.Policy
import com.lytree.qbank.ui.exam.QuestionCardBinder
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class LongTextAnswerCardTest {

    private val context = RuntimeEnvironment.getApplication().apply { setTheme(R.style.Theme_QBank) }

    private fun bind(
        binding: ItemQuestionPageBinding,
        q: Question,
        answers: MutableMap<Long, String>,
        state: AnswerState? = null,
        onFullScreen: ((Question, String) -> Unit)? = null
    ) {
        QuestionCardBinder.bind(
            b = binding,
            position = 0,
            q = q,
            answers = answers,
            marked = emptySet(),
            favorites = emptySet(),
            revealAnswers = false,
            policy = Policy.DEFAULT,
            fontScale = 1f,
            cb = QuestionCardBinder.Callbacks(
                onMarkToggle = {}, onFavoriteToggle = {}, onInkClicked = {},
                onNoteClicked = {}, onAnswerChanged = {},
                onTextAnswerChanged = {},
                onFullScreenWrite = onFullScreen
            ),
            answerState = state
        )
    }

    private fun edit(binding: ItemQuestionPageBinding): EditText {
        val fields = ArrayList<EditText>()
        fun visit(view: View) {
            if (view is EditText) fields += view
            if (view is ViewGroup) for (i in 0 until view.childCount) visit(view.getChildAt(i))
        }
        visit(binding.optionsBox)
        assertEquals("长文题卡应只有一个写作输入框", 1, fields.size)
        return fields.single()
    }

    private fun textViews(binding: ItemQuestionPageBinding): List<TextView> {
        val out = ArrayList<TextView>()
        fun visit(view: View) {
            if (view is TextView) out += view
            if (view is ViewGroup) for (i in 0 until view.childCount) visit(view.getChildAt(i))
        }
        visit(binding.optionsBox)
        return out
    }

    @Test
    fun recycled_card_does_not_leak_text_or_callbacks_between_questions() {
        val binding = ItemQuestionPageBinding.inflate(LayoutInflater.from(context))
        val answers = mutableMapOf<Long, String>()
        val q1 = Question(id = 101, type = QuestionType.SUBJECTIVE, stem = "第一题")
        val q2 = Question(id = 202, type = QuestionType.SUBJECTIVE, stem = "第二题")

        bind(binding, q1, answers)
        edit(binding).setText("第一题答案\n第二行;特殊字符\\,\u001F")
        assertEquals("第一题答案\n第二行;特殊字符\\,\u001F", answers[101])

        var fullScreenQid = 0L
        bind(binding, q2, answers, onFullScreen = { q, _ -> fullScreenQid = q.id })
        assertEquals("", edit(binding).text.toString())
        edit(binding).setText("第二题独立答案")
        assertEquals("第二题独立答案", answers[202])
        assertEquals("第一题答案\n第二行;特殊字符\\,\u001F", answers[101])

        val fullButton = textViews(binding).first { it.text == "全屏写作" }
        assertTrue(fullButton.minHeight >= (48 * context.resources.displayMetrics.density).toInt())
        assertTrue(fullButton.contentDescription.toString().contains("第 1 题"))
        fullButton.performClick()
        assertEquals(202, fullScreenQid)

        bind(
            binding, q1, answers,
            AnswerState.text(101, answers[101].orEmpty(), AnswerState.KIND_SUBJECTIVE, 1)
        )
        assertEquals(answers[101], edit(binding).text.toString())
    }

    @Test
    fun soft_max_keeps_overflow_while_hard_max_rejects_whole_insert() {
        val softResponse = ResponseSpec(kind = "longText", maxChars = 3)
        val soft = Question(
            id = 301, type = QuestionType.SUBJECTIVE,
            responseJson = softResponse.toJson().toString()
        )
        val binding = ItemQuestionPageBinding.inflate(LayoutInflater.from(context))
        val answers = mutableMapOf<Long, String>()
        bind(binding, soft, answers)
        edit(binding).setText("abcd")
        assertEquals("abcd", answers[301])
        assertTrue(textViews(binding).any { it.text.toString().contains("已超过上限") })

        val hardJson = JSONObject(soft.responseJson).put("hardMax", true).toString()
        val hard = soft.copy(id = 302, responseJson = hardJson)
        val hardAnswers = mutableMapOf<Long, String>()
        bind(binding, hard, hardAnswers)
        edit(binding).setText("abc")
        edit(binding).setText("abcd")
        assertEquals("abc", edit(binding).text.toString())
        assertEquals("abc", hardAnswers[302])
    }
}
