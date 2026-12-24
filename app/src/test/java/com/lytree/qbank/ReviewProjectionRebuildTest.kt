package com.lytree.qbank

import android.content.ContentValues
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.engine.ReviewScheduler
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/**
 * TR-11.1：备份恢复后从 review_events 重建投影，结果与逐步写入一致，重复重建幂等。
 *
 * 投影里出现错误值时，重建必须把它纠正回事件重放的结果，而不是保留备份里的旧投影。
 */
@RunWith(RobolectricTestRunner::class)
class ReviewProjectionRebuildTest {

    private val context = RuntimeEnvironment.getApplication()
    private val helper = QBankDb(context)
    private val db get() = helper.writableDatabase

    @Before
    fun setUp() {
        db.execSQL("DELETE FROM review_events")
        db.execSQL("DELETE FROM question_review_state")
        event("wrong:r1:qg-1", "result", "r1", "qg-1", "wrong", 1, 1000)
        event("result:r2:qg-1:1", "result", "r2", "qg-1", "correct", 2, 2000,
            source = ReviewScheduler.SOURCE_REVIEW_DUE)
        event("withdraw:r1:qg-1", "withdrawn", "r1", "qg-1", "withdrawn", 3, 3000)
    }

    @After
    fun tearDown() {
        helper.close()
    }

    @Test
    fun `重建后按剩余最新事件投影并去掉已撤回记录`() {
        // 模拟备份里与事件不一致的旧投影
        db.insertWithOnConflict("question_review_state", null, ContentValues().apply {
            put("question_gid", "qg-1")
            put("box", 9)
            put("due_at", 1L)
            put("last_outcome", "partial")
            put("mastered", 1)
        }, android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE)

        helper.rebuildReviewProjection()

        db.rawQuery(
            "SELECT box, due_at, last_outcome, mastered, suspended FROM question_review_state WHERE question_gid = ?",
            arrayOf("qg-1"),
        ).use { c ->
            assertTrue("重建后必须有投影", c.moveToFirst())
            assertEquals(1, c.getInt(0))
            assertEquals(ReviewScheduler.dueAt(2000, 2), c.getLong(1))
            assertEquals("correct", c.getString(2))
            assertEquals(0, c.getInt(3))
            assertEquals(0, c.getInt(4))
        }
    }

    @Test
    fun `重复重建结果幂等`() {
        helper.rebuildReviewProjection()
        val first = dump()
        helper.rebuildReviewProjection()
        val second = dump()
        assertEquals(first, second)
        assertFalse(first.isEmpty())
    }

    private fun dump(): List<String> {
        val out = ArrayList<String>()
        db.rawQuery(
            """SELECT question_gid, box, due_at, last_outcome, last_reviewed_at, result_rev,
                      mastered, suspended, updated_at
               FROM question_review_state ORDER BY question_gid""",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out.add((0 until c.columnCount).joinToString("|") { c.getString(it).orEmpty() })
            }
        }
        return out
    }

    private fun event(
        dedupe: String,
        type: String,
        recordGid: String,
        questionGid: String,
        outcome: String,
        seq: Long,
        at: Long,
        source: String = "paper",
    ) {
        db.insertWithOnConflict("review_events", null, ContentValues().apply {
            put("dedupe_key", dedupe)
            put("event_type", type)
            put("record_gid", recordGid)
            put("question_gid", questionGid)
            put("record_answer_rev", 1)
            put("outcome", outcome)
            put("occurred_at", at)
            put("account_seq", seq)
            put("payload_json", """{"source":"$source","action":"result","answerRev":1,"occurredAt":$at}""")
            put("pushed", 0)
            put("created_at", at)
        }, android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE)
    }
}
