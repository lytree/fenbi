package com.lytree.qbank

import com.lytree.qbank.data.export.AttemptPackageExport
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ReviewStatus
import com.lytree.qbank.data.model.SessionHeader
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AttemptPackageExportTest {
    private val question = Question(
        id = 7,
        gid = "q-007",
        type = QuestionType.SUBJECTIVE,
        stem = "概括要点",
        answer = "参考答案",
        score = 20.0,
    )

    @Test
    fun builds_contract_fields_for_confirmed_subjective_answer() {
        val record = ExamRecord(
            id = 3,
            gid = "record-003",
            paperId = 2,
            paperName = "申论",
            status = "done",
            clientSessionId = "session-003",
            score = 12.5,
            fullScore = 20.0,
        )
        val header = header(clientSessionId = "session-003")
        val result = AnswerResult(
            question = question,
            userAnswer = "要点一",
            earned = 0.0,
            full = 20.0,
            correct = false,
            partial = true,
            pendingReview = false,
            reviewStatus = ReviewStatus.CONFIRMED.code,
            selfEarned = 12.5,
            gradingVersion = "server-v1",
            gradingSource = "human",
            comment = "要点完整",
            answerRev = 4,
            answerState = AnswerState.subjectiveForTest(7, "要点一"),
        )
        val json = AttemptPackageExport.buildJson(
            AttemptPackageExport.Bundle(
                record = record,
                header = header,
                paperGid = "paper-002",
                rows = listOf(
                    AttemptPackageExport.Row(
                        position = 0,
                        question = question,
                        result = result,
                        spentSec = 92,
                    )
                ),
                markedQuestionGids = listOf("q-007"),
            ),
            exportedAt = 1_765_000_000_000,
        )

        assertEquals(1, json.getInt("schemaVersion"))
        assertEquals("attempt-package", json.getString("packageType"))
        assertEquals("session-003", json.getString("submissionId"))
        assertEquals("record-003", json.getJSONObject("record").getString("recordGid"))
        assertEquals("paper-002", json.getJSONObject("record").getString("paperGid"))
        assertEquals("done", json.getJSONObject("record").getString("status"))
        assertEquals("q-007", json.getJSONObject("record").getJSONArray("marked").getString(0))

        val answer = json.getJSONArray("answers").getJSONObject(0)
        assertEquals("q-007", answer.getString("questionGid"))
        assertEquals(0, answer.getInt("position"))
        assertEquals("要点一", answer.getString("userAnswer"))
        assertEquals(92, answer.getInt("spentSec"))
        assertEquals(1, answer.getJSONObject("answerState").getInt("version"))
        assertEquals("subjective", answer.getJSONObject("answerState").getString("kind"))
        val clientResult = answer.getJSONObject("clientResult")
        assertEquals(12.5, clientResult.getDouble("earned"), 0.0001)
        assertEquals("confirmed", clientResult.getString("reviewStatus"))
        assertEquals("要点完整", clientResult.getString("comment"))
        assertEquals("human", answer.getString("gradingSource"))
        assertEquals(4, answer.getInt("answerRev"))

        val snapshot = json.getJSONArray("questionSnapshots").getJSONObject(0)
        assertEquals("q-007", snapshot.getString("questionGid"))
        assertEquals(64, snapshot.getString("fingerprint").length)
        assertEquals("current_database", snapshot.getString("basis"))
        assertEquals("概括要点", snapshot.getJSONObject("content").getString("stem"))
    }

    @Test
    fun ongoing_draft_exports_empty_answer_placeholder_without_result() {
        val record = ExamRecord(id = 9, status = "ongoing", clientSessionId = "session-9")
        val q = question.copy(type = QuestionType.SINGLE, gid = "q-9")
        val json = AttemptPackageExport.buildJson(
            AttemptPackageExport.Bundle(
                record = record,
                header = header(clientSessionId = "session-9", status = "ongoing"),
                paperGid = "paper-9",
                rows = listOf(
                    AttemptPackageExport.Row(
                        position = 0,
                        question = q,
                        draft = AttemptPackageExport.DraftRow(
                            question = q,
                            userAnswer = "",
                            answerState = AnswerState.text(9, ""),
                        ),
                    )
                ),
            )
        )
        val answer = json.getJSONArray("answers").getJSONObject(0)
        assertEquals("ongoing", json.getJSONObject("record").getString("status"))
        assertEquals("", answer.getString("userAnswer"))
        assertFalse(answer.has("clientResult"))
        assertNotNull(answer.getJSONObject("answerState"))
    }

    @Test
    fun repeated_export_keeps_submission_id_and_rejects_duplicate_question_or_position() {
        val record = ExamRecord(id = 3, gid = "record-003", clientSessionId = "session-003")
        val header = header(clientSessionId = "session-003")
        assertEquals(
            AttemptPackageExport.stableSubmissionId(record, header),
            AttemptPackageExport.stableSubmissionId(record, header),
        )
        val row = AttemptPackageExport.Row(position = 0, question = question)
        val bundle = AttemptPackageExport.Bundle(
            record = record, header = header, paperGid = "paper-2",
            rows = listOf(row, row),
        )
        assertThrows(IllegalArgumentException::class.java) {
            AttemptPackageExport.buildJson(bundle)
        }
    }

    @Test
    fun missing_gid_and_empty_rows_fail_instead_of_emitting_invalid_package() {
        val record = ExamRecord(id = 3, gid = "record-003")
        val header = header()
        assertThrows(IllegalArgumentException::class.java) {
            AttemptPackageExport.buildJson(
                AttemptPackageExport.Bundle(record, header, "p1", emptyList()),
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            AttemptPackageExport.buildJson(
                AttemptPackageExport.Bundle(
                    record, header, "p1",
                    listOf(AttemptPackageExport.Row(0, question.copy(gid = ""))),
                ),
            )
        }
    }

    @Test
    fun answer_state_json_is_an_object_not_a_string() {
        val state = AnswerState.blanks(7, listOf("甲", ""))
        val json = state.toEnvelopeJson()
        assertTrue(json.get("payload") is org.json.JSONArray)
        assertEquals("甲||", json.getString("summary"))
    }

    private fun header(clientSessionId: String = "session-003", status: String = "done") = SessionHeader(
        recordId = 3,
        clientSessionId = clientSessionId,
        sessionMode = "exam",
        sourceType = "paper",
        sourceKey = "",
        preset = "paper_exam",
        settingsJson = "{}",
        gradingStatus = status,
        selectionJson = "{}",
        paperKindSnapshot = "real",
        profileSnapshot = "GENERAL",
        contentFingerprint = "a".repeat(64),
        lastPosition = 0,
        lastSavedAt = 0,
        syncRev = 0,
    )
}

private fun AnswerState.Companion.subjectiveForTest(questionId: Long, value: String): AnswerState =
    text(questionId, value, KIND_SUBJECTIVE)
