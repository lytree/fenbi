package com.lytree.qbank

import com.lytree.qbank.data.ai.AiServerError
import com.lytree.qbank.data.ai.AiSuggestion
import com.lytree.qbank.data.ai.AiUncertainty
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.engine.AiBatchPlanner
import com.lytree.qbank.engine.AiBatchRunner
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AiBatchGraderTest {
    private fun result(
        id: Long,
        answer: String = "完整作答",
        reference: String = "评分要点",
        pending: Boolean = true,
        ai: String? = null
    ) = AnswerResult(
        question = Question(
            id = id, type = QuestionType.SUBJECTIVE, stem = "题干$id",
            answer = reference, score = 10.0,
            gradingJson = if(reference.isBlank()) "" else """{"mode":"rubric","rubric":[{"id":"p1","text":"要点","maxScore":10}]}"""
        ),
        userAnswer = answer, earned = 0.0, full = 10.0,
        correct = false, partial = false,
        pendingReview = pending, aiSuggestionJson = ai
    )

    private fun suggestion() = AiSuggestion(
        suggestedScore = 6.0, dimensionScores = emptyMap(),
        covered = listOf("要点"), missing = emptyList(), reason = "基本符合",
        uncertainty = AiUncertainty.MEDIUM, model = "mock", fullScore = 10.0,
        requestedAt = 1, respondedAt = 2
    )

    @Test
    fun planner_excludes_empty_handwriting_missing_reference_confirmed_and_existing_ai() {
        val plan = AiBatchPlanner.plan(
            listOf(
                result(1),
                result(2, answer = ""),
                result(3, reference = ""),
                result(4, pending = false),
                result(5, ai = """{"advisoryOnly":true}""")
            ),
            includeSharedMaterial = false
        )
        assertEquals(listOf(1L, 5L), plan.items.map { it.result.question.id })
        assertEquals(setOf(2L, 3L), plan.skipped.map { it.first }.toSet())
    }

    @Test
    fun runner_is_serial_and_stops_after_failure_without_next_request() = runBlocking {
        var active = 0
        var maxActive = 0
        val requested = mutableListOf<Long>()
        val saved = mutableListOf<Long>()
        val plan = AiBatchPlanner.plan(listOf(result(1), result(2), result(3)), false)
        val runner = AiBatchRunner(
            coroutineContext = coroutineContext,
            request = { request ->
                active++
                maxActive = maxOf(maxActive, active)
                kotlinx.coroutines.delay(10)
                active--
                val id = request.stem.removePrefix("题干").toLong()
                requested += id
                if (id == 2L) throw AiServerError(503, "服务不可用")
                suggestion()
            },
            saveSuggestion = { item, _ -> saved += item.result.question.id }
        )
        val report = runner.run(plan)
        assertEquals(1, maxActive)
        assertEquals(listOf(1L, 2L), requested)
        assertEquals(listOf(1L), saved)
        assertEquals(1, report.succeeded)
        assertEquals(2L, report.failedQuestionId)
        assertTrue(report.error is AiServerError)
    }

    @Test
    fun cancellation_prevents_next_request_and_keeps_completed_suggestion() = runBlocking {
        val firstProgress = CompletableDeferred<Unit>()
        val allowContinue = CompletableDeferred<Unit>()
        val requested = mutableListOf<Long>()
        val saved = mutableListOf<Long>()
        val plan = AiBatchPlanner.plan(listOf(result(1), result(2)), false)
        val runner = AiBatchRunner(
            coroutineContext = coroutineContext,
            request = { request ->
                requested += request.stem.removePrefix("题干").toLong()
                suggestion()
            },
            saveSuggestion = { item, _ -> saved += item.result.question.id }
        )
        val job = launch {
            runner.run(plan) { done, _, _ ->
                if (done == 1) {
                    firstProgress.complete(Unit)
                    allowContinue.await()
                }
            }
        }
        firstProgress.await()
        assertEquals(listOf(1L), saved)
        job.cancel()
        allowContinue.complete(Unit)
        job.join()
        assertEquals(listOf(1L), requested)
        assertEquals(listOf(1L), saved)
    }
}
