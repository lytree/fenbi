package com.lytree.qbank

import android.content.ContentValues
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.SessionItemSpec
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/** TR-4.5：原卷改答案/分值后，旧会话仍可识别“内容已变”，但历史结果不重判。 */
@RunWith(RobolectricTestRunner::class)
class SessionFingerprintTest {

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
    fun changing_question_after_session_is_detected_without_touching_record() {
        val paperId = db.insert("papers", null, ContentValues().apply {
            put("name", "指纹卷")
            put("created_at", 1L)
        })
        val questionId = db.insert("questions", null, ContentValues().apply {
            put("type", "single")
            put("stem", "原题")
            put("answer", "A")
            put("score", 2.0)
        })
        db.insert("paper_questions", null, ContentValues().apply {
            put("paper_id", paperId)
            put("question_id", questionId)
            put("position", 0)
        })
        val recordId = helper.ensureDraftRecord(
            paperId, "exam", 1L, "测试", "", 1,
            clientSessionId = "local:test-session",
            items = listOf(SessionItemSpec(questionId = questionId, sourcePaperId = paperId)),
        )
        helper.finalizeSession(
            recordId,
            com.lytree.qbank.data.model.ExamRecord(
                id = 0L, paperId = paperId, name = "测试", mode = "exam",
                startedAt = 1L, submittedAt = 2L, totalCount = 1,
            ),
            emptyList(),
        )
        assertFalse(helper.contentChangedSinceSession(recordId))

        db.update("questions", ContentValues().apply {
            put("answer", "B")
            put("score", 5.0)
        }, "id = ?", arrayOf(questionId.toString()))

        assertTrue(helper.contentChangedSinceSession(recordId))
    }
}
