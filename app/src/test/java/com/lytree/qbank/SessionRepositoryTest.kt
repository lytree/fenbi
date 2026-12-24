package com.lytree.qbank

import android.database.sqlite.SQLiteConstraintException
import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.SessionItemSpec
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File

/** TR-3.2 / TR-3.4：会话题集顺序、去重、续做、交卷事务与删除墓碑。 */
@RunWith(RobolectricTestRunner::class)
class SessionRepositoryTest {

    private val context = RuntimeEnvironment.getApplication()
    private val dir = File(context.cacheDir, "qbank-session-test-${System.nanoTime()}")
    private val helper = QBankDb(context)
    private lateinit var db: SQLiteDatabase

    @Before
    fun setUp() {
        dir.mkdirs()
        db = helper.writableDatabase
        db.execSQL("INSERT INTO papers(id, name, profile, source_kind) VALUES(1, '行测卷', 'XINGCE', 'mock')")
        insertQuestion(21, "single", "A")
        insertQuestion(22, "single", "B")
        insertQuestion(23, "subjective", "参考答案")
    }

    @After
    fun tearDown() {
        helper.close()
        dir.deleteRecursively()
    }

    @Test
    fun create_session_dedupes_items_keeps_order_and_resumes() {
        val rid = helper.createSession(
            paperId = 1,
            clientSessionId = "client-1",
            sessionMode = "practice",
            sourceType = "paper",
            preset = "paper_practice",
            settingsJson = """{"timingEnabled":false,"durationMin":0,"order":"paper","feedback":"after_confirm"}""",
            items = listOf(
                SessionItemSpec(22),
                SessionItemSpec(21),
                SessionItemSpec(22),
            ),
        )

        assertEquals(listOf(0 to 22L, 1 to 21L), helper.listSessionItems(rid).map { it.position to it.questionId })
        val header = helper.sessionHeader(rid)
        assertNotNull(header)
        assertEquals("client-1", header!!.clientSessionId)
        assertEquals("practice", header.sessionMode)
        assertEquals("paper_practice", header.preset)
        assertEquals("XINGCE", header.profileSnapshot)
        assertEquals("mock", header.paperKindSnapshot)
        assertTrue("创建时就要有内容指纹", header.contentFingerprint.length == 64)
        assertEquals(rid, helper.findOngoingSession("client-1"))

        helper.saveSessionPosition(rid, 1, savedAt = 1234)
        val resumed = helper.sessionHeader(rid)!!
        assertEquals(1, resumed.lastPosition)
        assertEquals(1234L, resumed.lastSavedAt)
        assertTrue("保存位置要推进同步版本", resumed.syncRev > 0L)
    }

    @Test
    fun disabled_question_stays_readable_in_historical_session() {
        val rid = helper.createSession(
            paperId = 1, clientSessionId = "client-disabled", sessionMode = "exam", sourceType = "paper",
            items = listOf(SessionItemSpec(21), SessionItemSpec(22)),
        )
        db.execSQL("UPDATE questions SET disabled = 1 WHERE id = 22")

        assertEquals(
            listOf(21L, 22L),
            helper.listSessionItems(rid).map { it.questionId },
        )
    }

    @Test
    fun abandon_is_explicit_and_keeps_record_for_history() {
        val rid = helper.createSession(
            paperId = 1, clientSessionId = "client-abandon", sessionMode = "exam", sourceType = "scope",
            sourceKey = "s:21",
        )
        helper.abandonSession(rid)

        assertNull("放弃后不能再被续做入口捡到", helper.findOngoingSession("client-abandon"))
        assertEquals(listOf(rid), helper.listRecordIdsForClientSession("client-abandon"))
        assertEquals("abandoned", helper.recordById(rid)?.status)
    }

    @Test
    fun finalize_sets_grading_status_and_answer_positions() {
        val rid = helper.createSession(
            paperId = 1, clientSessionId = "client-finalize", sessionMode = "practice",
            sourceType = "paper", items = listOf(SessionItemSpec(21), SessionItemSpec(23)),
        )
        val q21 = helper.getQuestion(21)!!
        val q23 = helper.getQuestion(23)!!
        val results = listOf(
            answer(q21, "A", correct = true, earned = 2.0),
            AnswerResult(
                question = q23, userAnswer = "我的答案", earned = 0.0, full = 5.0,
                correct = false, partial = false, pendingReview = true,
            ),
        )

        helper.finalizeSession(
            recordId = rid,
            record = ExamRecord(
                paperId = 1, name = "练习", mode = "practice",
                startedAt = 1000, submittedAt = 2000, status = "done",
            ),
            results = results,
        )

        val header = helper.sessionHeader(rid)!!
        assertEquals("pending_review", header.gradingStatus)
        assertTrue(header.contentFingerprint.length == 64)
        val record = helper.getRecord(rid)!!
        assertEquals("done", record.status)
        assertEquals(
            listOf(0, 1),
            db.rawQuery(
                "SELECT position FROM record_answers WHERE record_id = ? ORDER BY position",
                arrayOf(rid.toString()),
            ).use { c -> buildList { while (c.moveToNext()) add(c.getInt(0)) } },
        )
    }

    @Test
    fun finalize_rolls_back_entirely_when_answer_write_fails() {
        val rid = helper.createSession(
            paperId = 1, clientSessionId = "client-rollback", sessionMode = "exam",
            sourceType = "paper", items = listOf(SessionItemSpec(21), SessionItemSpec(22)),
        )
        val q21 = helper.getQuestion(21)!!
        val duplicated = listOf(
            answer(q21, "A", correct = true, earned = 2.0),
            answer(q21, "B", correct = false, earned = 0.0),
        )

        assertThrows(SQLiteConstraintException::class.java) {
            helper.finalizeSession(
                recordId = rid,
                record = ExamRecord(
                    paperId = 1, name = "练习", startedAt = 1000, submittedAt = 2000, status = "done",
                ),
                results = duplicated,
            )
        }

        assertEquals("进行中不能被半交卷", "ongoing", helper.recordById(rid)?.status)
        assertEquals(
            "失败事务不能留下半份答案",
            0,
            db.rawQuery("SELECT COUNT(*) FROM record_answers WHERE record_id = ?", arrayOf(rid.toString()))
                .use { c -> c.moveToFirst(); c.getInt(0) },
        )
        assertEquals(0.0, helper.recordById(rid)!!.score, 0.0)
    }

    @Test
    fun delete_record_with_gid_writes_tombstone_and_change_log() {
        val rid = helper.createSession(
            paperId = 1, clientSessionId = "client-delete", sessionMode = "exam",
            sourceType = "paper", items = listOf(SessionItemSpec(21)),
        )
        helper.finalizeSession(
            recordId = rid,
            record = ExamRecord(paperId = 1, name = "练习", startedAt = 1000, submittedAt = 2000, status = "done"),
            results = listOf(answer(helper.getQuestion(21)!!, "A", correct = true, earned = 2.0)),
        )
        val gid = db.rawQuery("SELECT gid FROM records WHERE id = ?", arrayOf(rid.toString()))
            .use { c -> c.moveToFirst(); c.getString(0) }
        assertTrue("交卷必须分配记录 gid", gid.isNotBlank())

        helper.deleteRecord(rid)

        assertEquals(
            gid,
            db.rawQuery("SELECT record_gid FROM record_tombstones", null)
                .use { c -> c.moveToFirst(); c.getString(0) },
        )
        assertEquals(
            "delete",
            db.rawQuery(
                "SELECT op FROM change_log WHERE entity = 'record' AND gid = ? AND op = 'delete'",
                arrayOf(gid),
            ).use { c -> c.moveToFirst(); c.getString(0) },
        )
        assertNull(helper.recordById(rid))
    }

    @Test
    fun direct_insert_record_gets_non_empty_client_session_id() {
        val rid = helper.insertRecord(
            ExamRecord(paperId = 1, name = "导入", startedAt = 1000, submittedAt = 2000, status = "done"),
            listOf(answer(helper.getQuestion(21)!!, "A", correct = true, earned = 2.0)),
        )
        val header = helper.sessionHeader(rid)!!
        assertTrue(header.clientSessionId.startsWith("local:"))
        assertEquals(listOf(21L), helper.listSessionItems(rid).map { it.questionId })
    }

    @Test
    fun review_projection_dedupes_result_events_and_delete_withdraws() {
        val rid = helper.createSession(
            paperId = 1, clientSessionId = "client-review", sessionMode = "review",
            sourceType = "review_due", items = listOf(SessionItemSpec(21)),
        )
        val q21 = helper.getQuestion(21)!!
        helper.finalizeSession(
            recordId = rid,
            record = ExamRecord(
                paperId = 1, name = "复习", mode = "review", sourceType = "review_due",
                startedAt = 1000, submittedAt = 2000, status = "done",
            ),
            results = listOf(answer(q21, "B", correct = false, earned = 0.0)),
        )
        assertEquals("wrong", stateValue("last_outcome", 21))
        assertEquals(0, stateValue("box", 21)?.toInt())
        assertTrue((stateValue("due_at", 21)?.toLong() ?: 0L) > 0L)

        // 同一 record+question+answerRev 重复写入不重复计数。
        assertTrue(!helper.appendReviewEvent(rid, 21, "result", "wrong"))

        // 暂停保留历史、从到期队列移除；恢复后重新可见。
        assertTrue(helper.applyManualReview(rid, 21, "suspend", "act-1", occurredAt = 3000))
        assertEquals("1", stateValue("suspended", 21))
        assertEquals(0, helper.countDueReviews(now = Long.MAX_VALUE))
        assertEquals(listOf(21L), helper.reviewQuestionIds("suspended"))
        assertTrue(helper.reviewQuestionIds("weak").isEmpty())
        assertEquals(rid, helper.latestReviewSource(21))
        assertTrue(helper.applyManualReview(rid, 21, "resume", "act-2", occurredAt = 4000))
        assertEquals("0", stateValue("suspended", 21))
        assertEquals(listOf(21L), helper.reviewQuestionIds("weak"))

        helper.deleteRecord(rid)
        assertNull("删记录后若没有其他有效结果，投影应清空", stateValue("last_outcome", 21))
        assertEquals(
            1,
            db.rawQuery("SELECT COUNT(*) FROM record_tombstones", null)
                .use { if (it.moveToFirst()) it.getInt(0) else 0 },
        )
    }

    @Test
    fun subjective_review_updates_only_after_confirmation_and_zero_is_valid() {
        val rid = helper.createSession(
            paperId = 1, clientSessionId = "client-subjective", sessionMode = "exam",
            sourceType = "paper", items = listOf(SessionItemSpec(23)),
        )
        val q23 = helper.getQuestion(23)!!
        helper.finalizeSession(
            recordId = rid,
            record = ExamRecord(
                paperId = 1, name = "主观", mode = "exam", sourceType = "paper",
                startedAt = 1000, submittedAt = 2000, status = "done",
            ),
            results = listOf(
                AnswerResult(
                    question = q23, userAnswer = "我的答案", earned = 0.0, full = 2.0,
                    correct = false, partial = false, pendingReview = true,
                ),
            ),
        )
        assertNull("待评不进入复习投影", stateValue("last_outcome", 23))

        helper.confirmSubjectiveScore(rid, 23, 2.0)
        assertEquals("correct", stateValue("last_outcome", 23))
        val revAfterCorrect = db.rawQuery(
            "SELECT answer_rev FROM record_answers WHERE record_id = ? AND question_id = 23",
            arrayOf(rid.toString()),
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }
        assertTrue(revAfterCorrect > 1)

        // 0 分是合法确认值，不是“未评”，并产生新修订。
        helper.confirmSubjectiveScore(rid, 23, 0.0)
        assertEquals("wrong", stateValue("last_outcome", 23))
        val revAfterZero = db.rawQuery(
            "SELECT answer_rev FROM record_answers WHERE record_id = ? AND question_id = 23",
            arrayOf(rid.toString()),
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }
        assertTrue(revAfterZero > revAfterCorrect)
    }

    private fun stateValue(column: String, questionId: Long): String? = db.rawQuery(
        """SELECT s.$column FROM question_review_state s
           JOIN questions q ON q.gid = s.question_gid WHERE q.id = ?""",
        arrayOf(questionId.toString()),
    ).use { if (it.moveToFirst()) it.getString(0) else null }

    private fun insertQuestion(id: Long, type: String, answer: String) {
        db.execSQL(
            "INSERT INTO questions(id, type, stem, answer, score) VALUES(?, ?, ?, ?, ?)",
            arrayOf<Any>(id, type, "题干$id", answer, 2.0),
        )
    }

    private fun answer(
        q: Question,
        userAnswer: String,
        correct: Boolean,
        earned: Double,
    ) = AnswerResult(
        question = q,
        userAnswer = userAnswer,
        earned = earned,
        full = q.score,
        correct = correct,
        partial = false,
    )
}
