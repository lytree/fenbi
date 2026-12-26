package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.ExamActivity
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * 答题页公式渲染：题干 / 选项 / 解析都必须是原生 TextView，禁止出现 WebView。
 */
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
    fun exam_stem_option_and_analysis_use_native_formula_text() {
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
        // recordId is assigned before the UI pager finishes its asynchronous initialization.
        // Wait on the main thread for both the real record AND the adapter before invoking refreshCards.
        assertTrue("exam record and adapter must be initialized", waitUntil(15_000) {
            var ready = false
            instrumentation.runOnMainSync {
                ready = ((field(activity, "recordId") as? Long)?.let { it > 0 } == true) && field(activity, "adapter") != null
            }
            ready
        })
        instrumentation.runOnMainSync {
            ExamActivity::class.java.getDeclaredField("reciteMode").apply { isAccessible = true }
                .setBoolean(activity, true)
            ExamActivity::class.java.getDeclaredMethod("refreshCards").apply { isAccessible = true }
                .invoke(activity)
        }
        instrumentation.runOnMainSync {
            activity.findViewById<androidx.core.widget.NestedScrollView>(R.id.pageScroll)
                ?.fullScroll(View.FOCUS_DOWN)
        }

        val textViews = ArrayList<TextView>()
        instrumentation.runOnMainSync {
            listOf(R.id.stemRich, R.id.optionsBox, R.id.analysisRichContainer).forEach { id ->
                val container = activity.findViewById<ViewGroup>(id) ?: return@forEach
                assertFalse("视图树里不应出现 WebView：$id", containsWebView(container))
                textViews += collectTextViews(container)
            }
        }

        assertTrue(
            "题干、选项、解析应各自生成原生公式 Span（RaTeX）",
            waitUntil(8_000) { textViews.sumOf { replacementSpanCount(it) } >= 3 }
        )
        activity.finish()
    }

    private fun replacementSpanCount(tv: TextView): Int {
        var count = 0
        instrumentation.runOnMainSync {
            val text = tv.text
            if (text is android.text.Spanned) {
                count = text.getSpans(
                    0, text.length, android.text.style.ReplacementSpan::class.java
                ).size
            }
        }
        return count
    }

    private fun collectTextViews(group: ViewGroup): List<TextView> {
        val result = ArrayList<TextView>()
        fun walk(view: View) {
            if (view is TextView) result += view
            if (view is ViewGroup) {
                for (i in 0 until view.childCount) walk(view.getChildAt(i))
            }
        }
        walk(group)
        return result
    }

    private fun containsWebView(group: ViewGroup): Boolean {
        fun walk(view: View): Boolean {
            if (view is WebView) return true
            if (view is ViewGroup) {
                for (i in 0 until view.childCount) if (walk(view.getChildAt(i))) return true
            }
            return false
        }
        return walk(group)
    }

    private fun field(activity: ExamActivity, name: String): Any? =
        ExamActivity::class.java.getDeclaredField(name).apply { isAccessible = true }.get(activity)

    private fun waitUntil(timeoutMs: Long, condition: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return true
            Thread.sleep(100)
        }
        return condition()
    }
}
