package com.lytree.qbank

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import org.robolectric.RuntimeEnvironment
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.study.StudyRecordFilter
import com.lytree.qbank.ui.study.studyDaySummaries
import com.lytree.qbank.ui.study.studyPendingGradingCount
import com.lytree.qbank.ui.study.studyPendingGradingRecords
import com.lytree.qbank.ui.study.studyRecordCount
import com.lytree.qbank.ui.study.studyRecords
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File
import java.time.LocalDate
import java.time.ZoneId

@RunWith(RobolectricTestRunner::class)
class StudyCenterQueriesTest {
    private val context = RuntimeEnvironment.getApplication()
    private lateinit var db: QBankDb
    private lateinit var database: SQLiteDatabase
    private lateinit var dir: File

    @Before
    fun setUp() {
        dir = File(context.cacheDir, "study-queries-${System.nanoTime()}").apply { mkdirs() }
        db = QBankDb(context)
        database = db.writableDatabase
        database.execSQL("DELETE FROM record_answers")
        database.execSQL("DELETE FROM records")
    }

    @After
    fun tearDown() {
        db.close()
        dir.deleteRecursively()
    }

    @Test
    fun pending_grading_excludes_ongoing_and_includes_pending_answer_or_record() {
        insertRecord(1, "done", 100, gradingStatus = "done")
        insertRecord(2, "done", 200, gradingStatus = "pending_review")
        insertRecord(3, "ongoing", 0, gradingStatus = "pending_review")
        insertRecord(4, "done", 300, gradingStatus = "done")
        insertAnswer(1, pending = 0, pendingReview = 0)
        insertAnswer(4, pending = 1, pendingReview = 0)

        assertEquals(2, db.studyPendingGradingCount())
        assertEquals(listOf(4L, 2L), db.studyPendingGradingRecords(10, 0).map { it.id })
        assertEquals(listOf(2L), db.studyPendingGradingRecords(1, 1).map { it.id })
    }

    @Test
    fun record_filters_use_paper_and_start_time_and_pages_by_record_id() {
        insertRecord(10, "done", 1_000, gradingStatus = "done", paperId = 7)
        insertRecord(11, "done", 2_000, gradingStatus = "done", paperId = 7)
        insertRecord(12, "done", 3_000, gradingStatus = "done", paperId = 8)

        assertEquals(3, db.studyRecordCount(StudyRecordFilter()))
        assertEquals(2, db.studyRecordCount(StudyRecordFilter(paperId = 7)))
        assertEquals(2, db.studyRecordCount(StudyRecordFilter(since = 2_000)))
        assertEquals(
            listOf(11L, 10L),
            db.studyRecords(StudyRecordFilter(paperId = 7), 1, 0).map { it.id } +
                db.studyRecords(StudyRecordFilter(paperId = 7), 1, 1).map { it.id },
        )
        assertEquals(
            listOf(12L),
            db.studyRecords(StudyRecordFilter(paperId = 8, since = 2_500), 10, 0).map { it.id },
        )
    }

    @Test
    fun today_accuracy_excludes_drafts_and_pending_answers_but_keeps_practice_count() {
        val now = System.currentTimeMillis()
        insertRecord(20, "done", now, gradingStatus = "done")
        insertRecord(21, "ongoing", 0, gradingStatus = "", startedAt = now)
        insertRecord(22, "done", now, gradingStatus = "pending_review")
        insertAnswer(20, pending = 0, pendingReview = 0, answer = "A", correct = 1)
        insertAnswer(22, pending = 1, pendingReview = 1, answer = "主观题")
        database.insertOrThrow("draft_answers", null, ContentValues().apply {
            put("record_id", 21)
            put("question_id", 121)
            put("user_answer", "B")
        })

        val overview = db.studyOverview()
        assertEquals(3, overview.todayAnswered)
        assertEquals(1, overview.todayGraded)
        assertEquals(1, overview.todayCorrect)
    }

    @Test
    fun day_summaries_group_by_local_date_and_count_drafts_as_answered() {
        val zone = ZoneId.systemDefault()
        val day = LocalDate.now().minusDays(3)
        val start = day.atStartOfDay(zone).toInstant().toEpochMilli()
        insertRecord(30, "done", start + 3_600_000, gradingStatus = "done")
        insertRecord(31, "ongoing", 0, gradingStatus = "", startedAt = start + 7_200_000)
        insertAnswer(30, pending = 0, pendingReview = 0, answer = "A", correct = 1)
        database.insertOrThrow("draft_answers", null, ContentValues().apply {
            put("record_id", 31)
            put("question_id", 131)
            put("user_answer", "B")
        })

        val summary = db.studyDaySummaries().first { it.date == day }
        assertEquals(2, summary.sessions)
        assertEquals(1, summary.doneSessions)
        assertEquals(2, summary.answered)
        assertEquals(1, summary.graded)
        assertEquals(1, summary.correct)
        assertEquals(100, summary.accuracy)

        // until 卡住当天 24 点：学习中心「只看今天」靠它把明天开始的场次挡在外面
        assertEquals(2, db.studyRecordCount(StudyRecordFilter(since = start, until = start + 86_400_000)))
        assertEquals(0, db.studyRecordCount(StudyRecordFilter(since = 0, until = start)))
    }

    private fun insertRecord(
        id: Long,
        status: String,
        submittedAt: Long,
        gradingStatus: String,
        paperId: Long = 1,
        startedAt: Long = submittedAt,
    ) {
        database.insertOrThrow("records", null, ContentValues().apply {
            put("id", id)
            put("paper_id", paperId)
            put("name", "记录 $id")
            put("scope", "")
            put("mode", "practice")
            put("status", status)
            put("started_at", startedAt)
            put("submitted_at", submittedAt)
            put("last_saved_at", submittedAt)
            put("total_count", 1)
            put("answered_count", if (status == "done") 1 else 0)
            put("score", 0.0)
            put("grading_status", gradingStatus)
        })
    }

    private fun insertAnswer(
        recordId: Long,
        pending: Int,
        pendingReview: Int,
        answer: String = "A",
        correct: Int = 0,
    ) {
        database.insertOrThrow("record_answers", null, ContentValues().apply {
            put("record_id", recordId)
            put("question_id", 100 + recordId)
            put("user_answer", answer)
            put("correct", correct)
            put("pending", pending)
            put("pending_review", pendingReview)
        })
    }
}
