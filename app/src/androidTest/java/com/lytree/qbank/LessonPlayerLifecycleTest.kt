package com.lytree.qbank

import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.LessonBookmark
import com.lytree.qbank.data.model.LessonScript
import com.lytree.qbank.data.model.LessonState
import com.lytree.qbank.data.model.LessonStep
import com.lytree.qbank.data.model.LessonStepType
import com.lytree.qbank.ui.LessonPlayerActivity
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LessonPlayerLifecycleTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val db = QBankDb(ctx)
    private val qid = 9_999_123_456L
    private val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())

    @After
    fun tearDown() {
        UiTestSync.finishMatching { it is LessonPlayerActivity && it.intent.getLongExtra(LessonPlayerActivity.EXTRA_QUESTION_ID, -1L) == qid }
        device.setOrientationNatural()
        device.unfreezeRotation()
        db.writableDatabase.execSQL("DELETE FROM lesson_inks WHERE question_id=?", arrayOf(qid.toString()))
        db.writableDatabase.execSQL("DELETE FROM lesson_states WHERE question_id=?", arrayOf(qid.toString()))
        db.writableDatabase.execSQL("DELETE FROM lesson_scripts WHERE question_id=?", arrayOf(qid.toString()))
        db.writableDatabase.execSQL("DELETE FROM questions WHERE id=?", arrayOf(qid.toString()))
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun eight_steps_bookmark_and_rotation_keep_position_and_state() {
        val now = System.currentTimeMillis()
        db.writableDatabase.execSQL(
            "INSERT INTO questions(id,type,stem,answer,analysis,score) VALUES(?,'single','旋转题干','A','解析',2)",
            arrayOf(qid.toString())
        )
        val steps = (1..8).map { i ->
            LessonStep(
                stepId = "s$i", type = if (i == 8) LessonStepType.ANSWER else LessonStepType.KEY_POINT,
                title = "步骤$i", text = "讲解$i", isKeyPoint = i % 2 == 0,
                showAnswer = i == 8
            )
        }
        db.upsertLessonScript(LessonScript(questionId = qid, contentVersion = "", updatedAt = now, steps = steps))
        val session = "standalone:$qid"
        db.saveLessonState(LessonState(session, qid, "s3", setOf("s1", "s2", "s3"),
            listOf(LessonBookmark("s3", "重点书签", now)), "all|script=full", now))

        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.startActivitySync(
            Intent(ctx, LessonPlayerActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(LessonPlayerActivity.EXTRA_QUESTION_ID, qid)
                .putExtra(LessonPlayerActivity.EXTRA_ALLOW_ANSWERS, true)
        )
        waitForText("3/8")
        assertTrue("应恢复第 3 步", device.findObject(UiSelector().resourceId("${UiTestSync.targetPackage}:id/tvStepPosition").textContains("3/8")).exists())
        assertTrue("应显示书签星标", device.findObject(UiSelector().resourceId("${UiTestSync.targetPackage}:id/btnBookmark").text("★")).exists())

        device.setOrientationLeft()
        Thread.sleep(1800)
        waitForText("3/8")
        assertTrue("旋转后仍停留第 3 步", device.findObject(UiSelector().resourceId("${UiTestSync.targetPackage}:id/tvStepPosition").textContains("3/8")).exists())

        val next = device.findObject(UiSelector().resourceId("${UiTestSync.targetPackage}:id/btnNext"))
        assertTrue(next.exists())
        assertTrue("下一步点击", next.click())
        waitForText("4/8")
        assertTrue("下一步到 4/8", device.findObject(UiSelector().resourceId("${UiTestSync.targetPackage}:id/tvStepPosition").textContains("4/8")).exists())
        device.pressHome()
        UiTestSync.await("后台 onPause 保存第 4 步") { db.getLessonState(session, qid)?.currentStepId == "s4" }

        val restored = db.getLessonState(session, qid)
        assertTrue("后台 onPause 后应保存第 4 步", restored?.currentStepId == "s4")
        assertTrue("书签应保留", restored?.bookmarks?.any { it.stepId == "s3" && it.label == "重点书签" } == true)
        val question = db.getQuestion(qid)!!
        assertTrue("播放不得修改答案", question.answer == "A" && question.analysis == "解析")
        val recordMarked = db.writableDatabase.rawQuery(
            "SELECT COUNT(*) FROM records WHERE id IN (SELECT record_id FROM record_answers WHERE question_id=?)",
            arrayOf(qid.toString())
        ).use { it.moveToFirst() && it.getInt(0) == 0 }
        assertTrue("独立讲解不能伪造成作答记录或标记", recordMarked)
    }

    private fun waitForText(prefix: String) {
        UiTestSync.awaitActivity(LessonPlayerActivity::class.java, "讲解窗口已获得焦点") {
            it.intent.getLongExtra(LessonPlayerActivity.EXTRA_QUESTION_ID, -1L) == qid
        }
        UiTestSync.text(UiSelector().resourceId("${UiTestSync.targetPackage}:id/tvStepPosition"), prefix)
    }
}
