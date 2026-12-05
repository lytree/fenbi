package com.lytree.qbank

import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.LessonPlayerActivity
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LessonAnswerGateTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val db = QBankDb(ctx)
    private val suffix = System.nanoTime() % 100_000
    private val paperId = 9_993_000_000L + suffix
    private val qid = 9_994_000_000L + suffix
    private val otherQid = qid + 1
    private var recordId = 0L

    @After
    fun tearDown() {
        if (recordId > 0) db.deleteRecord(recordId)
        db.writableDatabase.execSQL("DELETE FROM paper_questions WHERE paper_id=?", arrayOf(paperId.toString()))
        db.writableDatabase.execSQL("DELETE FROM papers WHERE id=?", arrayOf(paperId.toString()))
        db.writableDatabase.execSQL("DELETE FROM questions WHERE id IN (?,?)", arrayOf(qid.toString(), otherQid.toString()))
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun ongoing_exam_cannot_open_even_with_extra_and_question_membership_is_checked() {
        val now = System.currentTimeMillis()
        val w = db.writableDatabase
        w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?, '权限测试', ?,0,'exam','SINGLES')", arrayOf(paperId, now))
        w.execSQL("INSERT INTO questions(id,type,stem,answer,score) VALUES(?,'single','题干','A',2),(?,'single','另一题','B',2)", arrayOf(qid, otherQid))
        w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,0),(?,?,1)", arrayOf(paperId, qid, paperId, otherQid))
        recordId = db.ensureDraftRecord(paperId, "exam", now)
        w.execSQL(
            "INSERT INTO record_answers(record_id,question_id,user_answer,earned,correct) VALUES(?,?, 'A',0,0),(?,?, 'B',0,0)",
            arrayOf(recordId, qid, recordId, otherQid)
        )

        // 即使题目属于同一 ongoing 记录，缺少精确到题目的揭示授权也必须拒绝。
        listOf(Triple(qid, false, 0L), Triple(otherQid, true, qid)).forEach { (questionId, explicitGrant, revealedQid) ->
            val activity = InstrumentationRegistry.getInstrumentation().startActivitySync(
                Intent(ctx, LessonPlayerActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .putExtra(LessonPlayerActivity.EXTRA_QUESTION_ID, questionId)
                    .putExtra(LessonPlayerActivity.EXTRA_RECORD_ID, recordId)
                    .putExtra(LessonPlayerActivity.EXTRA_ALLOW_ANSWERS, true)
                    .putExtra(LessonPlayerActivity.EXTRA_ONGOING_RECORD_ANSWERS_ALLOWED, explicitGrant)
                    .putExtra(LessonPlayerActivity.EXTRA_ONGOING_RECORD_REVEALED_QID, revealedQid)
            )
            Thread.sleep(700)
            assertTrue("未交卷记录只允许已揭示的当前题 qid=$questionId", activity.isFinishing || activity.isDestroyed)
        }

        val allowed = InstrumentationRegistry.getInstrumentation().startActivitySync(
            Intent(ctx, LessonPlayerActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(LessonPlayerActivity.EXTRA_QUESTION_ID, qid)
                .putExtra(LessonPlayerActivity.EXTRA_RECORD_ID, recordId)
                .putExtra(LessonPlayerActivity.EXTRA_ALLOW_ANSWERS, true)
                .putExtra(LessonPlayerActivity.EXTRA_ONGOING_RECORD_ANSWERS_ALLOWED, true)
                .putExtra(LessonPlayerActivity.EXTRA_ONGOING_RECORD_REVEALED_QID, qid)
        )
        Thread.sleep(700)
        assertTrue("精确授权的已揭示题应允许讲解", !allowed.isFinishing && !allowed.isDestroyed)
        allowed.finish()
    }
}
