package com.lytree.qbank

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.LessonScript
import com.lytree.qbank.data.model.LessonStep
import com.lytree.qbank.data.model.LessonStepType
import com.lytree.qbank.engine.LessonScripts
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LessonPerformanceTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val db = QBankDb(ctx)
    private val qid = 9_999_777_001L

    @After
    fun tearDown() {
        UiTestSync.finishMatching { it is com.lytree.qbank.ui.LessonPlayerActivity && it.intent.getLongExtra(com.lytree.qbank.ui.LessonPlayerActivity.EXTRA_QUESTION_ID, -1L) == qid }
        db.writableDatabase.execSQL("DELETE FROM lesson_inks WHERE question_id=?", arrayOf(qid.toString()))
        db.writableDatabase.execSQL("DELETE FROM lesson_states WHERE question_id=?", arrayOf(qid.toString()))
        db.writableDatabase.execSQL("DELETE FROM lesson_scripts WHERE question_id=?", arrayOf(qid.toString()))
        db.writableDatabase.execSQL("DELETE FROM questions WHERE id=?", arrayOf(qid.toString()))
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun hundred_step_json_parse_and_state_save_are_fast_not_render_p95() {
        db.writableDatabase.execSQL(
            "INSERT INTO questions(id,type,stem,answer,analysis,score) VALUES(?,'single',?,'A','解析',2)",
            arrayOf(qid.toString(), "长题干".repeat(500))
        )
        val steps = (1..100).map { i ->
            LessonStep(
                stepId = "s$i", type = LessonStepType.FREE, title = "步骤$i",
                text = "讲解内容".repeat(100), isKeyPoint = i % 10 == 0
            )
        }
        val script = LessonScript(
            questionId = qid,
            contentVersion = LessonScripts.contentFingerprint(db.getQuestion(qid)!!),
            steps = steps,
            version = 1
        )
        val json = script.toJsonString()
        val parseTimes = LongArray(30) {
            measureNano { LessonScript.parse(json) } / 1_000_000
        }
        val saveTimes = LongArray(20) {
            measureNano {
                db.saveLessonState(
                    com.lytree.qbank.data.model.LessonState(
                        "standalone:$qid", qid, "s${it + 1}",
                        (1..100).mapTo(linkedSetOf()) { id -> "s$id" }, emptyList()
                    )
                )
            } / 1_000_000
        }
        val parseP95 = percentile(parseTimes)
        val saveP95 = percentile(saveTimes)
        android.util.Log.i("LessonPerf", "parseP95=${parseP95}ms saveP95=${saveP95}ms jsonBytes=${json.toByteArray().size}")
        assertTrue("100 步脚本解析 P95 应 ≤200ms，实际 ${parseP95}ms", parseP95 <= 200)
        assertTrue("讲解状态保存 P95 应 ≤100ms，实际 ${saveP95}ms", saveP95 <= 100)
    }

    @Test
    fun hundred_step_next_button_ui_p95_below_200ms() {
        db.writableDatabase.execSQL(
            "INSERT INTO questions(id,type,stem,answer,analysis,score) VALUES(?,'single','百步讲解题','A','解析',2)",
            arrayOf(qid.toString())
        )
        val steps = (1..100).map { i ->
            LessonStep(
                stepId = "s$i", type = LessonStepType.FREE, title = "步骤$i",
                text = "第 $i 步讲解内容。".repeat(20), isKeyPoint = i % 10 == 0
            )
        }
        db.upsertLessonScript(LessonScript(questionId = qid, contentVersion = "", steps = steps))
        db.writableDatabase.execSQL(
            "DELETE FROM lesson_states WHERE session_key=?", arrayOf("standalone:$qid")
        )
        val instrumentation = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation()
        instrumentation.startActivitySync(
            android.content.Intent(ctx, com.lytree.qbank.ui.LessonPlayerActivity::class.java)
                .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(com.lytree.qbank.ui.LessonPlayerActivity.EXTRA_QUESTION_ID, qid)
                .putExtra(com.lytree.qbank.ui.LessonPlayerActivity.EXTRA_ALLOW_ANSWERS, true)
        )
        val activity = UiTestSync.awaitActivity(com.lytree.qbank.ui.LessonPlayerActivity::class.java, "百步讲解已获得焦点") { it.intent.getLongExtra(com.lytree.qbank.ui.LessonPlayerActivity.EXTRA_QUESTION_ID, -1L) == qid }
        UiTestSync.text(androidx.test.uiautomator.UiSelector().resourceId("${UiTestSync.targetPackage}:id/tvStepPosition"), "1/100")
        val next = activity.findViewById<android.widget.Button>(R.id.btnNext)
        val position = activity.findViewById<android.widget.TextView>(R.id.tvStepPosition)
        val times = LongArray(60)
        for (sample in 0 until 70) {
            val target = sample + 2
            val elapsed = measureLessonSwitch(activity, position, target) { next.performClick() }
            if (sample >= 10) times[sample - 10] = elapsed
        }
        val sorted = times.sortedArray()
        val p95 = sorted[(sorted.size * 0.95).toInt().coerceAtMost(sorted.lastIndex)]
        android.util.Log.i(
            "LessonPerf",
            "device=${android.os.Build.MODEL} android=${android.os.Build.VERSION.RELEASE} steps=100 samples=60 p50=${sorted[30]}ms p95=${p95}ms max=${sorted.last()}ms"
        )
        UiTestSync.main { activity.finish() }
        assertTrue("缓存后讲解切步 P95 应 ≤200ms，实际 ${p95}ms；max=${sorted.last()}ms", p95 <= 200)
    }

    private fun measureLessonSwitch(
        activity: android.app.Activity,
        position: android.widget.TextView,
        target: Int,
        click: () -> Unit
    ): Long {
        val start = System.nanoTime()
        val latch = java.util.concurrent.CountDownLatch(1)
        val checker = object : Runnable {
            override fun run() {
                if (position.text?.toString()?.startsWith("$target/100") == true) latch.countDown()
                else position.postOnAnimation(this)
            }
        }
        activity.runOnUiThread {
            click()
            position.postOnAnimation(checker)
        }
        val reached = latch.await(2, java.util.concurrent.TimeUnit.SECONDS)
        val elapsed = (System.nanoTime() - start) / 1_000_000
        val actual = UiTestSync.main { position.removeCallbacks(checker); position.text?.toString() }
        assertTrue("应到达第 $target/100 步，实际 $actual", reached && actual?.startsWith("$target/100") == true)
        return elapsed
    }

    private fun waitForPosition(device: androidx.test.uiautomator.UiDevice, index: Int) {
        val deadline = System.currentTimeMillis() + 2500
        while (System.currentTimeMillis() < deadline) {
            val text = device.findObject(
                androidx.test.uiautomator.UiSelector().resourceId("${UiTestSync.targetPackage}:id/tvStepPosition")
            ).text
            if (text?.startsWith("$index/100") == true) return
            Thread.sleep(16)
        }
        assertTrue("应到达第 $index/100 步", false)
    }

    private inline fun measureNano(block: () -> Unit): Long {
        val start = System.nanoTime()
        block()
        return System.nanoTime() - start
    }

    private fun percentile(values: LongArray): Long = values.sorted()[((values.size - 1) * 0.95).toInt()]
}
