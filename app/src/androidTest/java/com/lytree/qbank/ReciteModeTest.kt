package com.lytree.qbank

import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.ExamActivity
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ReciteModeTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val db = QBankDb(ctx)
    private val suffix = System.nanoTime() % 100_000
    private val paperId = 9_996_000_000L + suffix
    private val qid = 9_997_000_000L + suffix

    @After
    fun tearDown() {
        db.writableDatabase.execSQL("DELETE FROM exam_progress WHERE paper_id=?", arrayOf(paperId.toString()))
        db.writableDatabase.execSQL("DELETE FROM paper_questions WHERE paper_id=?", arrayOf(paperId.toString()))
        val records = db.writableDatabase.rawQuery("SELECT id FROM records WHERE paper_id=?", arrayOf(paperId.toString())).use { c ->
            generateSequence { if (c.moveToNext()) c.getLong(0) else null }.toList()
        }
        records.forEach { db.deleteRecord(it) }
        db.writableDatabase.execSQL("DELETE FROM papers WHERE id=?", arrayOf(paperId.toString()))
        db.writableDatabase.execSQL("DELETE FROM questions WHERE id=?", arrayOf(qid.toString()))
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun recite_mode_is_read_only_and_does_not_finalize_empty_attempt() {
        val now = System.currentTimeMillis()
        val w = db.writableDatabase
        w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?, '背题测试', ?,0,'exam','GENERAL')", arrayOf(paperId, now))
        w.execSQL("INSERT INTO questions(id,type,stem,answer,analysis,score) VALUES(?,'single','背题题干','A','背题解析',2)", arrayOf(qid))
        w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,0)", arrayOf(paperId, qid))

        val activity = InstrumentationRegistry.getInstrumentation().startActivitySync(
            Intent(ctx, ExamActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ExamActivity.EXTRA_PAPER_ID, paperId)
        ) as ExamActivity
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        Thread.sleep(900)
        val initialRecord = db.getRecord(db.writableDatabase.rawQuery(
            "SELECT id FROM records WHERE paper_id=? ORDER BY id DESC LIMIT 1", arrayOf(paperId.toString())
        ).use { if (it.moveToFirst()) it.getLong(0) else 0L })
        assertNotNull(initialRecord)
        assertEquals("ongoing", initialRecord?.status)

        activity.runOnUiThread {
            activity.findViewById<android.view.View>(R.id.btnMore).performClick()
        }
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        Thread.sleep(250)
        activity.runOnUiThread {
            val recite = activity.findViewById<android.view.View>(R.id.switchReciteMode)
            assertNotNull("更多面板应已打开", recite)
            assertTrue("背题开关应已显示", recite.isShown)
            recite.performClick()
        }
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        Thread.sleep(350)
        // 确认对话框是独立窗口，使用系统 UiAutomator 点击，避免依赖 Activity 视图层级。
        val device = androidx.test.uiautomator.UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
        val ok = device.findObject(
            androidx.test.uiautomator.UiSelector().resourceId("com.lytree.qbank:id/btnOk")
        )
        assertTrue("应显示背题确认对话框", ok.waitForExists(2000))
        ok.click()
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        Thread.sleep(500)

        assertTrue(
            "背题模式应立即显示当前题解析",
            device.findObject(androidx.test.uiautomator.UiSelector().textContains("背题解析"))
                .waitForExists(4000)
        )

        fun adapterField(name: String): Any = ExamActivity::class.java.getDeclaredField(name)
            .apply { isAccessible = true }.get(activity)!!
        fun assertAdaptersReadOnly(expected: Boolean) {
            listOf("adapter", "pagerAdapter").forEach { name ->
                val value = adapterField(name)
                val readOnly = value.javaClass.getDeclaredField("readOnly")
                    .apply { isAccessible = true }.getBoolean(value)
                assertEquals("$name readOnly 状态应同步", expected, readOnly)
            }
        }
        assertAdaptersReadOnly(true)

        activity.runOnUiThread {
            activity.findViewById<android.view.View>(R.id.switchReciteMode).performClick()
        }
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        Thread.sleep(300)
        assertAdaptersReadOnly(false)

        val after = db.getRecord(initialRecord!!.id)
        assertEquals("背题不能自动交卷", "ongoing", after?.status)
        assertEquals(0, after?.results?.count { it.userAnswer.isNotBlank() })
        activity.finish()
        Thread.sleep(400)
        assertTrue(true)
    }
}
