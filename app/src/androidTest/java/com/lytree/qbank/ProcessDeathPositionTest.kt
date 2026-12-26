package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.widget.EditText
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.ExamActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ProcessDeathPositionTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val paperId = 9_994_444_001L
    private val q1 = 9_994_444_011L
    private val q2 = 9_994_444_012L
    private val q3 = 9_994_444_013L
    private val longText = "数".repeat(4990) + "首尾校验ABCDEF"
    private val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())

    @Test
    fun prepare() {
        assumeTrue("仅在显式两阶段进程死亡验证中运行", InstrumentationRegistry.getArguments().getString("phase") == "prepare")
        clean()
        val db = QBankDb(ctx)
        val w = db.writableDatabase
        val now = System.currentTimeMillis()
        w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?, '进程恢复临时卷', ?,0,'exam','MATH')", arrayOf(paperId, now))
        listOf(
            Triple(q1, "single", "第一题"),
            Triple(q2, "single", "第二题"),
            Triple(q3, "subjective", "第三题长文")
        ).forEach { (id, type, stem) ->
            w.execSQL("INSERT INTO questions(id,type,stem,answer,analysis,score) VALUES(?,?,?,'A','解析',2)", arrayOf(id, type, stem))
        }
        listOf(q1, q2, q3).forEachIndexed { index, id ->
            w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,?)", arrayOf(paperId, id, index))
        }
        val activity = InstrumentationRegistry.getInstrumentation().startActivitySync(
            Intent(ctx, ExamActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ExamActivity.EXTRA_PAPER_ID, paperId)
        ) as ExamActivity
        waitUntil(8000) { field(activity, "recordId") as Long > 0 }
        val recordId = field(activity, "recordId") as Long
        activity.runOnUiThread {
            val jump = ExamActivity::class.java.getDeclaredMethod("jumpTo", Int::class.javaPrimitiveType)
            jump.isAccessible = true
            jump.invoke(activity, 2)
        }
        Thread.sleep(900)
        activity.runOnUiThread {
            val edit = activity.window.decorView.findViewWithTag<EditText>(q3)
            assertNotNull("第三题长文输入框应已绑定", edit)
            edit.setText(longText)
            edit.setSelection(longText.length)
        }
        Thread.sleep(900)
        device.pressHome()
        Thread.sleep(700)
        activity.finish()
        Thread.sleep(500)
        val progress = db.getProgress(paperId, "")
        assertEquals(5000, progress?.answerStates?.get(q3)?.payload?.toString()?.length ?: 0)
        assertEquals(q3, com.lytree.qbank.engine.ExamOrder.restorePosition(ctx, paperId, "", recordId, setOf(q1, q2, q3)))
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun verifyAfterForceStop() {
        assumeTrue("仅在显式两阶段进程死亡验证中运行", InstrumentationRegistry.getArguments().getString("phase") == "verify")
        val db = QBankDb(ctx)
        val recordId = db.writableDatabase.rawQuery(
            "SELECT id FROM records WHERE paper_id=? AND status='ongoing' ORDER BY id DESC LIMIT 1",
            arrayOf(paperId.toString())
        ).use { if (it.moveToFirst()) it.getLong(0) else 0L }
        assertTrue("准备阶段应留下未完成记录", recordId > 0)
        val activity = InstrumentationRegistry.getInstrumentation().startActivitySync(
            Intent(ctx, ExamActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ExamActivity.EXTRA_PAPER_ID, paperId)
        ) as ExamActivity
        val ok = device.findObject(UiSelector().resourceId("${UiTestSync.targetPackage}:id/btnOk"))
        assertTrue("应显示继续答题对话框", ok.waitForExists(6000))
        ok.click()
        waitUntil(8000) { runOnUi { field(activity, "currentPos") as Int } == 2 }
        Thread.sleep(700)
        val restored = runOnUi {
            @Suppress("UNCHECKED_CAST")
            (field(activity, "answers") as HashMap<Long, String>)[q3]
        }
        assertEquals(longText, restored)
        assertTrue("应回到第三题", runOnUi { field(activity, "currentPos") as Int } == 2)
        activity.finish()
        Thread.sleep(400)
        com.lytree.qbank.engine.ExamOrder.clearPosition(ctx, paperId, "", recordId)
        com.lytree.qbank.engine.ExamOrder.clear(ctx, paperId, "")
        db.deleteRecord(recordId)
        clean()
        db.close()
        QBankDb.closeInstance()
    }

    private fun clean() {
        val db = QBankDb(ctx)
        val ids = db.writableDatabase.rawQuery("SELECT id FROM records WHERE paper_id=?", arrayOf(paperId.toString())).use { c ->
            generateSequence { if (c.moveToNext()) c.getLong(0) else null }.toList()
        }
        ids.forEach { db.deleteRecord(it) }
        val w = db.writableDatabase
        w.execSQL("DELETE FROM exam_progress WHERE paper_id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM paper_questions WHERE paper_id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM papers WHERE id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM questions WHERE id IN (?,?,?)", arrayOf(q1.toString(), q2.toString(), q3.toString()))
        db.close()
        QBankDb.closeInstance()
    }

    private fun field(activity: ExamActivity, name: String): Any? {
        val f = ExamActivity::class.java.getDeclaredField(name)
        f.isAccessible = true
        return f.get(activity)
    }

    private fun <T> runOnUi(block: () -> T): T {
        var result: T? = null
        val latch = java.util.concurrent.CountDownLatch(1)
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            result = block()
            latch.countDown()
        }
        latch.await(3, java.util.concurrent.TimeUnit.SECONDS)
        @Suppress("UNCHECKED_CAST")
        return result as T
    }

    private fun waitUntil(timeout: Long, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeout
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return
            Thread.sleep(100)
        }
        assertTrue("等待条件超时", condition())
    }
}
