package com.lytree.qbank

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.TextView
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
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Collections

@RunWith(AndroidJUnit4::class)
class LessonPlaybackAcceptanceTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val db = QBankDb(ctx)
    private val suffix = System.nanoTime() % 100_000
    private val paperId = 9_991_000_000L + suffix
    private val qid = 9_992_000_000L + suffix
    private val recordId = 9_989_000_000L + suffix
    private val device = UiDevice.getInstance(instrumentation)

    @After
    fun tearDown() {
        device.setOrientationNatural()
        device.unfreezeRotation()
        db.writableDatabase.execSQL("DELETE FROM lesson_inks WHERE question_id=?", arrayOf(qid.toString()))
        db.writableDatabase.execSQL("DELETE FROM lesson_states WHERE question_id=?", arrayOf(qid.toString()))
        db.writableDatabase.execSQL("DELETE FROM lesson_scripts WHERE question_id=?", arrayOf(qid.toString()))
        db.writableDatabase.execSQL("DELETE FROM record_answers WHERE record_id=?", arrayOf(recordId.toString()))
        db.writableDatabase.execSQL("DELETE FROM records WHERE id=?", arrayOf(recordId.toString()))
        db.writableDatabase.execSQL("DELETE FROM paper_questions WHERE paper_id=?", arrayOf(paperId.toString()))
        db.writableDatabase.execSQL("DELETE FROM papers WHERE id=?", arrayOf(paperId.toString()))
        db.writableDatabase.execSQL("DELETE FROM questions WHERE id=?", arrayOf(qid.toString()))
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun eight_step_navigation_filters_script_mode_rotation_and_finish_preserve_record() {
        seed()
        val before = recordSnapshot()
        val activity = instrumentation.startActivitySync(
            Intent(ctx, LessonPlayerActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(LessonPlayerActivity.EXTRA_QUESTION_ID, qid)
                .putExtra(LessonPlayerActivity.EXTRA_RECORD_ID, recordId)
                .putExtra(LessonPlayerActivity.EXTRA_ALLOW_ANSWERS, true)
        ) as LessonPlayerActivity
        waitForPosition("1/8")
        assertFalse(
            "手机竖屏不应出现原文/提词版式入口",
            activity.findViewById<View>(R.id.btnLayoutMode).isShown
        )
        assertTouchTargetsAndImageLabels()

        clickView(activity, R.id.btnNext); waitForPosition("2/8")
        clickView(activity, R.id.btnNext); waitForPosition("3/8")
        clickView(activity, R.id.btnPrevious); waitForPosition("2/8")
        clickView(activity, R.id.btnNext); waitForPosition("3/8")

        // 页码也是目录入口，不能只依赖顶部“目录”按钮。
        clickView(activity, R.id.tvStepPosition)
        waitForText("步骤目录")
        assertTouchTargetsAndImageLabels()
        device.findObject(UiSelector().text("只看重点")).click()
        waitForText("步骤目录（2）")
        Thread.sleep(900)
        device.findObject(UiSelector().textContains("4/8")).click()
        waitForPosition("4/8")

        clickView(activity, R.id.btnContents)
        device.findObject(UiSelector().text("我的书签")).click()
        waitForText("步骤目录（3）")
        device.findObject(UiSelector().textContains("7/8")).click()
        waitForPosition("7/8")

        clickView(activity, R.id.progressLessonHit)
        device.findObject(UiSelector().textContains("讲稿：")).click()
        assertTrue(
            "讲稿模式应在重开目录后保留切换结果",
            device.findObject(UiSelector().textContains("讲稿：仅重点")).waitForExists(4000)
        )
        device.findObject(UiSelector().text("关闭")).click()

        device.setOrientationLeft()
        device.waitForIdle()
        waitForPosition("7/8")
        val rotatedActivity = currentLessonActivity(activity)
        val layoutButton = rotatedActivity.findViewById<TextView>(R.id.btnLayoutMode)
        assertTrue("横屏应出现原文/提词版式入口", layoutButton.isShown)
        instrumentation.runOnMainSync { layoutButton.performClick() }
        device.waitForIdle()
        assertTrue(
            "切换到原文后左栏应显示材料/题干",
            rotatedActivity.findViewById<View>(R.id.paneOriginal).isShown
        )
        instrumentation.runOnMainSync { layoutButton.performClick() }
        device.waitForIdle()
        assertTrue(
            "切换到提词后右栏应显示讲稿",
            rotatedActivity.findViewById<View>(R.id.paneScript).isShown
        )
        instrumentation.runOnMainSync { layoutButton.performClick() }
        device.waitForIdle()
        assertFalse(
            "第三次切换应回到专注单列",
            rotatedActivity.findViewById<View>(R.id.paneOriginal).isShown
        )
        clickView(rotatedActivity, R.id.btnNext); waitForPosition("8/8")
        assertEquals("最后一步主按钮应为完成", "完成", rotatedActivity.findViewById<android.widget.Button>(R.id.btnNext).text)
        device.pressHome()
        Thread.sleep(700)
        ctx.startActivity(
            Intent(ctx, LessonPlayerActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
                .putExtra(LessonPlayerActivity.EXTRA_QUESTION_ID, qid)
                .putExtra(LessonPlayerActivity.EXTRA_RECORD_ID, recordId)
                .putExtra(LessonPlayerActivity.EXTRA_ALLOW_ANSWERS, true)
        )
        device.waitForIdle()
        waitForPosition("8/8")
        val resumed = currentLessonActivity(activity)
        clickView(resumed, R.id.btnNext)
        instrumentation.waitForIdleSync()
        assertTrue("完成应退出播放器", resumed.isFinishing || resumed.isDestroyed)
        assertEquals("观看前后作答、得分和交卷标记不得变化", before, recordSnapshot())
    }

    private fun seed() {
        val now = System.currentTimeMillis()
        val w = db.writableDatabase
        w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,'讲解验收',?,0,'exam','GENERAL')", arrayOf(paperId, now))
        w.execSQL("INSERT INTO questions(id,type,stem,answer,analysis,score) VALUES(?,'single','八步讲解题干','A','解析',2)", arrayOf(qid))
        w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,0)", arrayOf(paperId, qid))
        w.execSQL("INSERT INTO records(id,paper_id,status,marked,score,full_score) VALUES(?,?,'done',?,2,2)", arrayOf(recordId, paperId, qid.toString()))
        w.execSQL("INSERT INTO record_answers(record_id,question_id,user_answer,earned,correct) VALUES(?,?, 'A',2,1)", arrayOf(recordId, qid))
        val steps = (1..8).map { i ->
            LessonStep(
                stepId = "s$i",
                type = if (i == 8) LessonStepType.ANSWER else LessonStepType.KEY_POINT,
                title = "步骤$i", text = "第 $i 步讲稿", script = "第 $i 步口播",
                isKeyPoint = i == 2 || i == 4, showAnswer = i == 8
            )
        }
        db.upsertLessonScript(LessonScript(questionId = qid, contentVersion = "", steps = steps))
        db.saveLessonState(LessonState("record:$recordId", qid, "s1", setOf("s1"),
            listOf(
                LessonBookmark("s3", "疑问", now),
                LessonBookmark("s5", "补充", now),
                LessonBookmark("s7", "重点", now)
            ), updatedAt = now))
    }

    private fun recordSnapshot(): String = db.writableDatabase.rawQuery(
        """SELECT r.status,r.marked,r.score,r.full_score,a.user_answer,a.earned,a.correct
           FROM records r JOIN record_answers a ON a.record_id=r.id
           WHERE r.id=? AND a.question_id=?""",
        arrayOf(recordId.toString(), qid.toString())
    ).use { c ->
        assertTrue(c.moveToFirst())
        (0 until c.columnCount).joinToString("|") { c.getString(it) ?: "NULL" }
    }

    private fun clickView(activity: Activity, id: Int) {
        instrumentation.runOnMainSync { activity.findViewById<android.view.View>(id).performClick() }
        instrumentation.waitForIdleSync()
        Thread.sleep(250)
    }

    private fun waitForPosition(text: String) {
        val deadline = System.currentTimeMillis() + 6000
        while (System.currentTimeMillis() < deadline) {
            val node = device.findObject(UiSelector().resourceId("com.lytree.qbank:id/tvStepPosition"))
            if (node.exists() && node.text?.contains(text) == true) return
            Thread.sleep(100)
        }
        throw AssertionError("应到达 $text，实际 ${device.findObject(UiSelector().resourceId("com.lytree.qbank:id/tvStepPosition")).text}")
    }

    private fun waitForText(text: String) {
        assertTrue("应出现文本：$text", device.findObject(UiSelector().textContains(text)).waitForExists(4000))
    }

    private fun currentLessonActivity(fallback: LessonPlayerActivity): LessonPlayerActivity {
        if (!fallback.isDestroyed) return fallback
        var current: LessonPlayerActivity? = null
        instrumentation.runOnMainSync {
            current = androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry.getInstance()
                .getActivitiesInStage(androidx.test.runner.lifecycle.Stage.RESUMED)
                .filterIsInstance<LessonPlayerActivity>().firstOrNull()
        }
        return current ?: fallback
    }

    private fun resourcesName(id: Int): String = try {
        if (id == android.view.View.NO_ID) "NO_ID" else ctx.resources.getResourceEntryName(id)
    } catch (_: Exception) {
        id.toString()
    }

    private fun activityDensity(): Float {
        var density = ctx.resources.displayMetrics.density
        instrumentation.runOnMainSync {
            androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry.getInstance()
                .getActivitiesInStage(androidx.test.runner.lifecycle.Stage.RESUMED)
                .plus(
                    androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry.getInstance()
                        .getActivitiesInStage(androidx.test.runner.lifecycle.Stage.PAUSED)
                )
                .firstOrNull { it is com.lytree.qbank.ui.LessonPlayerActivity }
                ?.resources?.displayMetrics?.density?.let { density = it }
        }
        return density
    }

    private fun assertTouchTargetsAndImageLabels() {
        // 对话框退出动画中的旧窗口会把列表行压缩到数像素；等动画和窗口移除完成。
        Thread.sleep(900)
        instrumentation.waitForIdleSync()
        device.waitForIdle()
        val density = activityDensity()
        val minimum = (48 * density).toInt()
        val failures = Collections.synchronizedList(ArrayList<String>())
        instrumentation.runOnMainSync {
            val wm = Class.forName("android.view.WindowManagerGlobal")
            val global = wm.getMethod("getInstance").invoke(null)
            val roots = wm.getDeclaredField("mViews").apply { isAccessible = true }
                .get(global) as? List<*> ?: emptyList<Any?>()
            fun visit(view: android.view.View) {
                if (view.isShown && view.isClickable && view.width > 0 && view.height > 0) {
                    if (view.width < minimum || view.height < minimum) {
                        failures += "点击 View ${view.javaClass.simpleName}:${resourcesName(view.id)} " +
                            "text=${(view as? android.widget.TextView)?.text} ${view.width}x${view.height} < 48dp (minimum=$minimum)"
                    }
                    if (view is android.widget.ImageView && view.contentDescription.isNullOrBlank()) {
                        failures += "图片按钮缺少描述 ${resourcesName(view.id)}"
                    }
                    // TalkBack 可读性代理检查：看不到文字的点击控件必须有 contentDescription。
                    val hasText = (view as? android.widget.TextView)?.text?.isNotBlank() == true
                    if (!hasText && view.contentDescription.isNullOrBlank()) {
                        failures += "点击控件缺少可读标签 ${view.javaClass.simpleName}:${resourcesName(view.id)}"
                    }
                }
                if (view is android.view.ViewGroup) {
                    for (i in 0 until view.childCount) visit(view.getChildAt(i))
                }
            }
            roots.filterIsInstance<android.view.View>()
                .filter { it.isShown && it.windowToken != null }
                .forEach(::visit)
        }
        assertTrue(failures.joinToString("\n"), failures.isEmpty())
    }
}
