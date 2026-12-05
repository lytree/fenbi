package com.lytree.qbank

import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.ui.laneditor.LanEditorActivity
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LanBrowserHandoffTest {
    @Test
    fun startRealLanServiceForManualBrowserVerification() {
        org.junit.Assume.assumeTrue(InstrumentationRegistry.getArguments().getString("handoff") == "1")
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val qid = 9_992_222_001L
        val db = com.lytree.qbank.data.db.QBankDb(ctx)
        db.writableDatabase.execSQL(
            "INSERT OR REPLACE INTO questions(id,type,stem,answer,analysis,score,subject) VALUES(?,'single','浏览器往返临时题','A','原始解析',2,'数学')",
            arrayOf(qid.toString())
        )
        db.close()
        com.lytree.qbank.data.db.QBankDb.closeInstance()
        val activity = InstrumentationRegistry.getInstrumentation().startActivitySync(
            Intent(ctx, LanEditorActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ) as LanEditorActivity
        val button = activity.findViewById<android.widget.Button>(R.id.btnToggle)
        if (button.text?.contains("启动") == true) {
            InstrumentationRegistry.getInstrumentation().runOnMainSync { button.performClick() }
        }
        Thread.sleep(1500)
        android.util.Log.i("LanHandoff", "url=${com.lytree.qbank.ui.laneditor.LanEditorService.pageUrl()} running=${com.lytree.qbank.ui.laneditor.LanEditorService.isRunning()}")
        // 保持测试与应用进程存活，直到外部 UI 自动化完成浏览器往返后调用 finish 阶段。
        val latch = java.util.concurrent.CountDownLatch(1)
        latch.await(10, java.util.concurrent.TimeUnit.MINUTES)
        activity.finish()
    }

    @Test
    fun cleanupPublishedPaper() {
        org.junit.Assume.assumeTrue(InstrumentationRegistry.getArguments().getString("handoff") == "cleanup")
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val db = com.lytree.qbank.data.db.QBankDb(ctx)
        val w = db.writableDatabase
        val qid = 9_999_777_002L
        val paperIds = w.rawQuery(
            "SELECT DISTINCT paper_id FROM paper_questions WHERE question_id=?", arrayOf(qid.toString())
        ).use { c -> generateSequence { if (c.moveToNext()) c.getLong(0) else null }.toList() }
        paperIds.forEach { pid ->
            w.execSQL("DELETE FROM paper_questions WHERE paper_id=?", arrayOf(pid.toString()))
            w.execSQL("DELETE FROM papers WHERE id=?", arrayOf(pid.toString()))
        }
        w.execSQL("DELETE FROM lesson_scripts WHERE question_id=?", arrayOf(qid.toString()))
        w.execSQL("DELETE FROM questions WHERE id=?", arrayOf(qid.toString()))
        w.execSQL("DELETE FROM questions WHERE id=?", arrayOf(9_992_222_001L.toString()))
        db.close()
        com.lytree.qbank.data.db.QBankDb.closeInstance()
    }

    @Test
    fun cleanupBrowserFixture() {
        org.junit.Assume.assumeTrue(InstrumentationRegistry.getArguments().getString("handoff") == "cleanup")
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val db = com.lytree.qbank.data.db.QBankDb(ctx)
        val qid = 9_992_222_001L
        db.writableDatabase.execSQL("DELETE FROM lesson_scripts WHERE question_id=?", arrayOf(qid.toString()))
        db.writableDatabase.execSQL("DELETE FROM questions WHERE id=?", arrayOf(qid.toString()))
        db.close()
        com.lytree.qbank.data.db.QBankDb.closeInstance()
    }
}
