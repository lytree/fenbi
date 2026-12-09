package com.lytree.qbank

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.engine.ScoreBreakdown
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.ReportActivity
import org.junit.After
import org.junit.Assume
import org.junit.Test
import org.junit.runner.RunWith

/**
 * 仅 `-e visual 1` 时运行：补记录报告与复习中心两条链路的 Android 截图（Task 12.4）。
 * 与 VisualEvidenceTest 一样，用 adb wm size/density 先切手机/平板/320dp。
 */
@RunWith(AndroidJUnit4::class)
class FlowVisualEvidenceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val ctx: Context = ApplicationProvider.getApplicationContext()
    private val args: Bundle = InstrumentationRegistry.getArguments()
    private val enabled = args.getString("visual") == "1"
    private val screen = args.getString("screen") ?: "phone"
    private val device = UiDevice.getInstance(instrumentation)
    private val db = QBankDb(ctx)
    private val paperId = 9_994_666_001L
    private val qid = 9_994_666_101L
    private var recordId = 0L

    @After
    fun clean() {
        if (!enabled) return
        if (recordId > 0) runCatching { db.deleteRecord(recordId) }
        val w = db.writableDatabase
        w.execSQL("DELETE FROM paper_questions WHERE paper_id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM papers WHERE id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM questions WHERE id=?", arrayOf(qid.toString()))
        w.execSQL("DELETE FROM review_events WHERE question_gid='visual-q1'")
        w.execSQL("DELETE FROM question_review_state WHERE question_gid='visual-q1'")
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun capture_report_and_review_pages() {
        Assume.assumeTrue("需要显式 -e visual 1", enabled)
        seed()
        instrumentation.startActivitySync(
            Intent(ctx, ReportActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ReportActivity.EXTRA_RECORD_ID, recordId)
        )
        Thread.sleep(1500)
        screenshot("$screen-report")

        device.pressBack()
        Thread.sleep(400)
        instrumentation.startActivitySync(
            Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        )
        Thread.sleep(1000)
        device.findObject(By.res("com.lytree.qbank", "nav_records")).click()
        Thread.sleep(800)
        device.findObject(By.res("com.lytree.qbank", "segReview")).click()
        Thread.sleep(1200)
        screenshot("$screen-review")
    }

    private fun seed() {
        val now = System.currentTimeMillis()
        val w = db.writableDatabase
        w.execSQL(
            "INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,'复盘演示卷',?,0,'exam','XINGCE')",
            arrayOf(paperId, now),
        )
        w.execSQL(
            "INSERT INTO questions(id,gid,type,stem,answer,analysis,score,subject) VALUES(?,'visual-q1','single','视觉验收题','A','解析',1,'言语理解')",
            arrayOf(qid),
        )
        w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,0)", arrayOf(paperId, qid))
        val question = Question(
            id = qid,
            type = QuestionType.SINGLE,
            stem = "视觉验收题",
            answer = "A",
            analysis = "解析",
            score = 1.0,
            subject = "言语理解",
            gid = "visual-q1",
        )
        recordId = db.insertRecord(
            ExamRecord(
                paperId = paperId,
                name = "视觉验收 - 整卷考试",
                paperName = "复盘演示卷",
                mode = "exam",
                startedAt = now - 60_000,
                submittedAt = now,
                durationSec = 60,
                totalCount = 1,
                answeredCount = 1,
                correctCount = 1,
                score = 1.0,
                fullScore = 1.0,
                status = "done",
                sessionMode = "exam",
                sourceType = "paper",
                preset = "paper_exam",
                gradingStatus = "confirmed",
            ),
            listOf(
                AnswerResult(
                    question = question,
                    userAnswer = "A",
                    earned = 1.0,
                    full = 1.0,
                    correct = true,
                    partial = false,
                )
            ),
        )
        // 让复习中心有一张到期卡，而不是只有空态。
        w.insert("review_events", null, ContentValues().apply {
            put("dedupe_key", "visual-e1")
            put("event_type", "result")
            put("record_gid", "visual-r1")
            put("question_gid", "visual-q1")
            put("record_answer_rev", 1)
            put("outcome", "wrong")
            put("occurred_at", now - 86_400_000L)
            put("account_seq", 1L)
            put("payload_json", """{"source":"paper","action":"result","answerRev":1,"occurredAt":${now - 86_400_000L}}""")
            put("created_at", now)
        })
        db.rebuildReviewProjection()
        println("visual record id=$recordId score=${ScoreBreakdown.from(db.getRecord(recordId)!!).provisionalTotal}")
    }

    private fun screenshot(name: String) {
        val bitmap = instrumentation.uiAutomation.takeScreenshot() ?: return
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, "$name.png")
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/visual-evidence")
        }
        val uri = ctx.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return
        ctx.contentResolver.openOutputStream(uri)?.use { out ->
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        }
    }
}
