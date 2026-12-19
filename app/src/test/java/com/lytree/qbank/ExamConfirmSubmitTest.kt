import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.ui.ExamActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class ExamConfirmSubmitTest {

    @Suppress("UNCHECKED_CAST")
    @Test
    fun `last question shows live answer counts and submit action`() {
        val activity = Robolectric.buildActivity(ExamActivity::class.java).get()
        val questions = activity.javaClass.getDeclaredField("questions").apply { isAccessible = true }
            .get(activity) as ArrayList<Question>
        questions.add(Question(id = 1L, type = QuestionType.SINGLE))
        questions.add(Question(id = 2L, type = QuestionType.FILL, answer = "a||b",
            responseJson = """{"expectedCount":2}"""))
        val answers = activity.javaClass.getDeclaredField("answers").apply { isAccessible = true }
            .get(activity) as HashMap<Long, String>
        val card = com.lytree.qbank.databinding.ItemQuestionPageBinding.inflate(activity.layoutInflater)
        val bind = activity.javaClass.getDeclaredMethod("bindExamEnd", card.javaClass, Int::class.javaPrimitiveType)
            .apply { isAccessible = true }
        bind.invoke(activity, card, 0)
        assertEquals(android.view.View.GONE, card.examEnd.visibility)
        bind.invoke(activity, card, 1)
        assertEquals(android.view.View.VISIBLE, card.examEnd.visibility)
        assertTrue(card.endCard.text.contains("未答 2"))
        assertTrue(card.endSubmit.hasOnClickListeners())
        assertTrue(card.endCard.hasOnClickListeners())
        answers[1L] = "A"
        answers[2L] = "a||"
        activity.javaClass.getDeclaredMethod("refreshExamEnd").apply { isAccessible = true }.invoke(activity)
        assertTrue(card.endCard.text.contains("已答 1 · 未答 0 · 部分作答 1"))
    }

    @Test
    fun `question numbers are one based and bounded`() {
        val activity = Robolectric.buildActivity(ExamActivity::class.java).get()

        assertEquals("1,4,9", activity.formatQuestionNumbers(listOf(0, 3, 8)))
        val long = activity.formatQuestionNumbers((0 until 40).toList(), maxShown = 3)
        assertTrue(long.contains("1,2,3"))
        assertTrue(long.contains("共 40 题"))
    }

    @Suppress("UNCHECKED_CAST")
    @Test
    fun `multi blank fill distinguishes partial from fully answered`() {
        val activity = Robolectric.buildActivity(ExamActivity::class.java).get()
        val question = Question(
            id = 99L,
            type = QuestionType.FILL,
            answer = "a||b",
            responseJson = """{"expectedCount":2}""",
        )
        val answers = activity.javaClass.getDeclaredField("answers").apply { isAccessible = true }
            .get(activity) as HashMap<Long, String>
        val isFullyAnswered = activity.javaClass.getDeclaredMethod("isFullyAnswered", Question::class.java)
            .apply { isAccessible = true }
        fun checkFullyAnswered(): Boolean = isFullyAnswered.invoke(activity, question) as Boolean

        answers[99L] = "a||"
        assertFalse(checkFullyAnswered())
        assertTrue(answers.containsKey(99L))

        answers[99L] = "a||b"
        assertTrue(checkFullyAnswered())
    }
}
