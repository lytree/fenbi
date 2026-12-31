package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.os.StrictMode
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.ExamActivity
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * TR-5.5：在真实设备上连续输入 5000 字并交卷，主线程不得有磁盘写违规，
 * 同时采集 `QBankDraft` 的设备/耗时日志（记录在 logcat，供发布前复核）。
 */
@RunWith(AndroidJUnit4::class)
class DraftStrictModeTest {

    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(instrumentation)
    private val db = QBankDb(ctx)
    private val prefs = ctx.getSharedPreferences("exam_prefs", Context.MODE_PRIVATE)
    private val previousBrowse = prefs.all["multi_browse"] as? Boolean
    private val suffix = System.nanoTime() % 100_000
    private val paperId = 9_986_000_000L + suffix
    private val questionId = paperId + 1

    @After
    fun tearDown() {
        instrumentation.runOnMainSync { StrictMode.setThreadPolicy(StrictMode.ThreadPolicy.LAX) }
        UiTestSync.finishMatching { it is ExamActivity && it.intent.getLongExtra(ExamActivity.EXTRA_PAPER_ID, -1L) == paperId }
        prefs.edit().apply {
            if (previousBrowse == null) remove("multi_browse") else putBoolean("multi_browse", previousBrowse)
        }.commit()
        db.writableDatabase.rawQuery("SELECT id FROM records WHERE paper_id=?", arrayOf(paperId.toString())).use { c ->
            while (c.moveToNext()) {
                val id = c.getLong(0)
                db.writableDatabase.delete("draft_answers", "record_id=?", arrayOf(id.toString()))
                db.writableDatabase.delete("record_answers", "record_id=?", arrayOf(id.toString()))
                db.writableDatabase.delete("records", "id=?", arrayOf(id.toString()))
            }
        }
        db.writableDatabase.execSQL("DELETE FROM exam_progress WHERE paper_id=?", arrayOf(paperId.toString()))
        db.writableDatabase.execSQL("DELETE FROM paper_questions WHERE paper_id=?", arrayOf(paperId.toString()))
        db.writableDatabase.execSQL("DELETE FROM papers WHERE id=?", arrayOf(paperId.toString()))
        db.writableDatabase.execSQL("DELETE FROM questions WHERE id=?", arrayOf(questionId.toString()))
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun five_thousand_chars_and_submit_have_no_main_thread_disk_write() {
        // The top submit action is only visible in multi-question mode.
        assertTrue("Cannot select multi-question mode", prefs.edit().putBoolean("multi_browse", true).commit())
        seed()
        instrumentation.startActivitySync(
            Intent(ctx, ExamActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ExamActivity.EXTRA_PAPER_ID, paperId)
                .putExtra(ExamActivity.EXTRA_NEW_SESSION, true)
        )
        UiTestSync.awaitActivity(ExamActivity::class.java, "填空作答页面已获得焦点") { it.intent.getLongExtra(ExamActivity.EXTRA_PAPER_ID, -1L) == paperId }
        val longText = buildString {
            append("鄱阳湖\n\"引号\"\\反斜杠/")
            var index = 0
            while (length < 5000) append("长文${index++}，")
        }.take(5000)
        assertEquals("严格模式用例必须实际输入 5000 字", 5000, longText.length)
        val input = UiTestSync.visible(UiSelector().className("android.widget.EditText").packageName(PKG).instance(0), "填空题应出现输入框")
        // 只观测「输入 + 交卷」窗口：Activity 首次 inflate 时的 SharedPreferences 初始化
        // 属于框架级读盘，不在本测试管辖范围。
        val marker = "draft-strict-${paperId}-${android.os.SystemClock.elapsedRealtime()}"
        android.util.Log.i("FenbiCi", marker)
        instrumentation.runOnMainSync {
            StrictMode.setThreadPolicy(
                StrictMode.ThreadPolicy.Builder().detectDiskWrites().penaltyLog().build()
            )
        }
        input.setText(longText)
        instrumentation.waitForIdleSync()

        UiTestSync.await("草稿应完整保存 5000 字", 20_000) { draftLength() == longText.length }
        assertEquals("草稿应完整保存 5000 字", longText.length, draftLength())

        // 交卷走真实按钮 + 确认弹窗，覆盖 flush 与后台事务路径。
        val submit = UiTestSync.visible(UiSelector().resourceId("$PKG:id/btnSubmitTop").clickable(true), "交卷按钮可见")
        assertTrue("点击交卷", submit.click())
        UiTestSync.visible(UiSelector().text("确认交卷"), "确认交卷弹窗")
        val ok = UiTestSync.visible(UiSelector().text("交卷").clickable(true), "交卷确认按钮")
        assertTrue("确认实际交卷", ok.click())
        UiTestSync.await("交卷后 5000 字正式记录完整落库", 20_000) {
            db.writableDatabase.rawQuery(
                "SELECT length(a.user_answer) FROM records r JOIN record_answers a ON a.record_id=r.id WHERE r.paper_id=? AND r.status='done' AND a.question_id=?",
                arrayOf(paperId.toString(), questionId.toString())
            ).use { it.moveToFirst() && it.getInt(0) == longText.length }
        }
        instrumentation.waitForIdleSync()

        val log = device.executeShellCommand("logcat -d -v threadtime -s FenbiCi QBankDraft StrictMode")
        assertTrue("strict-mode window marker must be present", log.contains(marker))
        val scoped = log.substringAfterLast(marker)
        val ours = scoped.lines().filter { it.contains("StrictMode") && it.contains("com.lytree.qbank") }
        assertTrue("Main thread disk writes: $ours", ours.isEmpty())
        val perf = scoped.lines().filter { it.contains("QBankDraft") && it.contains("device=") && it.contains("ms=") }.joinToString("\n")
        assertTrue("Draft save device and latency evidence: $perf", perf.isNotBlank())
        println("QBankDraft evidence: " + perf.lines().filter { it.contains("device=") }.joinToString("\n"))
    }

    private fun seed() {
        val now = System.currentTimeMillis()
        val w = db.writableDatabase
        w.execSQL(
            "INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,'草稿性能',?,0,'exam','CHINESE')",
            arrayOf(paperId, now),
        )
        w.execSQL(
            "INSERT INTO questions(id,type,stem,answer,analysis,score) VALUES(?,'fill','请填写答案','江西','解析',1)",
            arrayOf(questionId),
        )
        w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,0)", arrayOf(paperId, questionId))
    }

    private fun draftLength(): Int {
        val recordId = db.writableDatabase.rawQuery(
            "SELECT id FROM records WHERE paper_id=? ORDER BY id DESC LIMIT 1",
            arrayOf(paperId.toString()),
        ).use { if (it.moveToFirst()) it.getLong(0) else 0L }
        if (recordId <= 0L) return 0
        return db.writableDatabase.rawQuery(
            "SELECT length(user_answer) FROM draft_answers WHERE record_id=? AND question_id=?",
            arrayOf(recordId.toString(), questionId.toString()),
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }
    }

    private companion object {
        val PKG get() = UiTestSync.targetPackage
    }
}
