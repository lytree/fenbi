package com.lytree.qbank

import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.*
import com.lytree.qbank.ui.calculation.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File
import java.util.UUID

@RunWith(RobolectricTestRunner::class)
class StudyRecoveryStoreTest {
    private val owner=StudyStore.Owner("cloud:http://qa\nA",true)
    private val other=StudyStore.Owner("cloud:http://qa\nB",true)
    private val a="10000000-0000-4000-8000-000000000001"
    private val b="10000000-0000-4000-8000-000000000002"
    private val c="10000000-0000-4000-8000-000000000003"
    private val gid1="20000000-0000-4000-8000-000000000001"
    private val gid2="20000000-0000-4000-8000-000000000002"
    private fun schema(sql:SQLiteDatabase):SQLiteDatabase = sql.also{
        StudyStore.createSchema(it);PaceStore.createSchema(it);ContrastStore.createSchema(it)
        it.execSQL("CREATE TABLE IF NOT EXISTS sync_state(key TEXT PRIMARY KEY,value TEXT NOT NULL)")
    }
    private fun state(sql:SQLiteDatabase,key:String,value:String)=sql.execSQL("INSERT OR REPLACE INTO sync_state VALUES(?,?)",arrayOf(key,value))
    private fun read(sql:SQLiteDatabase,key:String)=sql.rawQuery("SELECT value FROM sync_state WHERE key=?",arrayOf(key)).use{it.moveToFirst();it.getString(0)}
    private fun payload(gid:String):JSONObject {
        val q=BasicQuestion("q",CalculationKind.TWO_DIGIT_ADD_SUB,"37+58=","M7 QA",95.0,0,false,CalcTolerance.Exact,TimeTargets(5.0,4.0,3.0))
        return StudyCalculationCodec.encode(gid,1798301100000,q.kind,q.title,"fast",listOf(BasicAnswerRecord(q,"95",true,1000)))
    }
    private fun page(gid:String,seq:Long)=CloudSync.ChangesPage(listOf(CloudSync.Change(seq,"calc_session",gid,"upsert",1,1798301100000,payload(gid))),seq,false)
    private fun old(sql:SQLiteDatabase) {
        state(sql,"study_generation:"+owner.key,a);state(sql,"study_restore_pause:"+owner.key,"true")
        state(sql,"changeCursor","4242");state(sql,"study_plan:"+owner.key,"{\"cursor\":123}")
        StudyStore(sql).applyPage(owner,0,page(gid1,99))
        StudyStore(sql).complete(other,gid2,payload(gid2))
    }
    @Test fun successfulAtomicCutoverPreservesOtherOwnerAndOrdinaryCursorAcrossSecondRestore(){
        schema(SQLiteDatabase.create(null)).use{sql->
            old(sql)
            val store=StudyRecoveryStore(sql,owner)
            val before=store.snapshot()
            StudyRecoveryStore.Stage(owner).use{stage->
                stage.apply("calc_session",0,page(gid2,7))
                store.commit(stage,stage.heads(),b,StudyRecoveryStore.sha(before),{true})
            }
            assertFalse(store.paused());assertEquals(b,store.generation())
            assertEquals(7L,store.cursors().getValue("calc_session"));assertEquals(0L,store.cursors().getValue("study_plan"))
            assertNull(StudyStore(sql).row(owner,gid1));assertNotNull(StudyStore(sql).row(owner,gid2))
            assertEquals(1,StudyStore(sql).pendingCount(other));assertEquals("4242",read(sql,"changeCursor"))
            state(sql,"study_restore_pause:"+owner.key,"true")
            val after=store.snapshot()
            StudyRecoveryStore.Stage(owner).use{stage->store.commit(stage,stage.heads(),c,StudyRecoveryStore.sha(after),{true})}
            assertEquals(c,store.generation());assertFalse(store.paused());assertTrue(StudyStore(sql).rows(owner).isEmpty())
            assertEquals(1,StudyStore(sql).pendingCount(other));assertEquals("4242",read(sql,"changeCursor"))
        }
    }
    @Test fun midCommitFailureAndAccountChangeRollBackEveryMirror(){
        schema(SQLiteDatabase.create(null)).use{sql->
            old(sql)
            val store=StudyRecoveryStore(sql,owner)
            val raw=store.snapshot();val digest=StudyRecoveryStore.sha(raw)
            StudyRecoveryStore.Stage(owner).use{stage->
                stage.apply("calc_session",0,page(gid2,7))
                assertTrue(runCatching{store.commit(stage,stage.heads(),b,digest,{true}){error("simulated failure")}}.isFailure)
                assertEquals(raw,store.snapshot());assertTrue(store.paused())
                var current=true
                assertTrue(runCatching{store.commit(stage,stage.heads(),b,digest,{current}){current=false}}.isFailure)
                assertEquals(raw,store.snapshot());assertEquals("4242",read(sql,"changeCursor"))
            }
        }
    }
    @Test fun restartAndPendingFixedBatchNeverChangesOnRecovery(){
        val file=File.createTempFile("m7-recovery-",".sqlite",RuntimeEnvironment.getApplication().cacheDir)
        try{
            var originalKey="";var originalBody="";var snapshot=""
            schema(SQLiteDatabase.openOrCreateDatabase(file,null)).use{sql->
                old(sql)
                val s=StudyStore(sql);s.complete(owner,gid2,payload(gid2))
                val original=s.nextBatch(owner)!!
                originalKey=original.key;originalBody=original.items.toString()
                val store=StudyRecoveryStore(sql,owner)
                snapshot=store.snapshot()
                val fixed=store.fixedBatches().single()
                assertEquals(originalKey,fixed.key);assertEquals(originalBody,fixed.items)
                assertEquals(snapshot,store.snapshot())
            }
            SQLiteDatabase.openOrCreateDatabase(file,null).use{sql->
                val store=StudyRecoveryStore(sql,owner)
                assertEquals(snapshot,store.snapshot())
                StudyRecoveryStore.Stage(owner).use{stage->
                    assertTrue(runCatching{store.commit(stage,stage.heads(),b,StudyRecoveryStore.sha(snapshot),{true})}.isFailure)
                }
                assertTrue(store.paused());assertEquals(snapshot,store.snapshot())
                val fixed=store.fixedBatches().single()
                assertEquals(originalKey,fixed.key);assertEquals(originalBody,fixed.items)
                assertEquals("4242",read(sql,"changeCursor"))
            }
        }finally{file.delete()}
    }
    @Test fun changedBackupOrUnverifiedHeadsCannotCommit(){
        schema(SQLiteDatabase.create(null)).use{sql->
            old(sql);val store=StudyRecoveryStore(sql,owner)
            val raw=store.snapshot()
            StudyRecoveryStore.Stage(owner).use{stage->
                assertTrue(runCatching{store.commit(stage,stage.heads()+("calc_session" to 1L),b,StudyRecoveryStore.sha(raw),{true})}.isFailure)
                assertTrue(runCatching{store.commit(stage,stage.heads(),b,"bad-digest",{true})}.isFailure)
                assertEquals(raw,store.snapshot())
            }
        }
    }
}