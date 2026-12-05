package com.lytree.qbank

import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.engine.ReportQuestionFilter
import org.junit.Assert.assertEquals
import org.junit.Test

class ReportQuestionFilterTest {
    private fun result(id: Long, answer: String, correct: Boolean = false, pendingReview: Boolean = false) =
        AnswerResult(
            question = Question(id = id, type = QuestionType.SINGLE, stem = "q$id", answer = "A"),
            userAnswer = answer, earned = 0.0, full = 2.0,
            correct = correct, partial = false, pendingReview = pendingReview
        )

    @Test
    fun filters_return_original_indices_and_exclude_pending_from_wrong() {
        val record = ExamRecord(
            id = 9,
            results = listOf(
                result(1, "A", correct = true),
                result(2, "B"),
                result(3, "长篇作答", pendingReview = true),
                result(4, ""),
                result(5, "C")
            ),
            marked = setOf(2L, 5L)
        )
        val favorites = setOf(5L)

        assertEquals(listOf(0, 1, 2, 3, 4), ReportQuestionFilter.indices(record, ReportQuestionFilter.ALL, favorites))
        assertEquals(listOf(1, 4), ReportQuestionFilter.indices(record, ReportQuestionFilter.WRONG, favorites))
        assertEquals(listOf(2), ReportQuestionFilter.indices(record, ReportQuestionFilter.PENDING, favorites))
        assertEquals(listOf(4), ReportQuestionFilter.indices(record, ReportQuestionFilter.FAVORITE, favorites))
        assertEquals(listOf(1, 4), ReportQuestionFilter.indices(record, ReportQuestionFilter.MARKED, favorites))
    }
}
