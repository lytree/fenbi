package com.lytree.qbank

import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ReviewStatus
import com.lytree.qbank.data.model.RubricDimension
import com.lytree.qbank.engine.GradingDraft
import com.lytree.qbank.engine.GradingWorkspace
import com.lytree.qbank.engine.ScoreBreakdown
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GradingWorkspaceTest {
    private fun subjective(id: Long, answer: String = "我的答案", full: Double = 10.0) = AnswerResult(
        question = Question(id = id, type = QuestionType.SUBJECTIVE, answer = "参考答案", score = full),
        userAnswer = answer,
        earned = 0.0,
        full = full,
        correct = false,
        partial = false,
        pendingReview = answer.isNotBlank(),
        reviewStatus = ReviewStatus.PENDING_REVIEW.code
    )

    @Test
    fun zero_full_and_blank_are_distinct() {
        val r = subjective(1)
        val draft = GradingDraft.from(r)
        assertNotNull(draft.validationError())
        val zero = draft.copy(scoreText = "0")
        assertNull(zero.validationError())
        assertEquals(0.0, zero.score()!!, 0.0001)
        val full = draft.copy(scoreText = "10")
        assertNull(full.validationError())
        assertEquals(10.0, full.score()!!, 0.0001)
        assertNotNull(draft.copy(scoreText = "10.01").validationError())
        assertNotNull(draft.copy(scoreText = "abc").validationError())
    }

    @Test
    fun rubric_requires_all_dimensions_and_checks_each_max() {
        val rubric = listOf(
            RubricDimension("a", "要点一", 3.0),
            RubricDimension("b", "要点二", 7.0)
        )
        val q = Question(
            id = 2, type = QuestionType.SUBJECTIVE, answer = "参考", score = 10.0,
            gradingJson = """
                {"version":1,"mode":"rubric","rubric":[
                  {"id":"a","text":"要点一","maxScore":3},
                  {"id":"b","text":"要点二","maxScore":7}
                ]}
            """.trimIndent()
        )
        val result = subjective(2).copy(question = q)
        val draft = GradingDraft.from(result)
        assertTrue(draft.isRubric)
        assertNotNull(draft.validationError())
        val partial = draft.copy(dimensionTexts = mapOf("a" to "2"))
        assertNotNull(partial.validationError())
        val valid = draft.copy(dimensionTexts = mapOf("a" to "2", "b" to "5.5"))
        assertNull(valid.validationError())
        assertEquals(7.5, valid.total(), 0.0001)
        assertEquals(mapOf("a" to 2.0, "b" to 5.5), valid.rubricScores())
        assertNotNull(valid.copy(dimensionTexts = mapOf("a" to "4", "b" to "5")).validationError())
    }

    @Test
    fun breakdown_separates_objective_confirmed_and_pending() {
        val objective = AnswerResult(
            question = Question(id = 1, type = QuestionType.SINGLE, answer = "A", score = 4.0),
            userAnswer = "A", earned = 4.0, full = 4.0, correct = true, partial = false
        )
        val pending = subjective(2)
        val confirmed = subjective(3).copy(
            earned = 8.0, selfEarned = 8.0, pendingReview = false,
            reviewStatus = ReviewStatus.CONFIRMED.code, partial = true
        )
        val record = ExamRecord(
            id = 9, totalCount = 3, answeredCount = 3,
            results = listOf(objective, pending, confirmed)
        )
        val breakdown = ScoreBreakdown.from(record)
        assertEquals(4.0, breakdown.objectiveEarned, 0.0001)
        assertEquals(8.0, breakdown.subjectiveConfirmedEarned, 0.0001)
        assertEquals(1, breakdown.pendingReviewCount)
        assertEquals(10.0, breakdown.pendingSubjectiveFull, 0.0001)
        assertEquals(12.0, breakdown.provisionalTotal, 0.0001)
        assertEquals(24.0, breakdown.allFull, 0.0001)
        assertEquals(listOf(2L, 3L), GradingWorkspace.gradable(record).map { it.question.id })
        assertEquals(listOf(2L), GradingWorkspace.pendingOnly(record).map { it.question.id })

        val summary = com.lytree.qbank.engine.Judge.summarize(record.results)
        assertEquals(12.0, summary.provisionalScore, 0.0001)
        assertEquals(24.0, summary.fullScore, 0.0001)
        assertEquals(1, summary.pendingReview)
        assertNull(summary.finalScore)

        val finalResults = listOf(
            objective,
            pending.copy(earned = 7.0, selfEarned = 7.0, pendingReview = false, reviewStatus = ReviewStatus.CONFIRMED.code),
            confirmed
        )
        val finalSummary = com.lytree.qbank.engine.Judge.summarize(finalResults)
        assertEquals(19.0, finalSummary.score, 0.0001)
        assertEquals(19.0, finalSummary.finalScore!!, 0.0001)
        assertTrue(finalSummary.isFinal)
    }
}
