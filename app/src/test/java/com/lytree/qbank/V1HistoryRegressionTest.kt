package com.lytree.qbank

import android.database.sqlite.SQLiteConstraintException
import android.database.sqlite.SQLiteDatabase
import android.view.MotionEvent
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import com.lytree.qbank.data.db.DbWrites
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.ui.annotation.InkOverlay
import com.lytree.qbank.ui.study.StudyHeaderQuery
import org.json.JSONObject
import org.junit.After
import org.junit.Before
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Regression coverage for the Android CI failures. All SQLite data lives in the Robolectric sandbox. */
@RunWith(RobolectricTestRunner::class)
class V1HistoryRegressionTest {
    private val context = RuntimeEnvironment.getApplication()
    private lateinit var db: QBankDb

    @Before
    fun openDatabase() {
        // Each Robolectric test gets a new SQLite sandbox even when the SDK is shared.
        QBankDb.closeInstance()
        db = QBankDb.get(context)
    }

    @After
    fun closeDatabase() {
        DbWrites.flush()
        QBankDb.closeInstance()
    }

    @Test
    fun history_version_27_upgrades_to_29_without_losing_data() {
        assertEquals(33, QBankDb.DB_VERSION)
        SQLiteDatabase.create(null).use { legacy ->
            legacy.execSQL("CREATE TABLE papers(id INTEGER PRIMARY KEY, name TEXT)")
            legacy.execSQL("CREATE TABLE records(id INTEGER PRIMARY KEY, status TEXT)")
            legacy.execSQL("CREATE TABLE words(id INTEGER PRIMARY KEY, text TEXT)")
            legacy.execSQL("CREATE TABLE record_answers(record_id INTEGER, answer TEXT)")
            legacy.execSQL("CREATE TABLE record_inks(record_id INTEGER, strokes TEXT)")
            legacy.execSQL("CREATE TABLE questions(id INTEGER PRIMARY KEY, stem TEXT, answer TEXT)")
            legacy.execSQL("CREATE TABLE session_items(record_id INTEGER, question_id INTEGER)")
            legacy.execSQL("INSERT INTO papers VALUES(1,'paper')")
            legacy.execSQL("INSERT INTO records VALUES(10,'done')")
            legacy.execSQL("INSERT INTO words VALUES(1,'word')")
            legacy.execSQL("INSERT INTO record_answers VALUES(10,'A')")
            legacy.execSQL("INSERT INTO record_inks VALUES(10,'ink')")
            legacy.execSQL("INSERT INTO questions VALUES(2,'original','A')")
            legacy.execSQL("INSERT INTO session_items VALUES(10,2)")
            db.onUpgrade(legacy, 27, 29)
            db.onUpgrade(legacy, 27, 29)
            assertEquals("paper", single(legacy, "SELECT name FROM papers WHERE id=1"))
            assertNull(single(legacy, "SELECT sort_order FROM papers WHERE id=1"))
            assertEquals("ink", single(legacy, "SELECT strokes FROM record_inks WHERE deleted_at=0"))
            assertEquals("A", single(legacy, "SELECT answer FROM active_answers WHERE record_id=10"))
            assertEquals("word", single(legacy, "SELECT text FROM active_words WHERE id=1"))
            assertEquals("1", single(legacy, "SELECT COUNT(*) FROM session_questions"))
        }
    }

    @Test
    fun history_views_and_snapshot_trigger_preserve_original_questions() {
        SQLiteDatabase.create(null).use { legacy ->
            legacy.execSQL("CREATE TABLE records(id INTEGER PRIMARY KEY, status TEXT)")
            legacy.execSQL("CREATE TABLE record_answers(record_id INTEGER, answer TEXT)")
            legacy.execSQL("CREATE TABLE questions(id INTEGER PRIMARY KEY, stem TEXT, answer TEXT)")
            legacy.execSQL("CREATE TABLE session_items(record_id INTEGER, question_id INTEGER)")
            legacy.execSQL("INSERT INTO records VALUES(1,'done')")
            legacy.execSQL("INSERT INTO record_answers VALUES(1,'A')")
            legacy.execSQL("INSERT INTO questions VALUES(2,'original','A')")
            legacy.execSQL("INSERT INTO session_items VALUES(1,2)")
            db.onUpgrade(legacy, 28, 29)
            legacy.execSQL("UPDATE questions SET stem='edited', answer='B' WHERE id=2")
            legacy.execSQL("INSERT INTO session_items VALUES(1,2)")
            legacy.execSQL("INSERT INTO records(id,status) VALUES(3,'ongoing')")
            legacy.execSQL("INSERT INTO session_items VALUES(3,2)")
            assertEquals("original", single(legacy, "SELECT stem FROM session_questions WHERE record_id=1"))
            assertEquals("A", single(legacy, "SELECT answer FROM session_questions WHERE record_id=1"))
            assertEquals("edited", single(legacy, "SELECT stem FROM session_questions WHERE record_id=3"))
            legacy.execSQL("UPDATE records SET deleted_at=1234 WHERE id=1")
            assertEquals("0", single(legacy, "SELECT COUNT(*) FROM active_answers WHERE record_id=1"))
            assertEquals("1", single(legacy, "SELECT COUNT(*) FROM record_answers WHERE record_id=1"))
        }
    }

    @Test
    fun ink_soft_delete_hides_only_selected_target_and_redraw_revives_it() {
        val rid = db.ensureDraftRecord(-4001L,"exam",1000L)
        val q = QBankDb.INK_KIND_QUESTION
        val material = QBankDb.INK_KIND_MATERIAL
        db.setInk(rid,q,7L,"first")
        db.setInk(rid,material,7L,"material")
        db.setInk(rid,q,8L,"adjacent")
        db.deleteInk(rid,q,7L)
        assertNull(db.getInk(rid,q,7L))
        assertEquals("material",db.getInk(rid,material,7L))
        assertEquals("adjacent",db.getInk(rid,q,8L))
        assertEquals(2,db.listInkForRecord(rid).size)
        assertTrue(tombstone(rid,7L)>0)
        db.deleteInk(rid,q,7L)
        assertTrue(tombstone(rid,7L)>0)
        db.setInk(rid,q,7L,"redraw")
        assertEquals(0L,tombstone(rid,7L))
        assertEquals("redraw",db.getInk(rid,q,7L))
        assertEquals(3,db.listInkForRecord(rid).size)
    }

    @Test
    fun actual_overlay_undo_flush_removes_last_visible_stroke() {
        val rid = db.ensureDraftRecord(-4002L,"exam",1000L)
        val overlay = InkOverlay(context).apply {
            layout(0,0,1000,1000)
            anchorSource = { listOf(InkOverlay.Anchor(71L,0f,0f,1000f,1000f)) }
            recordId = rid
            writeMode = true
        }
        fun draw(x: Float) {
            for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE, MotionEvent.ACTION_UP)) {
                val point = if (action == MotionEvent.ACTION_DOWN) x else x+30f
                val e = MotionEvent.obtain(1,2,action,point,100f,0)
                try { assertTrue(overlay.onTouchEvent(e)) } finally { e.recycle() }
            }
        }
        draw(50f); draw(150f)
        overlay.undo(); overlay.flush(); DbWrites.flush()
        val ink = db.getInk(rid,QBankDb.INK_KIND_QUESTION,71L)
        assertNotNull(ink)
        assertEquals(1,JSONObject(ink!!).getJSONArray("s").length())
        overlay.undo(); overlay.flush(); DbWrites.flush()
        assertNull(db.getInk(rid,QBankDb.INK_KIND_QUESTION,71L))
        assertTrue(db.listInkForRecord(rid).isEmpty())
        assertTrue(tombstone(rid,71L)>0)
    }

    @Test
    fun header_query_does_not_touch_a_detached_fragment_on_io_thread() {
        val controller = Robolectric.buildActivity(FragmentActivity::class.java).setup()
        val activity = controller.get()
        val fragment = Fragment()
        activity.supportFragmentManager.beginTransaction().add(fragment,"snapshot").commitNow()
        val query = StudyHeaderQuery(db, fragment.resources.getBoolean(R.bool.review_tasks_enabled))
        activity.supportFragmentManager.beginTransaction().remove(fragment).commitNow()
        assertFalse(fragment.isAdded)
        controller.pause().stop().destroy()
        val executor = Executors.newSingleThreadExecutor()
        try {
            val header = executor.submit<com.lytree.qbank.ui.study.StudyHeaderData> { query.load() }.get(5, TimeUnit.SECONDS)
            assertEquals(db.studyOverview(),header.overview)
            assertEquals(0,header.pendingCount)
        } finally { executor.shutdownNow() }
    }

    @Test
    fun header_snapshot_honors_review_setting_without_changing_record_statistics() {
        val w = db.writableDatabase
        w.execSQL("INSERT INTO questions(id,type,stem,answer,gid) VALUES(6001,'single','question','A','regression-q')")
        w.execSQL("INSERT INTO question_review_state(question_gid,due_at) VALUES('regression-q',1)")
        val enabled = StudyHeaderQuery(db,true).load()
        val disabled = StudyHeaderQuery(db,false).load()
        assertEquals(1,enabled.dueCount)
        assertEquals(0,disabled.dueCount)
        assertEquals(enabled.overview,disabled.overview)
        assertEquals(enabled.pendingCount,disabled.pendingCount)
    }

    @Test
    fun submission_two_failures_preserve_draft_other_scope_and_question_time_then_retry_once() {
        val paper = -4003L
        val scope = "retry"
        val q = Question(id=61L,type=QuestionType.SINGLE,answer="A",score=1.0)
        val rid = db.ensureDraftRecord(paper,"exam",1000L,scope=scope)
        db.saveProgress(paper,mapOf(61L to "A"),setOf(61L),42,scope=scope)
        db.saveProgress(paper,mapOf(62L to "B"),emptySet(),12,scope="other")
        db.addQuestionTime(rid,61L,17)
        val done = ExamRecord(paperId=paper,name="regression",scope=scope,startedAt=1000L,submittedAt=2000L,durationSec=42,status=QBankDb.STATUS_DONE)
        val result = AnswerResult(q,"A",1.0,1.0,true,false)
        val sqlite = db.writableDatabase
        sqlite.execSQL("CREATE TRIGGER regression_fail BEFORE INSERT ON record_answers WHEN NEW.record_id=" + rid + " BEGIN SELECT RAISE(ABORT,'failure'); END")
        try {
            repeat(2) {
                assertThrows(SQLiteConstraintException::class.java) { db.finishSubmission(paper,rid,done,listOf(result),scope) }
                assertEquals(QBankDb.STATUS_ONGOING,db.getRecord(rid)!!.status)
                assertEquals("A",db.getProgress(paper,scope)!!.answers[61L])
                assertEquals("B",db.getProgress(paper,"other")!!.answers[62L])
                assertEquals(17,db.getQuestionTimes(rid)[61L])
                assertEquals("0",single(sqlite,"SELECT COUNT(*) FROM record_answers WHERE record_id="+rid))
            }
        } finally { sqlite.execSQL("DROP TRIGGER IF EXISTS regression_fail") }
        assertEquals(rid,db.finishSubmission(paper,rid,done,listOf(result),scope))
        assertEquals(QBankDb.STATUS_DONE,db.getRecord(rid)!!.status)
        assertNull(db.getProgress(paper,scope))
        assertEquals("B",db.getProgress(paper,"other")!!.answers[62L])
        assertEquals(17,db.getQuestionTimes(rid)[61L])
        assertEquals(rid,db.finishSubmission(paper,rid,done.copy(durationSec=99),emptyList(),scope))
        assertEquals("1",single(sqlite,"SELECT COUNT(*) FROM record_answers WHERE record_id="+rid))
        assertEquals(42,db.getRecord(rid)!!.durationSec)
    }

    private fun tombstone(rid: Long,qid: Long):Long =
        db.readableDatabase.rawQuery("SELECT deleted_at FROM record_inks WHERE record_id=? AND kind=? AND target_id=?",
            arrayOf(rid.toString(),QBankDb.INK_KIND_QUESTION,qid.toString())).use { c -> assertTrue(c.moveToFirst());c.getLong(0) }

    private fun single(sqlite:SQLiteDatabase,sql:String):String? =
        sqlite.rawQuery(sql,null).use { c -> assertTrue(sql,c.moveToFirst());c.getString(0) }
}
