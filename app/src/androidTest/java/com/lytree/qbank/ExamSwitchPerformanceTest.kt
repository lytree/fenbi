package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.os.Build
import java.util.Collections
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.ExamActivity
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ExamSwitchPerformanceTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val paperId = 9_993_333_001L
    private val firstQid = 9_993_333_100L
    private val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())

    @After
    fun clean() {
        val db = QBankDb(ctx)
        val ids = db.writableDatabase.rawQuery("SELECT id FROM records WHERE paper_id=?", arrayOf(paperId.toString())).use { c ->
            generateSequence { if (c.moveToNext()) c.getLong(0) else null }.toList()
        }
        ids.forEach { db.deleteRecord(it) }
        val w = db.writableDatabase
        w.execSQL("DELETE FROM exam_progress WHERE paper_id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM paper_questions WHERE paper_id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM papers WHERE id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM questions WHERE id BETWEEN ? AND ?", arrayOf(firstQid.toString(), (firstQid + 99).toString()))
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun hundred_question_pager_switch_p95_below_300ms() {
        val db = QBankDb(ctx)
        val w = db.writableDatabase
        w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?, '百题性能临时卷', ?,0,'exam','MATH')", arrayOf(paperId, System.currentTimeMillis()))
        val longMaterial = "资料分析长材料：".repeat(220)
        val image = "<img src=\"asset://samples/资料分析折线图.png\" />"
        val longAnswer = "特殊字符答案;\u001f与换行\n".repeat(260)
        for (i in 0 until 100) {
            val qid = firstQid + i
            val subjective = i == 0
            val withMaterial = i > 0 && i % 10 == 0
            w.execSQL(
                """INSERT INTO questions(id,type,stem,material,options,answer,analysis,score,subject,response_json)
                   VALUES(?,?,?,?,?,?,?,?,?,?)""",
                arrayOf(
                    qid.toString(), if (subjective) "subjective" else "single",
                    if (subjective) "性能题$i 5000字主观题" else "性能题$i",
                    if (withMaterial) longMaterial + image else "",
                    if (subjective) null else """[{"key":"A","text":"A"},{"key":"B","text":"B"},{"key":"C","text":"C"},{"key":"D","text":"D"}]""",
                    if (subjective) "参考答案与评分要点" else "A", "解析", 2, "数学",
                    if (subjective) """{"version":1,"kind":"text","inputModes":["text"],"maxChars":10000}""" else null
                )
            )
            w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,?)", arrayOf(paperId, qid, i))
        }
        // 预置 5000 字答案，测量的是长答案绑定和切题，而不是首次输入。
        db.saveProgress(paperId, mapOf(firstQid to longAnswer), emptySet(), 0)
        val activity = InstrumentationRegistry.getInstrumentation().startActivitySync(
            Intent(ctx, ExamActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ExamActivity.EXTRA_PAPER_ID, paperId)
        ) as ExamActivity
        waitUntil(10_000) { field(activity, "recordId") as Long > 0 }
        val recordId = field(activity, "recordId") as Long
        activity.runOnUiThread {
            ExamActivity::class.java.getDeclaredMethod("setBrowseMode", Boolean::class.javaPrimitiveType).apply {
                isAccessible = true; invoke(activity, false)
            }
        }
        Thread.sleep(800)
        // 全量套件中前一用例可能留下备份/解压 IO；等系统静下来再采样，避免把外部负载算进切题耗时。
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        Thread.sleep(3000)
        val adapter = field(activity, "pagerAdapter")!!
        val pageMethod = adapter.javaClass.getDeclaredMethod("pageOfQuestion", Int::class.javaPrimitiveType).apply { isAccessible = true }
        val pager = activity.findViewById<androidx.viewpager2.widget.ViewPager2>(R.id.pager)
        val strictViolations = Collections.synchronizedList(ArrayList<String>())
        val previousPolicy = android.os.StrictMode.getThreadPolicy()
        android.os.StrictMode.setThreadPolicy(
            android.os.StrictMode.ThreadPolicy.Builder()
                .detectDiskReads().detectDiskWrites()
                .penaltyListener({ command -> command.run() }) { violation ->
                    strictViolations += violation.stackTraceToString()
                }.build()
        )
        val times = LongArray(60)
        // 前 20 次预热；随后在 100 题中隔题采样 60 次，避免只测同一页缓存。
        for (sample in 0 until 80) {
            val index = if (sample < 20) sample + 1 else 20 + (sample - 20) * 79 / 59
            val page = pageMethod.invoke(adapter, index) as Int
            val elapsed = measureSwitch(activity, pager, "性能题$index") {
                pager.setCurrentItem(page, false)
            }
            if (sample >= 20) times[sample - 20] = elapsed
        }
        val sorted = times.sortedArray()
        val p95 = sorted[(sorted.size * 0.95).toInt().coerceAtMost(sorted.lastIndex)]
        android.os.StrictMode.setThreadPolicy(previousPolicy)
        android.util.Log.i("ExamPerf", "device=${Build.MODEL} android=${Build.VERSION.RELEASE} questions=100 samples=60 p50=${sorted[30]}ms p95=${p95}ms max=${sorted.last()}ms strictViolations=${strictViolations.size}")
        com.lytree.qbank.engine.ExamOrder.clearPosition(ctx, paperId, "", recordId)
        activity.finish()
        assertTrue("百题卷已载入后的切题 P95 应 ≤300ms，实际 ${p95}ms；max=${sorted.last()}ms", p95 <= 300)
        assertTrue(
            "切题阶段不得在主线程读写磁盘，前三条：\n" + strictViolations.take(3).joinToString("\n\n"),
            strictViolations.isEmpty()
        )
    }

    private fun measureSwitch(
        activity: ExamActivity,
        pager: androidx.viewpager2.widget.ViewPager2,
        expectedStem: String,
        switch: () -> Unit
    ): Long {
        val start = System.nanoTime()
        val latch = java.util.concurrent.CountDownLatch(1)
        val found = booleanArrayOf(false)
        val checker = object : Runnable {
            override fun run() {
                if (containsText(pager, expectedStem)) {
                    found[0] = true
                    latch.countDown()
                } else {
                    pager.postOnAnimation(this)
                }
            }
        }
        activity.runOnUiThread {
            switch()
            pager.postOnAnimation(checker)
        }
        latch.await(2, java.util.concurrent.TimeUnit.SECONDS)
        activity.runOnUiThread { pager.removeCallbacks(checker) }
        val elapsed = (System.nanoTime() - start) / 1_000_000
        assertTrue("切题后未找到 $expectedStem", found[0])
        return elapsed
    }

    private fun containsText(view: android.view.View, text: String): Boolean {
        if (view is android.widget.TextView && view.text?.toString()?.contains(text) == true) return true
        if (view is android.view.ViewGroup) {
            for (i in 0 until view.childCount) if (containsText(view.getChildAt(i), text)) return true
        }
        return false
    }

    private fun field(activity: ExamActivity, name: String): Any? {
        val f = ExamActivity::class.java.getDeclaredField(name)
        f.isAccessible = true
        return f.get(activity)
    }

    private fun waitUntil(timeout: Long, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeout
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return
            Thread.sleep(100)
        }
        assertTrue("等待初始化超时", condition())
    }
}
