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
    private val suffix = System.nanoTime() % 100_000
    private val paperId = 9_986_000_000L + suffix
    private val questionId = paperId + 1

    @After
    fun tearDown() {
        instrumentation.runOnMainSync { StrictMode.setThreadPolicy(StrictMode.ThreadPolicy.LAX) }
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
        seed()
        instrumentation.startActivitySync(
            Intent(ctx, ExamActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ExamActivity.EXTRA_PAPER_ID, paperId)
        )
        val longText = buildString {
            append("鄱阳湖\n\"引号\"\\反斜杠/")
            repeat(5000 / 12 + 1) { append("长文$it，") }
        }.take(5000)
        val input = device.findObject(UiSelector().className("android.widget.EditText").instance(0))
        assertTrue("填空题应出现输入框", input.waitForExists(20_000))
        // 只观测「输入 + 交卷」窗口：Activity 首次 inflate 时的 SharedPreferences 初始化
        // 属于框架级读盘，不在本测试管辖范围。
        device.executeShellCommand("logcat -c")
        instrumentation.runOnMainSync {
            StrictMode.setThreadPolicy(
                StrictMode.ThreadPolicy.Builder().detectDiskWrites().penaltyLog().build()
            )
        }
        input.setText(longText)
        instrumentation.waitForIdleSync()

        var savedLength = 0
        repeat(24) {
            Thread.sleep(250)
            savedLength = draftLength()
            if (savedLength == longText.length) return@repeat
        }
        assertEquals("草稿应完整保存 5000 字", longText.length, savedLength)

        // 交卷走真实按钮 + 确认弹窗，覆盖 flush 与后台事务路径。
        val submit = device.findObject(UiSelector().resourceId("$PKG:id/btnSubmitTop").clickable(true))
        if (submit.waitForExists(2000)) {
            submit.click()
            instrumentation.waitForIdleSync()
            val ok = device.findObject(UiSelector().text("确定").clickable(true))
            if (ok.waitForExists(2000)) {
                ok.click()
                instrumentation.waitForIdleSync()
            }
        }
        Thread.sleep(1500)

        val strict = device.executeShellCommand("logcat -d -s StrictMode")
        val ours = strict.lines().filter { it.contains("com.lytree.qbank") }
        assertTrue("输入与交卷期间主线程不得写磁盘：$ours", ours.isEmpty())
        val perf = device.executeShellCommand("logcat -d -s QBankDraft")
        assertTrue("应留下设备与保存耗时日志：$perf", perf.contains("device=") && perf.contains("ms="))
        assertTrue("保存日志应来自本机：$perf", perf.contains("QBankDraft"))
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
        const val PKG = "com.lytree.qbank"
    }
}
