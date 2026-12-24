import com.lytree.qbank.data.importer.AnswerMatcher
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.ui.exam.answerImportOverwriteCounts
import org.junit.Assert.assertEquals
import org.junit.Test

class AnswerImportConfirmationTest {

    private fun hit(
        index: Int,
        originalAnswer: String = "",
        originalAnalysis: String = "",
        incomingAnswer: String = "",
        incomingAnalysis: String = "",
        id: Long = index.toLong(),
    ) = AnswerMatcher.Hit(
        index = index,
        question = Question(
            id = id,
            answer = originalAnswer,
            analysis = originalAnalysis,
        ),
        answer = incomingAnswer,
        analysis = incomingAnalysis,
    )

    @Test
    fun `counts only matched hits whose incoming and original fields are both nonblank`() {
        val hits = listOf(
            hit(0, originalAnswer = "A", originalAnalysis = "old", incomingAnswer = "B", incomingAnalysis = "new"),
            hit(1, originalAnswer = "A", originalAnalysis = "old"), // matched, incoming fields blank
            hit(2, originalAnswer = "", originalAnalysis = "", incomingAnswer = "B", incomingAnalysis = "new"),
            hit(3, originalAnswer = "", originalAnalysis = "", incomingAnswer = ""),
        )

        val counts = answerImportOverwriteCounts(hits, analysisOnly = false)

        assertEquals(1, counts.answers)
        assertEquals(1, counts.analyses)
    }

    @Test
    fun `existing fields on unmatched questions do not inflate counts`() {
        val hits = listOf(
            hit(0, originalAnswer = "A", originalAnalysis = "old", incomingAnswer = ""),
        )

        // The caller only passes matched.hits; nothing from unmatched questions can leak in.
        val counts = answerImportOverwriteCounts(hits, analysisOnly = false)

        assertEquals(0, counts.answers)
        assertEquals(0, counts.analyses)
    }

    @Test
    fun `unmatched plus matched subset reports actual subset not whole paper total`() {
        // Simulate a 10-question paper with only one matched hit; unmatched originals are not passed.
        val hits = listOf(
            hit(0, originalAnswer = "", originalAnalysis = "", incomingAnswer = "A", incomingAnalysis = "x", id = 1L),
        )

        val counts = answerImportOverwriteCounts(hits, analysisOnly = false)

        assertEquals(0, counts.answers)
        assertEquals(0, counts.analyses)
    }

    @Test
    fun `analysisOnly never reports answer overwrites and only counts overwritten analysis`() {
        val hits = listOf(
            hit(0, originalAnswer = "A", originalAnalysis = "old", incomingAnalysis = "new"),
            hit(1, originalAnswer = "A", originalAnalysis = "old"),
            hit(2, originalAnalysis = "", incomingAnalysis = "new"),
        )

        val counts = answerImportOverwriteCounts(hits, analysisOnly = true)

        assertEquals(0, counts.answers)
        assertEquals(1, counts.analyses)
    }

    @Test
    fun `incoming blank preserves original instead of counting overwrite`() {
        val hits = listOf(
            hit(0, originalAnswer = "A", originalAnalysis = "old", incomingAnswer = "   ", incomingAnalysis = ""),
        )

        val counts = answerImportOverwriteCounts(hits, analysisOnly = false)

        assertEquals(0, counts.answers)
        assertEquals(0, counts.analyses)
    }
}
