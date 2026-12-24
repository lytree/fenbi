package com.lytree.qbank.contracts

import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.engine.Judge
import com.lytree.qbank.engine.Policy
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Executes the shared fixtures against the real Android judge. */
class AnswerVectorContractTest {
    private val root = File(requireNotNull(System.getProperty("qbank.workspaceRoot")) {
        "qbank.workspaceRoot must be set by app/build.gradle.kts"
    })

    @Test
    fun all_answer_vectors_match_android_judge() {
        val catalog = JSONObject(File(root, "tools/contracts/answer-vectors.json").readText(Charsets.UTF_8))
        val cases = catalog.getJSONArray("cases")
        assertTrue(cases.length() >= 10)
        val covered = mutableSetOf<QuestionType>()
        for (i in 0 until cases.length()) {
            val case = cases.getJSONObject(i)
            val id = case.getString("id")
            val qJson = case.getJSONObject("question")
            val type = QuestionType.parse(qJson.getString("type"))
                ?: error("$id: unknown question type")
            covered += type
            val q = Question(
                id = i + 1L,
                type = type,
                stem = id,
                answer = qJson.getString("answer"),
                score = qJson.optDouble("score", 0.0),
                responseJson = qJson.optString("responseJson", ""),
            )
            val response = case.getJSONObject("response")
            val state = when (response.optString("kind")) {
                "blanks" -> AnswerState.blanks(q.id, response.getJSONArray("payload").toStringList())
                "match" -> AnswerState.match(q.id, response.getJSONObject("payload").toStringMap())
                "order" -> AnswerState.order(q.id, response.getJSONArray("payload").toStringList())
                else -> AnswerState.text(q.id, response.optString("payload", response.optString("text", "")))
            }
            val p = case.getJSONObject("policy")
            val policy = Policy(
                multiPartial = p.optBoolean("multiPartial", false),
                uncertainPartial = p.optBoolean("uncertainPartial", true),
                fillPartial = p.optBoolean("fillPartial", true),
                judgeLenient = p.optBoolean("judgeLenient", true),
                matchPartial = p.optBoolean("matchPartial", false),
                orderPartial = p.optBoolean("orderPartial", false),
            )
            val legacySummary = response.optString("summary", response.optString("text", ""))
            val result = Judge.judge(q, legacySummary, policy, state)
            val expected = case.getJSONObject("expected")
            assertEquals("$id correct", expected.getBoolean("correct"), result.correct)
            assertEquals("$id partial", expected.getBoolean("partial"), result.partial)
            assertEquals("$id pending", expected.getBoolean("pending"), result.pending)
            assertEquals("$id pendingReview", expected.getBoolean("pendingReview"), result.pendingReview)
            assertEquals("$id earned", expected.getDouble("earned"), result.earned, 1e-6)
            val expectedStatus = expected.getString("status")
            val actualStatus = when (result.status) {
                "right" -> "correct"
                else -> result.status
            }
            assertEquals("$id status", expectedStatus, actualStatus)
        }
        assertEquals(QuestionType.entries.toSet(), covered)
    }

    private fun org.json.JSONArray.toStringList(): List<String> =
        (0 until length()).map { getString(it) }

    private fun JSONObject.toStringMap(): Map<String, String> {
        val out = linkedMapOf<String, String>()
        keys().forEach { key -> out[key] = getString(key) }
        return out
    }
}
