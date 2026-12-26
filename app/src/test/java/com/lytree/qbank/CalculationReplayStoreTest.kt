package com.lytree.qbank

import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.db.*
import com.lytree.qbank.ui.calculation.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.util.UUID

@RunWith(RobolectricTestRunner::class)
class CalculationReplayStoreTest {
    private val owner=StudyStore.Owner("cloud:qa-a",true)
    private val other=StudyStore.Owner("cloud:qa-b",true)
    private val q=BasicQuestion("q",CalculationKind.TWO_DIGIT_ADD_SUB,"37 + 58 =","QA",95.0,0,false,CalcTolerance.Exact,TimeTargets(5.0,4.0,3.0))
    private fun gid()=UUID.randomUUID().toString()
    private fun db()=SQLiteDatabase.create(null).also{StudyStore.createSchema(it)}
    private fun rootPayload(gid:String)=StudyCalculationCodec.encode(gid,1000,q.kind,q.title,"fast",listOf(BasicAnswerRecord(q,"90",false,5001)))

    @Test fun migration30To31PreservesOutboxAndLegacyClaimIsAtomicGlobal() {
        val context=RuntimeEnvironment.getApplication()
        val helper=QBankDb(context)
        db().use{ sql->
            val store=StudyStore(sql)
            val gid=gid()
            store.complete(owner,gid,rootPayload(gid))
            val first=store.nextBatch(owner)!!
            helper.onUpgrade(sql,30,31)
            helper.onUpgrade(sql,30,31)
            assertEquals(first.key,store.nextBatch(owner)!!.key)
            assertEquals(first.items.toString(),store.nextBatch(owner)!!.items.toString())
            val claim=gid()
            assertTrue(store.claimLegacy(owner,"installation/hash/1",claim,rootPayload(claim)))
            assertFalse(store.claimLegacy(owner,"installation/hash/1",claim,rootPayload(claim)))
            assertFalse(store.claimLegacy(other,"installation/hash/1",claim,rootPayload(claim)))
            assertEquals(2,store.rows(owner).size)
            assertEquals(2,store.pendingCount(owner))
            assertTrue(store.rows(other).isEmpty())
            assertTrue(runCatching{store.claimLegacy(owner,"failed",gid(),org.json.JSONObject())}.isFailure)
            assertNull(store.legacyClaimOwner("failed"))
        }
        helper.close()
    }

    @Test fun replayWaitsRootConfirmationAndCanRemainLocalOnM1Server() {
        db().use {sql->
            val store=StudyStore(sql)
            val root=gid()
            store.complete(owner,root,rootPayload(root))
            val group=CalculationReplay.groups(CalculationReplay.roots(store.rows(owner))).single()
            val replay=gid()
            store.complete(owner,replay,StudyCalculationCodec.encodeReplay(replay,2000,group,
                listOf(BasicAnswerRecord(StudyCalculationCodec.replayQuestion(group.roots.single()),"95",true,1000))))
            // M1 only sends the root. The replay stays durable, independent of gid ordering.
            val b=store.nextBatch(owner,false)!!
            assertEquals(root,b.items.getJSONObject(0).getString("gid"))
            assertEquals(1,b.items.length())
            store.acknowledge(owner,b,listOf(CloudSync.PushOutcome(0,"applied",1,1)))
            assertNull(store.nextBatch(owner,false))
            assertEquals(1,store.pendingCount(owner))
            val next=store.nextBatch(owner,true)!!
            assertEquals(replay,next.items.getJSONObject(0).getString("gid"))
            assertEquals(next.key,store.nextBatch(owner,true)!!.key)
            assertNull(store.nextBatch(owner,false)) // Already-issued replay batch is retained, not rewritten.
            store.acknowledge(owner,next,listOf(CloudSync.PushOutcome(0,"applied",1,2)))
            assertEquals(0,store.pendingCount(owner))
        }
    }

    @Test fun deletedRootPreventsUnsentReplayButPreservesLocalResult() {
        db().use{sql->
            val store=StudyStore(sql)
            val root=gid()
            store.complete(owner,root,rootPayload(root))
            val b=store.nextBatch(owner)!!
            store.acknowledge(owner,b,listOf(CloudSync.PushOutcome(0,"applied",1,1)))
            val group=CalculationReplay.groups(CalculationReplay.roots(store.rows(owner))).single()
            val replay=gid()
            store.complete(owner,replay,StudyCalculationCodec.encodeReplay(replay,2000,group,listOf(
                BasicAnswerRecord(StudyCalculationCodec.replayQuestion(group.roots.single()),"95",true,1000))))
            assertTrue(store.requestDelete(owner,root,3000))
            val deletion=store.nextBatch(owner)!!
            assertEquals(1,deletion.items.length())
            assertEquals(root,deletion.items.getJSONObject(0).getString("gid"))
            store.acknowledge(owner,deletion,listOf(CloudSync.PushOutcome(0,"applied",2,2)))
            assertNull(store.nextBatch(owner))
            assertEquals("rejected",store.row(owner,replay)!!.state)
            assertTrue(store.issueDetails(owner).any{it.contains("SOURCE_DELETED")})
            assertTrue(CalculationReplay.roots(store.rows(owner)).isEmpty())
        }
    }
}
