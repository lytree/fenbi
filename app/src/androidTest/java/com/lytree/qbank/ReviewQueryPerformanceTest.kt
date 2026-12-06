package com.lytree.qbank

import android.content.ContentValues
import android.content.Context
import android.util.Log
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.db.QBankDb
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.ceil

/** TR-12.2：1000 题复习投影下，错题/到期查询 P95 ≤200ms，并记录设备与采样方法。 */
@RunWith(AndroidJUnit4::class)
class ReviewQueryPerformanceTest {
    private val ctx: Context = ApplicationProvider.getApplicationContext()
    private val db = QBankDb(ctx)
    private val base = 9_980_000_000L
    private val now = System.currentTimeMillis()

    @After
    fun clean() {
        val w = db.writableDatabase
        w.execSQL("DELETE FROM question_review_state WHERE question_gid LIKE 'perf-q-%'")
        w.execSQL("DELETE FROM questions WHERE gid LIKE 'perf-q-%'")
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun due_and_wrong_queries_p95_below_200ms() {
        val w = db.writableDatabase
        w.beginTransaction()
        try {
            for (i in 0 until 1000) {
                val gid = "perf-q-$i"
                w.insert("questions", null, ContentValues().apply {
                    put("id", base + i); put("gid", gid); put("type", "single")
                    put("stem", "性能题 $i"); put("answer", "A"); put("analysis", "")
                    put("subject", "资料分析"); put("score", 1)
                })
                w.insert("question_review_state", null, ContentValues().apply {
                    put("question_gid", gid)
                    put("box", 1)
                    put("due_at", now - 86_400_000L + i)
                    put("last_outcome", if (i % 2 == 0) "wrong" else "partial")
                    put("last_reviewed_at", now - 172_800_000L)
                    put("result_rev", 1)
                    put("mastered", 0)
                    put("suspended", 0)
                    put("updated_at", now)
                })
            }
            w.setTransactionSuccessful()
        } finally {
            w.endTransaction()
        }

        repeat(5) {
            db.dueReviewQuestionIds(now, 200)
            db.wrongQuestionIds(true, 500)
            db.reviewQuestionIds("due", 500)
        }
        val due = samples { db.dueReviewQuestionIds(now, 200) }
        val wrong = samples { db.wrongQuestionIds(true, 500) }
        val review = samples { db.reviewQuestionIds("due", 500) }
        val device = "${android.os.Build.MODEL} api=${android.os.Build.VERSION.SDK_INT}"
        Log.i(
            "ReviewPerf",
            "device=$device n=1000 iters=${due.size} due(p50=${p(due, 50)} p95=${p(due, 95)} max=${due.max()}) " +
                "wrong(p50=${p(wrong, 50)} p95=${p(wrong, 95)} max=${wrong.max()}) " +
                "review(p50=${p(review, 50)} p95=${p(review, 95)} max=${review.max()}) ms",
        )
        assertTrue("到期查询 P95 应 ≤200ms：${p(due, 95)}", p(due, 95) <= 200)
        assertTrue("错题查询 P95 应 ≤200ms：${p(wrong, 95)}", p(wrong, 95) <= 200)
        assertTrue("复习队列 P95 应 ≤200ms：${p(review, 95)}", p(review, 95) <= 200)
        // 采样次数与结果非空做一次抽查，防止只测空查询。
        assertTrue(due.size == 50 && wrong.size == 50 && review.size == 50)
        assertTrue(db.dueReviewQuestionIds(now, 200).isNotEmpty())
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
    }

    private fun samples(block: () -> List<Long>): List<Double> = (0 until 50).map {
        val t0 = System.nanoTime()
        block()
        (System.nanoTime() - t0) / 1_000_000.0
    }

    private fun p(values: List<Double>, percentile: Int): Long =
        values.sorted()[ceil(values.size * percentile / 100.0).toInt().coerceAtMost(values.size) - 1].toLong()
}
