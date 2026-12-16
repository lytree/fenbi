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
