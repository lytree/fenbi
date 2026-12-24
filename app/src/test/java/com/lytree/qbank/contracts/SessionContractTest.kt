package com.lytree.qbank.contracts

import com.lytree.qbank.data.contract.ContractValidationException
import com.lytree.qbank.data.contract.ExamContract
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** TR-1.1 / TR-1.2: enum parity, precise rejection and unknown-field preservation. */
class SessionContractTest {
    private val root = File(requireNotNull(System.getProperty("qbank.workspaceRoot")))
    private val enums = JSONObject(File(root, "tools/contracts/enums.json").readText(Charsets.UTF_8))

    private fun baseSession(): JSONObject = JSONObject(
        """
        {
          "schemaVersion": 1,
          "clientSessionId": "android-1",
          "sessionMode": "exam",
          "sourceType": "paper",
          "preset": "paper_exam",
          "status": "ongoing",
          "gradingStatus": "not_required",
          "settings": {
            "timingEnabled": true,
            "durationMin": 120,
            "order": "paper",
            "feedback": "after_submit",
            "unknownSetting": {"future": true}
          },
          "futureExtension": {"keep": [1, 2, 3]}
        }
        """.trimIndent(),
    )

    @Test
    fun android_enums_match_shared_catalog() {
        assertEnum("paperProfiles", ExamContract.PAPER_PROFILES)
        assertEnum("paperKinds", ExamContract.PAPER_KINDS)
        assertEnum("sessionModes", ExamContract.SESSION_MODES)
        assertEnum("sourceTypes", ExamContract.SOURCE_TYPES)
        assertEnum("presets", ExamContract.PRESETS)
        assertEnum("recordStatuses", ExamContract.RECORD_STATUSES)
        assertEnum("gradingStatuses", ExamContract.GRADING_STATUSES)
        assertEnum("reviewEventTypes", ExamContract.REVIEW_EVENT_TYPES)
        assertEnum("reviewOutcomes", ExamContract.REVIEW_OUTCOMES)
        assertEnum("orders", ExamContract.ORDERS)
        assertEnum("feedbackModes", ExamContract.FEEDBACK_MODES)
    }

    @Test
    fun unknown_fields_survive_parse_and_write_back() {
        val original = baseSession()
        val originalText = original.toString()
        val parsed = ExamContract.parseSession(original)
        assertEquals(originalText, parsed.toString())

        val written = JSONObject(parsed.toString())
        assertEquals("kept", written.getJSONObject("futureExtension").getJSONArray("keep").getInt(1), 2)
        assertEquals(true, written.getJSONObject("settings").getJSONObject("unknownSetting").getBoolean("future"))
    }

    @Test
    fun invalid_payloads_report_field_instead_of_partially_accepting() {
        expectField("schemaVersion") {
            ExamContract.parseSession(baseSession().put("schemaVersion", 2))
        }
        expectField("clientSessionId") {
            ExamContract.parseSession(baseSession().put("clientSessionId", ""))
        }
        expectField("sessionMode") {
            ExamContract.parseSession(baseSession().put("sessionMode", "submitted"))
        }
        expectField("startedAt") {
            ExamContract.parseSession(baseSession().put("startedAt", -1))
        }
        expectField("settings.durationMin") {
            val session = baseSession()
            session.getJSONObject("settings").put("durationMin", -5)
            ExamContract.parseSession(session)
        }
        expectField("settings.order") {
            val session = baseSession()
            session.getJSONObject("settings").put("order", "randomly")
            ExamContract.parseSession(session)
        }
    }

    @Test
    fun review_dedupe_keys_include_question_revision_and_action() {
        assertEquals(
            "result:r1:q1:1",
            ExamContract.reviewDedupeKey("result", "r1", "q1", answerRev = 1),
        )
        assertEquals(
            "result:r1:q2:1",
            ExamContract.reviewDedupeKey("result", "r1", "q2", answerRev = 1),
        )
        assertEquals(
            "withdraw:r1:q1",
            ExamContract.reviewDedupeKey("withdrawn", "r1", "q1"),
        )
        assertEquals(
            "manual:r1:q1:a9",
            ExamContract.reviewDedupeKey("manual_override", "r1", "q1", actionId = "a9"),
        )
        expectField("recordAnswerRev") {
            ExamContract.reviewDedupeKey("result", "r1", "q1", answerRev = 0)
        }
    }

    @Test
    fun paper_kind_defaults_to_other_without_guessing() {
        assertEquals("other", ExamContract.normalizePaperKind(null))
        assertEquals("other", ExamContract.normalizePaperKind(""))
        assertEquals("real", ExamContract.normalizePaperKind("REAL"))
        expectField("sourceKind") { ExamContract.normalizePaperKind("actual") }
    }

    private fun assertEnum(jsonName: String, actual: Set<String>) {
        val array = enums.getJSONArray(jsonName)
        val expected = (0 until array.length()).map { array.getString(it) }.toSet()
        assertEquals(jsonName, expected, actual)
        assertTrue(jsonName, actual.isNotEmpty())
    }

    private inline fun expectField(field: String, block: () -> Unit) {
        try {
            block()
            throw AssertionError("expected rejection for $field")
        } catch (e: ContractValidationException) {
            assertEquals(field, e.field)
        }
    }
}
