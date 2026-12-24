package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.view.View
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import androidx.viewpager2.widget.ViewPager2
import com.lytree.qbank.data.db.DbWrites
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.layout.SplitPaneController
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Synthetic local paper only; exercise actual option taps, pager, and split controller. */
@RunWith(AndroidJUnit4::class)
class ExamAutoAdvanceUiTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(instrumentation)
    private val paperId = 9_987_820_001L
    private val first = paperId + 100L

    @Test fun completionAdvancesOrdinaryPagerAndListButNeverLeftRightSplit() {
        val db = QBankDb(context)
        val prefs = context.getSharedPreferences("exam_prefs", Context.MODE_PRIVATE)
        val previousAuto = prefs.all["auto_next"]
        val previousBrowse = prefs.all["multi_browse"]
        val previousTablet = prefs.all["tablet_split_seen"]
        var activity: ExamActivity? = null
        try {
            prefs.edit().remove("auto_next").putBoolean("multi_browse", false)
                .putBoolean("tablet_split_seen", true).commit()
            seed(db)
            val a = instrumentation.startActivitySync(Intent(context, ExamActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ExamActivity.EXTRA_PAPER_ID, paperId)
                .putExtra(ExamActivity.EXTRA_NEW_SESSION, true)) as ExamActivity
            activity = a
            waitUntil("new session visible") { field(a, "recordId") as Long > 0 && a.hasWindowFocus() }
            val record = field(a, "recordId") as Long
            click("甲一")
            waitUntil("single moved to judgment question") { field(a, "currentPos") == 1 }
            assertDraft(db, record, first, "A")
            click("甲二")
            waitUntil("judgment moved to multiple choice") { field(a, "currentPos") == 2 }
            assertDraft(db, record, first + 1, "A")
            click("甲三")
            Thread.sleep(750)
            assertEquals("multiselect remains editable", 2, field(a, "currentPos"))
            assertDraft(db, record, first + 2, "A")
            assertTrue("pager moved rather than only changing position",
                onUi { a.findViewById<ViewPager2>(R.id.pager).currentItem >= 2 })

            // Test both an intra-material move and crossing from a shared material page
            // to the following independent question in ordinary single-question browsing.
            onUi { method(a, "jumpTo", 3) }
            Thread.sleep(400)
            click("甲四")
            waitUntil("within material group next question") { field(a, "currentPos") == 4 }
            assertDraft(db, record, first + 3, "A")
            click("甲五")
            waitUntil("cross material group to independent question") { field(a, "currentPos") == 5 }
            assertDraft(db, record, first + 4, "A")

            onUi { method(a, "setBrowseMode", true); method(a, "jumpTo", 0) }
            Thread.sleep(500)
            click("乙一")
            waitUntil("ordinary list advances") { field(a, "currentPos") == 1 }
            assertDraft(db, record, first, "B")

            onUi { method(a, "jumpTo", 3) }
            Thread.sleep(500)
            val expand = device.findObject(UiSelector().resourceId("com.lytree.qbank:id/btnMaterialExpand").clickable(true))
            if (expand.waitForExists(3000)) expand.click()
            else {
                // This viewport can collapse the shared group affordance; use its exact controller entry.
                onUi {
                    val qs = field(a, "questions") as List<*>
                    val q = qs[3]!!
                    a.javaClass.getDeclaredMethod("showMaterialPopup", q.javaClass).apply { isAccessible = true }.invoke(a, q)
                }
            }
            waitUntil("left-right split visible") { onUi { a.findViewById<View>(R.id.splitBody).visibility == View.VISIBLE } }
            assertTrue("split contains multiple questions", (field(a, "splitPane") as SplitPaneController).groupSize >= 2)
            click("乙四")
            Thread.sleep(800)
            assertEquals("left-right split retains question after selection", 3, field(a, "currentPos"))
            assertDraft(db, record, first + 3, "B")
            assertTrue(onUi { a.findViewById<View>(R.id.splitBody).visibility == View.VISIBLE })
            onUi { (field(a, "splitPane") as SplitPaneController).showQuestion(4) }
            waitUntil("manual navigation in split remains available") { field(a, "currentPos") == 4 }
            click("乙五")
            Thread.sleep(800)
            assertEquals("last material item stays on same question", 4, field(a, "currentPos"))
            assertDraft(db, record, first + 4, "B")
            onUi { method(a, "closeSplit"); method(a, "setBrowseMode", false); method(a, "jumpTo", 5) }
            Thread.sleep(450)
            click("甲六")
            Thread.sleep(800)
            assertEquals("last question does not submit or move", 5, field(a, "currentPos"))
            assertEquals(false, field(a, "submitted"))
            assertDraft(db, record, first + 5, "A")
        } finally {
            activity?.let { onUi { it.finish() }; instrumentation.waitForIdleSync() }
            DbWrites.flush()
            val editor = prefs.edit()
            fun restore(key: String, value: Any?) {
                if (value is Boolean) editor.putBoolean(key, value) else editor.remove(key)
            }
            restore("auto_next", previousAuto); restore("multi_browse", previousBrowse)
            restore("tablet_split_seen", previousTablet); editor.commit()
            val ids = db.writableDatabase.rawQuery("SELECT id FROM records WHERE paper_id=?", arrayOf(paperId.toString())).use { c ->
                generateSequence { if (c.moveToNext()) c.getLong(0) else null }.toList()
            }
            ids.forEach { db.deleteRecord(it) }
            db.writableDatabase.delete("exam_progress", "paper_id=?", arrayOf(paperId.toString()))
            db.writableDatabase.delete("paper_questions", "paper_id=?", arrayOf(paperId.toString()))
            db.writableDatabase.delete("papers", "id=?", arrayOf(paperId.toString()))
            db.writableDatabase.delete("questions", "id BETWEEN ? AND ?", arrayOf(first.toString(), (first + 5).toString()))
            db.close()
        }
    }

    private fun seed(db: QBankDb) {
        val w = db.writableDatabase
        w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,'自动翻题隔离测试卷',?,0,'exam','GENERAL')", arrayOf(paperId, System.currentTimeMillis()))
        val numbers = listOf("一","二","三","四","五","六")
        for ((index, number) in numbers.withIndex()) {
            val qid = first + index
            val type = when (index) { 1 -> "judge"; 2 -> "multi"; else -> "single" }
            val options = """[{"key":"A","text":"甲$number"},{"key":"B","text":"乙$number"}]"""
            val material = if (index in 3..4) "隔离测试共同材料" else ""
            w.execSQL("INSERT INTO questions(id,type,stem,material,options,answer,analysis,score) VALUES(?,?,?,?,?,'A','解析',1)",
                arrayOf(qid, type, "测试第${number}题", material, options))
            w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,?)", arrayOf(paperId, qid, index))
        }
    }

    private fun click(text: String) {
        val node = device.findObject(UiSelector().text(text))
        assertTrue("option visible: $text", node.waitForExists(7000))
        node.click()
    }

    private fun assertDraft(db: QBankDb, record: Long, question: Long, expected: String) {
        waitUntil("draft $question saved") {
            db.writableDatabase.rawQuery("SELECT user_answer FROM draft_answers WHERE record_id=? AND question_id=?",
                arrayOf(record.toString(), question.toString())).use { c -> c.moveToFirst() && c.getString(0) == expected }
        }
    }

    private fun field(a: ExamActivity, name: String): Any? =
        a.javaClass.getDeclaredField(name).apply { isAccessible = true }.get(a)

    private fun method(a: ExamActivity, name: String, value: Any? = null) {
        val arg = when (value) { is Boolean -> Boolean::class.javaPrimitiveType; is Int -> Int::class.javaPrimitiveType; else -> null }
        if (arg == null) a.javaClass.getDeclaredMethod(name).apply { isAccessible = true }.invoke(a)
        else a.javaClass.getDeclaredMethod(name, arg).apply { isAccessible = true }.invoke(a, value)
    }

    private fun <T> onUi(block: () -> T): T {
        var result: T? = null
        instrumentation.runOnMainSync { result = block() }
        @Suppress("UNCHECKED_CAST")
        return result as T
    }

    private fun waitUntil(label: String, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 12_000
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return
            Thread.sleep(100)
        }
        assertTrue(label, condition())
    }
}
