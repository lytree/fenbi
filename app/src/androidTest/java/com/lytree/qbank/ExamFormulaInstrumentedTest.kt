package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.ExamActivity
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class ExamFormulaInstrumentedTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val paperId = 9_993_444_001L
    private val qid = 9_993_444_101L

    @After
    fun clean() {
        val db = QBankDb(ctx)
        val ids = db.writableDatabase.rawQuery(
            "SELECT id FROM records WHERE paper_id=?", arrayOf(paperId.toString())
        ).use { c -> generateSequence { if (c.moveToNext()) c.getLong(0) else null }.toList() }
        ids.forEach { db.deleteRecord(it) }
        val w = db.writableDatabase
        w.execSQL("DELETE FROM exam_progress WHERE paper_id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM paper_questions WHERE paper_id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM papers WHERE id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM questions WHERE id=?", arrayOf(qid.toString()))
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun exam_stem_option_and_analysis_render_offline_katex() {
        val db = QBankDb(ctx)
        val w = db.writableDatabase
        w.execSQL(
            "INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?, '公式临时卷', ?,0,'exam','MATH')",
            arrayOf(paperId, System.currentTimeMillis())
        )
        w.execSQL(
            """INSERT INTO questions(id,type,stem,material,options,answer,analysis,score,subject,response_json)
               VALUES(?,?,?,?,?,?,?,?,?,?)""",
            arrayOf(
                qid.toString(), "single",
                "已知 ${'$'}x_1=\\frac{1}{2}${'$'}，求结果。", "",
                """[{"key":"A","text":"${'$'}\\frac{1}{4}${'$'}"},{"key":"B","text":"B"},{"key":"C","text":"C"},{"key":"D","text":"D"}]""",
                "A",
                "求和解析：${'$'}\\sum_{i=1}^{n}i=\\frac{n(n+1)}{2}${'$'}",
                2, "数学", null
            )
        )
        w.execSQL(
            "INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,?)",
            arrayOf(paperId, qid, 0)
        )
        db.close()
        QBankDb.closeInstance()

        val activity = instrumentation.startActivitySync(
            Intent(ctx, ExamActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ExamActivity.EXTRA_PAPER_ID, paperId)
        ) as ExamActivity
        waitUntil(10_000) {
            (field(activity, "recordId") as? Long)?.let { it > 0 } == true
        }
        instrumentation.runOnMainSync {
            ExamActivity::class.java.getDeclaredField("reciteMode").apply { isAccessible = true }
                .setBoolean(activity, true)
            ExamActivity::class.java.getDeclaredMethod("refreshCards").apply { isAccessible = true }
                .invoke(activity)
        }
        instrumentation.runOnMainSync {
            activity.findViewById<androidx.core.widget.NestedScrollView>(R.id.pageScroll)
                ?.fullScroll(android.view.View.FOCUS_DOWN)
        }
        val webViews = waitForFormulaWebViews(activity)
        assertTrue(
            "题干、选项、解析应各有一个公式 WebView，实际 ${webViews.size}",
            webViews.size == 3
        )

        webViews.forEachIndexed { index, webView ->
            var result = "null"
            val deadline = System.currentTimeMillis() + 8000
            while (System.currentTimeMillis() < deadline && !result.contains("katex\\\":true")) {
                val latch = CountDownLatch(1)
                instrumentation.runOnMainSync {
                    webView.evaluateJavascript(
                        "JSON.stringify({katex:!!document.querySelector('.katex')," +
                            "overflow:document.body.scrollWidth<=document.documentElement.clientWidth+1})"
                    ) { value ->
                        result = value ?: "null"
                        latch.countDown()
                    }
                }
                latch.await(2, TimeUnit.SECONDS)
                if (!result.contains("katex\\\":true")) Thread.sleep(200)
            }
            assertTrue("公式 $index 应渲染 KaTeX：$result", result.contains("katex\\\":true"))
            assertTrue("公式 $index 不应横向溢出：$result", result.contains("overflow\\\":true"))
        }
        activity.finish()
    }

    private fun waitForFormulaWebViews(activity: ExamActivity): List<WebView> {
        val deadline = System.currentTimeMillis() + 12_000
        var found = emptyList<WebView>()
        while (System.currentTimeMillis() < deadline) {
            instrumentation.runOnMainSync {
                val all = ArrayList<WebView>()
                listOf(R.id.stemRich, R.id.optionsBox, R.id.analysisRichContainer).forEach { id ->
                    val container = activity.findViewById<android.view.ViewGroup>(id)
                    if (container != null) {
                        fun collect(view: android.view.View) {
                            if (view is WebView) all += view
                            if (view is android.view.ViewGroup) {
                                for (i in 0 until view.childCount) collect(view.getChildAt(i))
                            }
                        }
                        collect(container)
                    }
                }
                found = all
            }
            if (found.size == 3) return found
            Thread.sleep(200)
        }
        return found
    }

    private fun field(activity: ExamActivity, name: String): Any? =
        ExamActivity::class.java.getDeclaredField(name).apply { isAccessible = true }.get(activity)

    private fun waitUntil(timeoutMs: Long, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return
            Thread.sleep(100)
        }
        assertTrue("等待条件超时", condition())
    }
}
