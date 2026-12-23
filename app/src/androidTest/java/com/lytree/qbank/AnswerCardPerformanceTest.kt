package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import androidx.lifecycle.Lifecycle
import androidx.recyclerview.widget.RecyclerView
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.db.DbWrites
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.ExamActivity
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class AnswerCardPerformanceTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val paperId = 9_993_889_001L
    private val firstQuestionId = 9_993_889_100L
    private val count = 128
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    @After
    fun cleanup() {
        DbWrites.flush()
        val db = QBankDb(context)
        val w = db.writableDatabase
        val ids = w.rawQuery("SELECT id FROM records WHERE paper_id=?", arrayOf(paperId.toString())).use { c ->
            generateSequence { if (c.moveToNext()) c.getLong(0) else null }.toList()
        }
        ids.forEach { db.deleteRecord(it) }
        w.execSQL("DELETE FROM exam_progress WHERE paper_id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM paper_questions WHERE paper_id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM papers WHERE id=?", arrayOf(paperId.toString()))
        w.execSQL("DELETE FROM questions WHERE id BETWEEN ? AND ?", arrayOf(firstQuestionId.toString(), (firstQuestionId + count - 1).toString()))
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun opensWithoutPausingExamOrWaitingForDbWritesAndReusesGrid() {
        val db = QBankDb(context)
        val w = db.writableDatabase
        w.beginTransaction()
        try {
            w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?, '答题卡性能验收', ?,0,'exam','XINGCE')", arrayOf(paperId, System.currentTimeMillis()))
            repeat(count) { i ->
                val q = firstQuestionId + i
                w.execSQL("INSERT INTO questions(id,type,stem,options,answer,analysis,score,subject) VALUES(?,'single',?,?, 'A','解析',1,'言语理解')", arrayOf(q, "合成题 ${i + 1}", """[{"key":"A","text":"甲"},{"key":"B","text":"乙"}]"""))
                w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,?)", arrayOf(paperId, q, i))
            }
            w.setTransactionSuccessful()
        } finally { w.endTransaction(); db.close() }
        ActivityScenario.launch<ExamActivity>(Intent(context, ExamActivity::class.java).putExtra(ExamActivity.EXTRA_PAPER_ID, paperId)).use { scenario ->
            var ready = false
            val deadline = SystemClock.elapsedRealtime() + 15_000
            while (!ready && SystemClock.elapsedRealtime() < deadline) {
                scenario.onActivity { a ->
                    ready = ExamActivity::class.java.getDeclaredField("recordId").apply { isAccessible = true }.getLong(a) > 0
                }
                if (!ready) Thread.sleep(100)
            }
            assertTrue("exam loaded", ready)
            instrumentation.waitForIdleSync()
            val started = CountDownLatch(1)
            val release = CountDownLatch(1)
            val firstFrame = CountDownLatch(1)
            var coldMs = 0L
            var warmMs = 0L
            var warmOpenedAt = 0L
            var warmDrawAt = 0L
            val warmFrame = CountDownLatch(1)
            var firstDrawAt = 0L
            var openedAt = 0L
            var grid: RecyclerView? = null
            DbWrites.submit { started.countDown(); release.await(3, TimeUnit.SECONDS) }
            assertTrue("writer queued", started.await(3, TimeUnit.SECONDS))
            try {
                scenario.onActivity { a ->
                    openedAt = SystemClock.elapsedRealtime()
                    a.findViewById<View>(R.id.btnCard).performClick()
                    coldMs = SystemClock.elapsedRealtime() - openedAt
                    assertEquals(Lifecycle.State.RESUMED, a.lifecycle.currentState)
                    val parent = a.findViewById<ViewGroup>(android.R.id.content)
                    val overlay = parent.getChildAt(parent.childCount - 1)
                    assertTrue(overlay.isShown)
                    grid = overlay.findViewById(R.id.list)
                    assertTrue(grid!!.adapter!!.itemCount >= count)
                    overlay.viewTreeObserver.addOnPreDrawListener(object : android.view.ViewTreeObserver.OnPreDrawListener {
                        override fun onPreDraw(): Boolean {
                            overlay.viewTreeObserver.removeOnPreDrawListener(this)
                            firstDrawAt = SystemClock.elapsedRealtime()
                            firstFrame.countDown()
                            return true
                        }
                    })
                }
                assertTrue("card first frame while writer is still blocked", firstFrame.await(2, TimeUnit.SECONDS))
            } finally { release.countDown() }
            scenario.onActivity { a ->
                a.onBackPressedDispatcher.onBackPressed()
                assertFalse(grid!!.isShown)
                warmOpenedAt = SystemClock.elapsedRealtime()
                a.findViewById<View>(R.id.btnCard).performClick()
                warmMs = SystemClock.elapsedRealtime() - warmOpenedAt
                val parent = a.findViewById<ViewGroup>(android.R.id.content)
                val overlay = parent.getChildAt(parent.childCount - 1)
                assertSame(grid, overlay.findViewById<RecyclerView>(R.id.list))
                overlay.viewTreeObserver.addOnPreDrawListener(object : android.view.ViewTreeObserver.OnPreDrawListener {
                    override fun onPreDraw(): Boolean {
                        overlay.viewTreeObserver.removeOnPreDrawListener(this)
                        warmDrawAt = SystemClock.elapsedRealtime()
                        warmFrame.countDown()
                        return true
                    }
                })
            }
            assertTrue("warm card draws", warmFrame.await(2, TimeUnit.SECONDS))
            instrumentation.waitForIdleSync()
            scenario.onActivity { a ->
                val row = grid!!.findViewHolderForAdapterPosition(2)
                assertNotNull("second question cell is visible", row)
                row!!.itemView.performClick()
                assertFalse(grid!!.isShown)
            }
            instrumentation.waitForIdleSync()
            scenario.onActivity { a ->
                assertEquals(1, ExamActivity::class.java.getDeclaredField("currentPos").apply { isAccessible = true }.getInt(a))
            }
            var recordId = 0L
            var savedQuestionId = 0L
            scenario.onActivity { a ->
                recordId = ExamActivity::class.java.getDeclaredField("recordId").apply { isAccessible = true }.getLong(a)
                @Suppress("UNCHECKED_CAST")
                val questions = ExamActivity::class.java.getDeclaredField("questions").apply { isAccessible = true }.get(a) as List<com.lytree.qbank.data.model.Question>
                @Suppress("UNCHECKED_CAST")
                val answers = ExamActivity::class.java.getDeclaredField("answers").apply { isAccessible = true }.get(a) as MutableMap<Long, String>
                val question = questions[1]
                savedQuestionId = question.id
                answers[question.id] = "B"
                ExamActivity::class.java.getDeclaredMethod("onAnswered", com.lytree.qbank.data.model.Question::class.java).apply { isAccessible = true }.invoke(a, question)
                assertEquals(Lifecycle.State.RESUMED, a.lifecycle.currentState)
            }
            val saveDeadline = SystemClock.elapsedRealtime() + 2500
            val checkDb = QBankDb(context)
            var saved = false
            while (!saved && SystemClock.elapsedRealtime() < saveDeadline) {
                saved = checkDb.loadDraftAnswers(recordId).any { it.questionId == savedQuestionId && it.userAnswer == "B" }
                if (!saved) Thread.sleep(25)
            }
            checkDb.close()
            assertTrue("answer saved before exiting exam", saved)
            android.util.Log.i("AnswerCardPerf", "count=$count coldBind=${coldMs}ms firstDraw=${firstDrawAt - openedAt}ms warmBind=${warmMs}ms warmDraw=${warmDrawAt - warmOpenedAt}ms")
            assertTrue("cold bind $coldMs ms", coldMs < 1000)
            assertTrue("warm bind $warmMs ms", warmMs < 400)
        }
    }
}