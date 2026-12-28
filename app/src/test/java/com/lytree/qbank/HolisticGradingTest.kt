package com.lytree.qbank

import com.lytree.qbank.data.ai.*
import com.lytree.qbank.data.model.*
import com.lytree.qbank.engine.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class HolisticGradingTest {
    private val question = Question(id = 42, type = QuestionType.SUBJECTIVE, stem = "说明改进方向", score = 20.0)
    private val answer = "  提升公共服务。 "
    private fun report(mode: AiReportMode) = JSONObject().apply {
        put("schemaVersion", 3)
        put("kind", "holistic")
        put("reportMode", mode.code)
        put("suggestedScore", 16)
        put("reason", "判断依据为题意与作答，非官方标准")
        put("model", "synthetic-model")
        if (mode != AiReportMode.SIMPLE) {
            put("overallEvaluation", "方向明确")
            put("scoringBasis", org.json.JSONArray(listOf("明确方向")))
            put("deductionReasons", org.json.JSONArray(listOf("没有具体措施")))
            put("improvementSuggestions", org.json.JSONArray(listOf("补充措施")))
        }
        if (mode == AiReportMode.DEEP) {
            put("evidenceReferences", org.json.JSONArray(listOf("提升公共服务")))
            put("sampleAnswer", "AI 生成示范：提高服务效率。")
        }
    }
    private fun request(mode: AiReportMode = AiReportMode.STANDARD) =
        AiGradingRequest.fromQuestion(question, answer, reportMode = mode)

    @Test fun optionalReferenceAndRubricDoNotBlockReviewOrModelInput() {
        for (reference in listOf("", "参考")) for (rubric in listOf(emptyList(), listOf(RubricDimension("p", "要点", 20.0)))) {
            val q = question.copy(answer = reference)
            val req = request().copy(referenceAnswer = reference, rubric = rubric)
            req.validate()
            val result = Judge.judge(q, answer, Policy(subjectivePartial = true))
            assertTrue(result.pendingReview)
            assertFalse(result.pending)
            assertEquals(0.0, result.earned, 0.0)
            assertEquals(16.0, AiSuggestion.fromModelJson(report(AiReportMode.STANDARD).toString(), req).suggestedScore, 0.0)
        }
        val blank = Judge.judge(question, " ")
        assertFalse(blank.pending)
        assertFalse(blank.pendingReview)
    }

    @Test fun eachModeRoundTripsTheSameSuggestedScoreAndExactFingerprint() {
        for (mode in AiReportMode.entries) {
            val parsed = AiSuggestion.fromModelJson(report(mode).toString(), request(mode), 1L, 2L)
            assertEquals(16.0, parsed.suggestedScore, 0.0)
            assertEquals(mode, parsed.holistic?.mode)
            assertEquals(AiSuggestion.answerFingerprint(answer), parsed.answerFingerprint)
            assertNotEquals(AiSuggestion.answerFingerprint(answer.trim()), parsed.answerFingerprint)
            val stored = parsed.toJson()
            assertFalse(stored.has("dimensionScores"))
            assertTrue(stored.getBoolean("advisoryOnly"))
            assertEquals(parsed.holistic, AiSuggestion.fromStoredJson(stored.toString()).holistic)
        }
    }

    @Test fun invalidScoreModeOrInventedDeepEvidenceRejected() {
        for (invalid in listOf(
            report(AiReportMode.DEEP).put("suggestedScore", 21),
            report(AiReportMode.DEEP).put("reportMode", "simple"),
            report(AiReportMode.DEEP).put("evidenceReferences", org.json.JSONArray(listOf("虚构原文"))),
            report(AiReportMode.DEEP).put("finalScore", 18)
        )) {
            try { AiSuggestion.fromModelJson(invalid.toString(), request(AiReportMode.DEEP)); fail("非法报告未被拒绝") }
            catch (_: AiInvalidResponse) {}
        }
    }

    @Test fun modePriorityDoesNotWriteBackTemporaryOverride() {
        assertEquals(AiReportMode.DEEP, AiReportMode.resolve(AiReportMode.DEEP, AiReportMode.SIMPLE, AiReportMode.STANDARD, null))
        assertEquals(AiReportMode.SIMPLE, AiReportMode.resolve(null, AiReportMode.SIMPLE, AiReportMode.DEEP, AiReportMode.STANDARD))
        assertEquals(AiReportMode.DEEP, AiReportMode.resolve(null, null, AiReportMode.DEEP, AiReportMode.STANDARD))
        assertEquals(AiReportMode.STANDARD, AiReportMode.resolve(null, null, null, null))
    }
}
