package com.lytree.qbank

import android.content.ContentValues
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.SessionItemSpec
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/**
 * 修复回归：同卷不同模板、两次动态题集不能再共用一条 ongoing 记录；
 * 交卷必须写 grading_status 与 content_fingerprint（AC-S2/S3/S9）。
 */
@RunWith(RobolectricTestRunner::class)
class SessionIdentityTest {

    private val context = RuntimeEnvironment.getApplication()
    private val helper = QBankDb(context)
    private val db get() = helper.writableDatabase

    @Before
    fun setUp() {
        context.deleteDatabase(QBankDb.DB_NAME)
        helper.writableDatabase
    }

    @After
    fun tearDown() {
        helper.close()
        context.deleteDatabase(QBankDb.DB_NAME)
    }

    @Test
    fun `同卷不同模板与两次动态题集各自成会话`() {
        val paperId = db.insert("papers", null, ContentValues().apply {
            put("name", "身份卷"); put("created_at", 1L)
        })
        val exam = helper.ensureDraftRecord(
            paperId, "exam", 1, "整卷考试", "", 1,
            clientSessionId = "s-exam", sessionMode = "exam", preset = "paper_exam",
        )
        val practice = helper.ensureDraftRecord(
            paperId, "exam", 2, "即时练习", "", 1,
            clientSessionId = "s-practice", sessionMode = "practice", preset = "paper_practice",
        )
        assertNotEquals("同卷考试与练习不能复用同一 ongoing", exam, practice)
        assertEquals(
            "显式续做同一 sessionId 必须回到原记录",
            exam,
            helper.ensureDraftRecord(
                paperId, "exam", 3, "整卷考试", "", 1,
                clientSessionId = "s-exam", sessionMode = "exam", preset = "paper_exam",
            ),
        )

        // 动态题集 paperId=0、scope 为空：两次错题重练也必须分开。
        val w1 = helper.ensureDraftRecord(
            0, "exam", 4, "错题重练 A", "", 2,
            clientSessionId = "s-wrong-1", sessionMode = "practice", preset = "wrong_redo",
        )
        val w2 = helper.ensureDraftRecord(
            0, "exam", 5, "错题重练 B", "", 2,
            clientSessionId = "s-wrong-2", sessionMode = "practice", preset = "wrong_redo",
        )
        assertNotEquals(w1, w2)
        assertEquals("s-exam", helper.sessionHeader(exam)?.clientSessionId)
        assertEquals("paper_practice", helper.sessionHeader(practice)?.preset)
        assertEquals("wrong_redo", helper.sessionHeader(w1)?.preset)
    }

    @Test
    fun `交卷写待评状态与内容指纹且改题可检测`() {
        val paperId = db.insert("papers", null, ContentValues().apply {
            put("name", "指纹卷"); put("created_at", 1L)
        })
        val qid = db.insert("questions", null, ContentValues().apply {
            put("type", "subjective"); put("stem", "论述"); put("answer", "参考"); put("score", 5.0)
        })
        val rid = helper.ensureDraftRecord(
            paperId, "exam", 1, "主观卷", "", 1,
            clientSessionId = "s-subjective", sessionMode = "exam", preset = "paper_exam",
            items = listOf(SessionItemSpec(questionId = qid, sourcePaperId = paperId)),
        )
        val question = Question(
            id = qid, type = QuestionType.SUBJECTIVE, stem = "论述", answer = "参考", score = 5.0,
        )
        helper.finishSubmission(
            paperId, rid,
            ExamRecord(
                id = rid, paperId = paperId, name = "主观卷", mode = "exam",
                startedAt = 1, submittedAt = 2, totalCount = 1, status = "done",
                sessionMode = "exam", sourceType = "paper", preset = "paper_exam",
            ),
            listOf(
                AnswerResult(
                    question = question, userAnswer = "我的论述", earned = 0.0, full = 5.0,
                    correct = false, partial = false, pendingReview = true,
                )
            ),
        )
        db.rawQuery(
            "SELECT grading_status, IFNULL(content_fingerprint,'') FROM records WHERE id = ?",
            arrayOf(rid.toString()),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals("pending_review", c.getString(0))
            assertTrue("交卷必须写内容指纹", c.getString(1).isNotBlank())
        }
        assertFalse(helper.contentChangedSinceSession(rid))

        db.update("questions", ContentValues().apply { put("answer", "改过") }, "id = ?", arrayOf(qid.toString()))
        assertTrue("原卷改答案后旧报告应提示内容已变", helper.contentChangedSinceSession(rid))
    }
}
