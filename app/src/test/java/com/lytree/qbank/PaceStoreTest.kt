package com.lytree.qbank

import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.db.PaceStore
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.engine.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.util.UUID

@RunWith(RobolectricTestRunner::class)
class PaceStoreTest {
    private fun config()=PaceExamConfig(PaceExamTemplate("QA",1,listOf(PaceExamSection("A","模块A",5),PaceExamSection("B","模块B",5))),
        listOf(PaceExamQuestion(0,"q1","A"),PaceExamQuestion(1,"q2","B")))
    @Test fun checkpointIsDurableAndResultReceiptCanRetryWithoutChangingLostResponseBatch() {
        SQLiteDatabase.create(null).use{sql->
            PaceStore.createSchema(sql)
            val store=PaceStore(sql)
            var clock=100L
            val timer=PaceExamTimer.start(config(),{clock})
            timer.transition(PaceExamFocus.Question(0));clock+=600
            timer.transition(PaceExamFocus.Question(1));clock+=2000
            timer.transition(PaceExamFocus.Question(0));clock+=600
            timer.transition(PaceExamFocus.Navigation);clock+=800
            timer.pause()
            assertTrue(timer.persistCheckpoint(1,true){store.saveCheckpoint("A",7,it)} is PaceCheckpointSave.Saved)
            val restored=store.draft("A",7)!!
            assertEquals(4000L,restored.checkpoint.activeMs);assertEquals(800L,restored.checkpoint.navigationMs)
            assertNull(store.draft("B",7))
            val first=store.prepareResult("A",7,"web-parent")!!
            val second=store.prepareResult("A",7,"web-parent")!!
            assertEquals(first.key,second.key);assertEquals(first.payload.toString(),second.payload.toString())
            store.outcome("A",first,CloudSync.PushOutcome(0,"rejected",error=JSONObject().put("code","PARENT_NOT_READY")))
            val third=store.prepareResult("A",7,"web-parent")!!
            assertNotEquals(first.key,third.key);assertEquals(first.payload.toString(),third.payload.toString())
            store.outcome("A",third,CloudSync.PushOutcome(0,"applied",1,1))
            assertEquals("synced",store.draft("A",7)!!.state)
            assertTrue(store.pending("A").isEmpty())
        }
    }
    @Test fun malformedPageCannotAdvanceAnotherEntityCursor() {
        SQLiteDatabase.create(null).use{sql->
            PaceStore.createSchema(sql)
            val store=PaceStore(sql)
            val gid=UUID.randomUUID().toString()
            val profile=JSONObject("""{"schemaVersion":1,"name":"M4 QA","warningSec":1,"sections":[{"key":"A","name":"模块A","budgetSec":5}]}""")
            val a=CloudSync.Change(1,PaceStore.PROFILE,gid,"upsert",1,100,profile)
            val invalid=CloudSync.Change(2,PaceStore.RESULT,gid,"upsert",2,100,profile)
            assertTrue(runCatching{store.applyPage("A",PaceStore.PROFILE,0,CloudSync.ChangesPage(listOf(a,invalid),2,false))}.isFailure)
            assertEquals(0L,store.cursor("A",PaceStore.PROFILE));assertTrue(store.profiles("A").isEmpty())
            store.applyPage("A",PaceStore.PROFILE,0,CloudSync.ChangesPage(listOf(a),1,false))
            assertEquals(1L,store.cursor("A",PaceStore.PROFILE));assertEquals(0L,store.cursor("A",PaceStore.RESULT))
            assertEquals(0L,store.cursor("B",PaceStore.PROFILE));assertEquals(1,store.profiles("A").size)
        }
    }
    @Test fun permanentRejectionAndParentDeletionAreNotShownAsPending(){
        SQLiteDatabase.create(null).use{sql->
            PaceStore.createSchema(sql);val s=PaceStore(sql)
            val timer=PaceExamTimer.start(config(),{1000L})
            assertTrue(timer.persistCheckpoint(1,true){s.saveCheckpoint("A",7,it)} is PaceCheckpointSave.Saved)
            val first=s.prepareResult("A",7,"parent")!!
            s.outcome("A",first,CloudSync.PushOutcome(0,"rejected",error=JSONObject().put("code","PARENT_NOT_READY")))
            assertTrue(PaceStore.reportStatus(false,s.draft("A",7),false).contains("继续重试"))
            val second=s.prepareResult("A",7,"parent")!!
            assertNotEquals(first.key,second.key)
            s.outcome("A",second,CloudSync.PushOutcome(0,"rejected",error=JSONObject().put("code","VALIDATION_FAILED")))
            val rejected=s.draft("A",7)!!
            assertTrue(PaceStore.reportStatus(false,rejected,false).contains("VALIDATION_FAILED"))
            assertTrue(s.pending("A").isEmpty());assertNull(s.prepareResult("A",7,"parent"))
            s.parentDeleted("A",7)
            assertTrue(PaceStore.reportStatus(false,s.draft("A",7),true).contains("父记录已删除"))
            assertTrue(s.pending("A").isEmpty())
        }
    }
}
