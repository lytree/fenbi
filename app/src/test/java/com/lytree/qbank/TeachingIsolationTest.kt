package com.lytree.qbank

import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.SessionItemSpec
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import android.database.sqlite.SQLiteDatabase

@RunWith(RobolectricTestRunner::class)
class TeachingIsolationTest {
    @Test fun studentSwitchKeepsDraftAndOutboxSeparate() {
        val helper = QBankDb(RuntimeEnvironment.getApplication())
        try {
            val db=helper.writableDatabase
            db.execSQL("INSERT INTO papers(id,name) VALUES(901,'Shared Exam')")
            db.execSQL("INSERT INTO questions(id,type,stem,answer) VALUES(902,'single','Test','A')")
            helper.activateRecordOwner("student-a")
            val a=helper.createSession(901,"session-same","practice","paper",items=listOf(SessionItemSpec(902)))
            helper.saveProgress(901,mapOf(902L to "A"),emptySet(),8)
            assertTrue(helper.saveDraftAnswer(a,902,"""{"text":"A"}""",clientUpdatedAt=1))
            assertTrue(helper.pendingChanges(200,listOf("record","record_item","draft_answer"),"student-a").isNotEmpty())
            helper.activateRecordOwner("student-b")
            assertNull(helper.recordById(a)); assertNull(helper.getProgress(901)); assertTrue(helper.loadDraftAnswers(a).isEmpty())
            assertTrue(helper.pendingChanges(200,listOf("record","record_item","draft_answer"),"student-b").isEmpty())
            val b=helper.createSession(901,"session-same","practice","paper",items=listOf(SessionItemSpec(902)))
            assertNotEquals(a,b)
            helper.saveProgress(901,mapOf(902L to "B"),emptySet(),4)
            helper.activateRecordOwner("student-a")
            assertEquals("A",helper.getProgress(901)!!.answers[902L]); assertNull(helper.recordById(b))
            assertTrue(helper.pendingChanges(200,listOf("record","record_item","draft_answer"),"student-a").all{it.localId==a})
            helper.clearProgress(901)
            helper.activateRecordOwner("student-b")
            assertEquals("B",helper.getProgress(901)!!.answers[902L]); assertEquals(b,helper.listRecords().single().id)
        } finally { helper.close() }
    }

    @Test fun v29UpgradeKeepsLegacyRecordAndProgress() {
        val helper=QBankDb(RuntimeEnvironment.getApplication())
        SQLiteDatabase.create(null).use { db ->
            db.execSQL("CREATE TABLE records(id INTEGER PRIMARY KEY, deleted_at INTEGER DEFAULT 0, client_session_id TEXT DEFAULT '')")
            db.execSQL("CREATE TABLE record_answers(record_id INTEGER, question_id INTEGER, user_answer TEXT)")
            db.execSQL("CREATE TABLE change_log(id INTEGER PRIMARY KEY, entity TEXT, local_id INTEGER, pushed INTEGER)")
            db.execSQL("CREATE TABLE sync_state(key TEXT PRIMARY KEY,value TEXT)")
            db.execSQL("CREATE TABLE exam_progress(paper_id INTEGER,scope TEXT,answers TEXT,marked TEXT,elapsed_sec INTEGER,updated_at INTEGER,deleted_at INTEGER,PRIMARY KEY(paper_id,scope))")
            db.execSQL("INSERT INTO records VALUES(1,0,'legacy')")
            db.execSQL("INSERT INTO record_answers VALUES(1,2,'A')")
            db.execSQL("INSERT INTO exam_progress VALUES(1,'','2,A','',4,1,0)")
            helper.onUpgrade(db,29,30)
            db.rawQuery("SELECT owner_account_id,answers,elapsed_sec FROM exam_progress",null).use { c -> assertTrue(c.moveToFirst()); assertEquals("",c.getString(0));assertEquals("2,A",c.getString(1));assertEquals(4,c.getInt(2)) }
            db.rawQuery("SELECT owner_account_id FROM active_records WHERE id=1",null).use { c -> assertTrue(c.moveToFirst());assertEquals("",c.getString(0)) }
            db.rawQuery("SELECT user_answer FROM active_answers WHERE record_id=1",null).use { c -> assertTrue(c.moveToFirst());assertEquals("A",c.getString(0)) }
        }
        helper.close()
    }
    /** Real V2 v21 shape: base schema through v20 plus the V2 account-isolation columns, no V1 session schema. */
    @Test fun v2Schema21UpgradesBothAccountAndSessionData() {
        val helper=QBankDb(RuntimeEnvironment.getApplication())
        SQLiteDatabase.create(null).use { db ->
            fun schema(name:String) {
                QBankDb::class.java.getDeclaredMethod(name, SQLiteDatabase::class.java).apply { isAccessible=true }.invoke(helper,db)
            }
            schema("createPaperTables")
            db.execSQL("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT DEFAULT '')")
            db.execSQL("CREATE TABLE inks(question_id INTEGER PRIMARY KEY,strokes TEXT DEFAULT '')")
            db.execSQL("CREATE TABLE notes(question_id INTEGER PRIMARY KEY,note TEXT DEFAULT '')")
            for (method in listOf("createV3Tables","createV4Tables","createV7Tables","createV8Columns","createV10Tables","createV11Tables","createV13Tables","createV14Columns","createV15Columns","createV16Columns","createV17Schema","createV18Columns","createV19Schema","createV20SyncColumns")) schema(method)
            db.execSQL("ALTER TABLE records ADD COLUMN owner_account_id TEXT NOT NULL DEFAULT ''")
            db.execSQL("ALTER TABLE records ADD COLUMN teacher_comment TEXT NOT NULL DEFAULT ''")
            db.execSQL("ALTER TABLE records ADD COLUMN graded_at INTEGER NOT NULL DEFAULT 0")
            db.execSQL("ALTER TABLE records ADD COLUMN graded_by TEXT NOT NULL DEFAULT ''")
            db.execSQL("ALTER TABLE record_answers ADD COLUMN teacher_comment TEXT NOT NULL DEFAULT ''")
            db.execSQL("ALTER TABLE change_log ADD COLUMN account_id TEXT NOT NULL DEFAULT ''")
            db.execSQL("ALTER TABLE exam_progress RENAME TO exam_progress_pre_v21")
            db.execSQL("CREATE TABLE exam_progress(owner_account_id TEXT NOT NULL DEFAULT '',paper_id INTEGER NOT NULL,scope TEXT NOT NULL DEFAULT '',answers TEXT DEFAULT '',marked TEXT DEFAULT '',elapsed_sec INTEGER DEFAULT 0,updated_at INTEGER DEFAULT 0,PRIMARY KEY(owner_account_id,paper_id,scope))")
            db.execSQL("DROP TABLE exam_progress_pre_v21")
            db.execSQL("INSERT INTO papers(id,name) VALUES(1,'Legacy')")
            db.execSQL("INSERT INTO questions(id,type,stem,answer) VALUES(2,'single','Q','A')")
            db.execSQL("INSERT INTO records(id,paper_id,owner_account_id,teacher_comment) VALUES(3,1,'student-a','legacy grade')")
            db.execSQL("INSERT INTO record_answers(record_id,question_id,user_answer,teacher_comment) VALUES(3,2,'A','feedback')")
            db.execSQL("INSERT INTO exam_progress VALUES('student-a',1,'','2,A','',10,1)")
            helper.onUpgrade(db,21,30)
            db.rawQuery("SELECT owner_account_id,teacher_comment,client_session_id FROM records WHERE id=3",null).use { c -> assertTrue(c.moveToFirst());assertEquals("student-a",c.getString(0));assertEquals("legacy grade",c.getString(1)) }
            db.rawQuery("SELECT teacher_comment FROM record_answers WHERE record_id=3",null).use { c -> assertTrue(c.moveToFirst());assertEquals("feedback",c.getString(0)) }
            db.rawQuery("SELECT owner_account_id,answers FROM exam_progress",null).use { c -> assertTrue(c.moveToFirst());assertEquals("student-a",c.getString(0));assertEquals("2,A",c.getString(1)) }
            db.rawQuery("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_items'",null).use { assertTrue(it.moveToFirst()) }
        }
        helper.close()
    }
}
