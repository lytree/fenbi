package com.lytree.qbank

import android.content.ContentValues
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.SessionItemSpec
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/** TR-5.1 ~ TR-5.4：按 recordId + questionId 的草稿隔离、无损、防旧值覆盖。 */
@RunWith(RobolectricTestRunner::class)
class SessionDraftTest {

    private val context = RuntimeEnvironment.getApplication()
    private val helper = QBankDb(context)
    private val db get() = helper.writableDatabase
    private var paperId = 0L
    private var q1 = 0L
    private var q2 = 0L

    @Before
    fun setUp() {
        context.deleteDatabase(QBankDb.DB_NAME)
        helper.writableDatabase
        paperId = db.insert("papers", null, ContentValues().apply {
            put("name", "草稿卷")
            put("created_at", 1L)
        })
        q1 = insertQuestion("第一题")
        q2 = insertQuestion("第二题")
        listOf(q1, q2).forEachIndexed { index, qid ->
            db.insert("paper_questions", null, ContentValues().apply {
                put("paper_id", paperId)
                put("question_id", qid)
                put("position", index)
            })
        }
    }

    @Test
    fun remote_record_opens_without_downloading_the_paper() {
        assertTrue(helper.applyRemoteRecord("remote", "missing", "原卷", "记录", "exam", "done",
            "", 1L, 2L, 1, 1.0, 1.0, ""))
        val snapshot = com.lytree.qbank.data.model.Question(stem = "历史题面", answer = "B")
        assertTrue(helper.applyRemoteRecordAnswer("remote", "remote-q", userAnswer = "B", snapshot = snapshot))
        val rid = requireNotNull(helper.localIdOf("record", "remote"))
        assertEquals("历史题面", helper.getRecord(rid)?.results?.single()?.question?.stem)
        assertEquals("B", helper.sessionQuestions(rid).single().answer)
    }

    @Test
    fun original_questions_survive_replacement_and_soft_deletion() {
        val rid = helper.ensureDraftRecord(paperId, "exam", 10L, clientSessionId = "history",
            items = listOf(SessionItemSpec(questionId = q2), SessionItemSpec(questionId = q1)))
        db.execSQL("UPDATE questions SET stem = '新版' WHERE id = ?", arrayOf<Any>(q1))
        helper.deletePaper(paperId)
        assertTrue(helper.listPapers(includeDisabled = true).none { it.id == paperId })
        assertEquals(listOf("第二题", "第一题"), helper.sessionQuestions(rid).map { it.stem })
        assertNotNull(helper.getRecord(rid))
        helper.deleteRecord(rid)
        assertNull(helper.getRecord(rid))
        assertTrue(helper.sessionQuestions(rid).isEmpty())
        db.rawQuery("SELECT COUNT(*) FROM session_questions WHERE record_id = ?", arrayOf(rid.toString())).use {
            assertTrue(it.moveToFirst())
            assertEquals(2, it.getInt(0))
        }
    }

    @Test
    fun refresh_only_the_selected_draft_and_keep_answers_and_order() {
        fun start(key: String) = helper.ensureDraftRecord(paperId, "exam", 10L, clientSessionId = key,
            items = listOf(SessionItemSpec(questionId = q2), SessionItemSpec(questionId = q1)))
        val rid = start("refresh")
        val other = start("other")
        helper.saveDraftAnswer(rid, q1, AnswerState.text(q1, "A", updatedAt = 100L).toEnvelopeJson().toString(),
            "A", marked = true, clientUpdatedAt = 100L)
        val before = helper.sessionQuestions(rid)
        assertTrue(helper.pendingQuestionUpdates(rid, before).isEmpty())
        db.execSQL("UPDATE questions SET stem = '新版' WHERE id = ?", arrayOf<Any>(q1))
        db.execSQL("UPDATE questions SET disabled = 1, stem = '停用' WHERE id = ?", arrayOf<Any>(q2))
        val updates = helper.pendingQuestionUpdates(rid, before)
        assertEquals(listOf(q1), updates.map { it.id })
        assertEquals(before, helper.sessionQuestions(rid))
        assertTrue(helper.applyQuestionUpdates(rid, updates))
        assertEquals(listOf("第二题", "新版"), helper.sessionQuestions(rid).map { it.stem })
        assertEquals(before, helper.sessionQuestions(other))
        assertEquals("A", helper.loadDraftAnswers(rid).single().userAnswer)
        assertTrue(helper.pendingQuestionUpdates(rid, helper.sessionQuestions(rid)).isEmpty())
    }

    @Test
    fun refresh_rejects_stale_versions_and_completed_sessions() {
        val rid = helper.ensureDraftRecord(paperId, "exam", 10L, clientSessionId = "locked",
            items = listOf(SessionItemSpec(questionId = q1)))
        val before = helper.sessionQuestions(rid)
        db.execSQL("UPDATE questions SET answer = 'B'")
        val updates = helper.pendingQuestionUpdates(rid, before)
        db.execSQL("UPDATE questions SET answer = 'C'")
        assertFalse(helper.applyQuestionUpdates(rid, updates))
        val latest = helper.pendingQuestionUpdates(rid, before)
        assertEquals("C", latest.single().answer)
        finalize(rid)
        assertTrue(helper.pendingQuestionUpdates(rid, before).isEmpty())
        assertFalse(helper.applyQuestionUpdates(rid, latest))
        assertEquals(before, helper.sessionQuestions(rid))
    }

    @After
    fun tearDown() {
        helper.close()
        context.deleteDatabase(QBankDb.DB_NAME)
    }

    private fun insertQuestion(stem: String): Long =
        db.insert("questions", null, ContentValues().apply {
            put("type", "single")
            put("stem", stem)
            put("answer", "A")
        })

    private fun newSession(scope: String, cid: String): Long =
        helper.ensureDraftRecord(
            paperId, "exam", 10L, "会话", scope, 2, clientSessionId = cid,
        )

    private fun finalize(recordId: Long) {
        helper.finalizeSession(
            recordId,
            ExamRecord(
                id = 0L, paperId = paperId, name = "会话", mode = "exam",
                startedAt = 10L, submittedAt = 20L, totalCount = 2,
            ),
            emptyList(),
        )
    }

    @Test
    fun long_text_special_chars_and_structured_answers_round_trip_losslessly() {
        val recordId = newSession("整卷", "cid-1")
        val longText = buildString {
            for (i in 0 until 5000) append(('a' + i % 26))
            append("\n路径 C:\\tmp\\答案 / us\\envelope \"引号\"")
        }
        val textState = AnswerState.text(q1, longText, updatedAt = 100L)
        assertTrue(
            helper.saveDraftAnswer(recordId, q1, textState.toEnvelopeJson().toString(), longText, clientUpdatedAt = 100L)
        )
        val blanks = AnswerState.blanks(q2, listOf("甲", "", "丙"), 101L)
        assertTrue(
            helper.saveDraftAnswer(recordId, q2, blanks.toEnvelopeJson().toString(), "甲|||丙", clientUpdatedAt = 101L)
        )

        val rows = helper.loadDraftAnswers(recordId).associateBy { it.questionId }
        assertEquals(longText, rows[q1]!!.userAnswer)
        assertEquals(longText, AnswerState.fromEnvelopeJson(rows[q1]!!.answerJson, q1)!!.summary)
        val restored = AnswerState.fromEnvelopeJson(rows[q2]!!.answerJson, q2)!!
        assertEquals(AnswerState.KIND_BLANKS, restored.kind)
        assertEquals(listOf("甲", "", "丙"), restored.payload)
        assertEquals("甲|||丙", rows[q2]!!.userAnswer)
    }

    @Test
    fun two_sessions_do_not_share_answers_marks_or_positions() {
        val a = newSession("整卷", "cid-a")
        val b = newSession("重练", "cid-b")
        helper.saveDraftAnswer(a, q1, AnswerState.text(q1, "A", updatedAt = 200L).toEnvelopeJson().toString(), "A", marked = true, clientUpdatedAt = 200L)
        helper.saveDraftAnswer(b, q1, AnswerState.text(q1, "B", updatedAt = 300L).toEnvelopeJson().toString(), "B", marked = false, clientUpdatedAt = 300L)
        helper.updateSessionPosition(a, 1)
        helper.updateSessionPosition(b, 2)

        val rowA = helper.loadDraftAnswers(a).single { it.questionId == q1 }
        val rowB = helper.loadDraftAnswers(b).single { it.questionId == q1 }
        assertEquals("A", rowA.userAnswer)
        assertTrue(rowA.marked)
        assertEquals("B", rowB.userAnswer)
        assertFalse(rowB.marked)
        assertEquals(1L, db.rawQuery("SELECT last_position FROM records WHERE id = ?", arrayOf(a.toString()))
            .use { it.moveToFirst(); it.getLong(0) })
        assertEquals(2L, db.rawQuery("SELECT last_position FROM records WHERE id = ?", arrayOf(b.toString()))
            .use { it.moveToFirst(); it.getLong(0) })

        // 交卷只清理 A 的草稿，B 不受影响
        finalize(a)
        assertTrue(helper.loadDraftAnswers(a).isEmpty())
        assertFalse(helper.loadDraftAnswers(b).isEmpty())
    }

    @Test
    fun stale_writes_are_rejected_and_deleted_records_ignore_late_flush() {
        val recordId = newSession("整卷", "cid-stale")
        helper.saveDraftAnswer(recordId, q1, AnswerState.text(q1, "新答案", updatedAt = 500L).toEnvelopeJson().toString(), "新答案", clientUpdatedAt = 500L)
        // 迟到的旧任务不能覆盖新输入
        assertFalse(
            helper.saveDraftAnswer(recordId, q1, AnswerState.text(q1, "旧答案", updatedAt = 100L).toEnvelopeJson().toString(), "旧答案", clientUpdatedAt = 100L)
        )
        assertEquals("新答案", helper.loadDraftAnswers(recordId).single().userAnswer)

        helper.deleteRecord(recordId)
        assertFalse(helper.saveDraftAnswer(recordId, q1, "{}", "", clientUpdatedAt = 900L))
        assertTrue(helper.loadDraftAnswers(recordId).isEmpty())
    }

    @Test
    fun corrupt_single_question_envelope_does_not_affect_other_questions() {
        val recordId = newSession("整卷", "cid-corrupt")
        helper.saveDraftAnswer(recordId, q1, "not-json", "坏答案", clientUpdatedAt = 100L)
        helper.saveDraftAnswer(recordId, q2, AnswerState.text(q2, "正常", updatedAt = 101L).toEnvelopeJson().toString(), "正常", clientUpdatedAt = 101L)

        val rows = helper.loadDraftAnswers(recordId).associateBy { it.questionId }
        assertNull(AnswerState.fromEnvelopeJson(rows[q1]!!.answerJson, q1))
        assertEquals("坏答案", rows[q1]!!.userAnswer)
        assertNotNull(AnswerState.fromEnvelopeJson(rows[q2]!!.answerJson, q2))
        assertEquals("正常", AnswerState.fromEnvelopeJson(rows[q2]!!.answerJson, q2)!!.summary)
    }
}
