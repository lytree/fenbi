package com.lytree.qbank

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.engine.Judge
import com.lytree.qbank.engine.Policy
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** First-round audit cases: exercise real Android JSON parsing and SQLite record persistence. */
@RunWith(AndroidJUnit4::class)
class AuditFirstRoundGradingTest {
    private val db = QBankDb(InstrumentationRegistry.getInstrumentation().targetContext)
    private val paperId = 9_996_710_001L
    private val multiId = paperId + 1
    private val essayId = paperId + 2

    @After
    fun cleanup() {
        val w = db.writableDatabase
        val records = w.rawQuery("SELECT id FROM records WHERE paper_id=?", arrayOf(paperId.toString())).use { c ->
            generateSequence { if (c.moveToNext()) c.getLong(0) else null }.toList()
        }
        records.forEach { db.deleteRecord(it) }
        w.delete("exam_progress", "paper_id=?", arrayOf(paperId.toString()))
        w.delete("paper_questions", "paper_id=?", arrayOf(paperId.toString()))
        w.delete("papers", "id=?", arrayOf(paperId.toString()))
        w.delete("questions", "id IN (?,?)", arrayOf(multiId.toString(), essayId.toString()))
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun multi_default_and_rubric_only_are_saved_with_correct_status() {
        val w = db.writableDatabase
        val now = System.currentTimeMillis()
        val rubric = """{"mode":"rubric","rubric":[{"id":"p1","text":"point","maxScore":10}]}"""
        w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,'Audit QA',?,0,'exam','XINGCE')", arrayOf(paperId, now))
        w.execSQL("INSERT INTO questions(id,type,stem,options,answer,score) VALUES(?,'multi','Audit QA multiple',?,'A,B',4)",
            arrayOf(multiId, """[{"key":"A","text":"QA A"},{"key":"B","text":"QA B"}]"""))
        w.execSQL("INSERT INTO questions(id,type,stem,answer,score,grading_json) VALUES(?,'subjective','Audit QA essay','',10,?)", arrayOf(essayId, rubric))
        w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,0),(?,?,1)", arrayOf(paperId, multiId, paperId, essayId))
        val multi = db.getQuestion(multiId)!!
        val essay = db.getQuestion(essayId)!!
        val a = Judge.judge(multi, "A")
        val b = Judge.judge(essay, "point")
        assertEquals(0.0, a.earned, 0.001)
        assertFalse(a.partial)
        assertEquals(2.0, Judge.judge(multi, "A", Policy(multiPartial = true)).earned, 0.001)
        assertTrue(Judge.hasStandard(essay))
        assertFalse(Judge.hasStandard(essay.copy(gradingJson = rubric.replace("10", "9"))))
        assertFalse(b.pending)
        assertTrue(b.pendingReview)
        assertNull(b.selfEarned)
        val draft = db.ensureDraftRecord(paperId, "exam", now)
        db.saveProgress(paperId, mapOf(multiId to "A", essayId to "point"), emptySet(), 9)
        val progress = db.getProgress(paperId)!!
        assertEquals("A", progress.answers[multiId])
        assertEquals("point", progress.answers[essayId])
        val record = ExamRecord(paperId = paperId, name = "Audit QA", mode = "exam",
            startedAt = now, submittedAt = now + 9000, durationSec = 9, totalCount = 2,
            answeredCount = 2, score = 0.0, fullScore = 14.0, status = QBankDb.STATUS_DONE)
        val rid = db.finishSubmission(paperId, draft, record, listOf(a, b))
        assertEquals(draft, rid)
        assertNull(db.getProgress(paperId))
        val done = db.getRecord(rid)!!
        assertEquals("pending_review", done.gradingStatus)
        val savedMulti = done.results.single { it.question.id == multiId }
        val savedEssay = done.results.single { it.question.id == essayId }
        assertEquals(0.0, savedMulti.earned, 0.001)
        assertFalse(savedMulti.partial)
        assertFalse(savedEssay.pending)
        assertTrue(savedEssay.pendingReview)
        assertNull(savedEssay.selfEarned)
    }
}
