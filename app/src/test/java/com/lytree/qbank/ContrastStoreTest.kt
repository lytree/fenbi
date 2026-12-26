package com.lytree.qbank

import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.ContrastStore
import com.lytree.qbank.data.db.StudyStore
import com.lytree.qbank.engine.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File
import java.io.IOException
import java.util.UUID

@RunWith(RobolectricTestRunner::class)
class ContrastStoreTest {
    private val session=CloudSync.Session("http://synthetic.test","A","synthetic",Long.MAX_VALUE,"account-a")
    private val owner=StudyStore.cloudOwner(session)
    private val other=StudyStore.cloudOwner(session.copy(accountId="account-b"))
    private val local=StudyStore.Owner("local:contrast-fixture",false)
    private val now=1798301101000L
    private fun capable()=JSONObject("""{"studyFeatures":{"scope":"study-v1","contrastStudy":true,"entityFilter":true,"entities":["contrast_session"],"entityVersions":{"contrast_session":[1]}}}""")
    private fun raw()=ContrastPracticeControllerTest.catalog()
    private fun completion(space:StudyStore.Owner,rawCatalog:JSONObject=raw(),gid:String=UUID.randomUUID().toString()):ContrastCompletion {
        val group=ContrastCatalogCodec.decode(rawCatalog).groups.single()
        val c=ContrastPracticeController(space.key,group,{1000L},{now},gid=gid)
        val q=group.choices.first()
        c.beginChoice(q.choiceId)
        assertTrue(c.choose(q.choiceId,q.correctId))
        return requireNotNull(c.prepareCompletion(space.key))
    }
    private fun db()=SQLiteDatabase.create(null).also(ContrastStore::createSchema)
    private fun change(seq:Long,gid:String,p:JSONObject,rev:Int=1)=CloudSync.Change(seq,ContrastStore.ENTITY,gid,"upsert",rev,now+seq,p)
    private fun tomb()=JSONObject().put("schemaVersion",1).put("deletedAt",now+9999L)
    private fun assertRejected(block:()->Unit) {
        try{block();fail("Expected rejection")}catch(_:Exception){}
    }

    @Test fun additiveSchemaAndProofVerifiedAgainstSameOwnerCachedVersion() {
        db().use { sql->
            sql.execSQL("CREATE TABLE records(id INTEGER PRIMARY KEY,name TEXT)")
            sql.execSQL("INSERT INTO records VALUES(1,'legacy')")
            ContrastStore.createSchema(sql)
            assertEquals("legacy",sql.rawQuery("SELECT name FROM records",null).use{it.moveToFirst();it.getString(0)})
            val s=ContrastStore(sql)
            val frozen=completion(owner)
            assertEquals(ContrastSaveResult.CONFLICT,s.complete(owner,frozen)) // no verified cache yet
            assertTrue(s.cacheCatalog(other,raw(),now))
            assertEquals(ContrastSaveResult.CONFLICT,s.complete(owner,frozen)) // other-owner proof not usable
            assertTrue(s.cacheCatalog(owner,raw(),now))
            val p=JSONObject(frozen.payloadJson)
            p.getJSONArray("items").getJSONObject(0).getJSONObject("snapshot").remove("proof")
            assertEquals(ContrastSaveResult.CONFLICT,s.complete(owner,frozen.copy(payloadJson=p.toString())))
            p.getJSONArray("items").getJSONObject(0).getJSONObject("snapshot").put("proof","1".repeat(64))
            assertEquals(ContrastSaveResult.CONFLICT,s.complete(owner,frozen.copy(payloadJson=p.toString())))
            assertEquals(0,s.pendingCount(owner))
            assertEquals(ContrastSaveResult.SAVED,s.complete(owner,frozen))
            assertEquals(ContrastSaveResult.ALREADY_SAVED,s.complete(owner,frozen))
            assertEquals(1,s.pendingCount(owner))
            assertEquals(frozen.payloadJson,s.row(owner,frozen.gid)!!.payloadJson)
            assertNull(s.row(other,frozen.gid))
            // Workset upgrades retain v3 frozen data, including unsigned read-only v4.
            val updated=ContrastPracticeControllerTest.catalog(rev=4,removeB=true)
            assertTrue(s.cacheCatalog(owner,updated,now+1))
            assertEquals(4L,s.catalog(owner)!!.contentRev)
            assertEquals(3L,s.row(owner,frozen.gid)!!.payload.getLong("contentRev"))
            assertNotNull(s.nextBatch(owner))
            assertFalse(s.cacheCatalog(owner,ContrastPracticeControllerTest.catalog(source="legacy"),now+2))
            assertEquals("workspace",s.catalog(owner)!!.source)
        }
    }

    @Test fun fixedBatchSurvivesDatabaseReopenAndConfirmedDeleteDoesNotResurrect() {
        val f=File.createTempFile("contrast-qa-", ".sqlite",RuntimeEnvironment.getApplication().cacheDir)
        try {
            val frozen=completion(owner)
            val before:ContrastStore.Batch
            SQLiteDatabase.openOrCreateDatabase(f,null).use { q->
                ContrastStore.createSchema(q)
                val s=ContrastStore(q)
                s.cacheCatalog(owner,raw(),now)
                assertEquals(ContrastSaveResult.SAVED,s.complete(owner,frozen))
                before=s.nextBatch(owner)!!
                assertFalse(s.requestDelete(owner,frozen.gid,now+1))
                assertRejected { s.acknowledge(owner,before,emptyList()) }
                assertEquals(1,s.pendingCount(owner))
            }
            SQLiteDatabase.openOrCreateDatabase(f,null).use{q->
                val s=ContrastStore(q)
                assertEquals(before,s.nextBatch(owner))
                assertEquals(before.items.toString(),s.nextBatch(owner)!!.items.toString())
                assertTrue(s.acknowledge(owner,before,listOf(CloudSync.PushOutcome(0,"applied",1,1))))
                assertEquals("synced",s.row(owner,frozen.gid)!!.state)
                assertEquals(0,s.pendingCount(owner))
                assertTrue(s.requestDelete(owner,frozen.gid,now+1))
                val delete=s.nextBatch(owner)!!
                assertEquals(1,delete.baseRev)
                assertTrue(JSONObject(delete.payloadJson).has("deletedAt"))
                assertTrue(s.acknowledge(owner,delete,listOf(CloudSync.PushOutcome(0,"applied",2,2))))
                assertTrue(s.row(owner,frozen.gid)!!.deleted)
                assertTrue(s.rows(owner).isEmpty())
                val old=JSONObject(frozen.payloadJson)
                s.applyPage(owner,0,CloudSync.ChangesPage(listOf(change(1,frozen.gid,old)),1,false))
                assertTrue(s.row(owner,frozen.gid)!!.deleted)
            }
        } finally { SQLiteDatabase.deleteDatabase(f) }
    }

    @Test fun localSpaceNeverQueuesAndCachedVersionRemainsOwnerSpecific() {
        db().use { q->
            val s=ContrastStore(q);val frozen=completion(local)
            s.cacheCatalog(local,raw(),now)
            assertEquals(ContrastSaveResult.SAVED,s.complete(local,frozen))
            assertEquals("local-only",s.row(local,frozen.gid)!!.state)
            assertEquals(0,s.pendingCount(local))
            assertTrue(s.requestDelete(local,frozen.gid,now+1))
            assertTrue(s.rows(local).isEmpty())
            assertNull(s.catalog(owner))
            assertTrue(s.rows(owner).isEmpty())
        }
    }

    @Test fun filteredPagesAreAtomicAcross201AndMalformedWrongEntityRollback() {
        db().use { q->
            val s=ContrastStore(q);val p=JSONObject(completion(owner).payloadJson)
            val rows=(1..201).map { n->change(n.toLong(),UUID.randomUUID().toString(),p) }
            s.applyPage(owner,0,CloudSync.ChangesPage(rows.take(200),200,true))
            assertEquals(200,s.rows(owner).size)
            assertEquals(200L,s.cursor(owner));assertEquals(0L,s.cursor(other))
            val last=rows.last()
            assertRejected { s.applyPage(owner,200,CloudSync.ChangesPage(listOf(last,last.copy(seq=202,entity="calc_session")),202,false)) }
            assertNull(s.row(owner,last.gid));assertEquals(200L,s.cursor(owner))
            s.applyPage(owner,200,CloudSync.ChangesPage(listOf(last),201,false))
            assertEquals(201,s.rows(owner).size)
            assertEquals(201L,s.cursor(owner));assertTrue(s.rows(other).isEmpty())
        }
    }

    @Test fun remoteConflictRetainsOriginalOutboxAndRemoteTombstoneHidesHistory() {
        db().use { q->
            val s=ContrastStore(q);s.cacheCatalog(owner,raw(),now)
            val frozen=completion(owner);s.complete(owner,frozen)
            val batch=s.nextBatch(owner)!!
            val remote=JSONObject(frozen.payloadJson).put("finishedAt",now-100)
            s.applyPage(owner,0,CloudSync.ChangesPage(listOf(change(1,frozen.gid,remote)),1,false))
            assertEquals("conflict",s.row(owner,frozen.gid)!!.state)
            assertEquals(batch.payloadJson,s.row(owner,frozen.gid)!!.payloadJson)
            assertEquals("CONTENT_CONFLICT",s.conflict(owner,frozen.gid)!!.errorCode)
            assertEquals(1,s.pendingCount(owner));assertNull(s.nextBatch(owner))
            s.applyPage(owner,1,CloudSync.ChangesPage(listOf(change(2,frozen.gid,tomb(),2)),2,false))
            assertTrue(s.row(owner,frozen.gid)!!.deleted);assertTrue(s.rows(owner).isEmpty())
            assertEquals(1,s.pendingCount(owner));assertNull(s.nextBatch(owner))
            assertEquals(batch.payloadJson,q.rawQuery("SELECT payload FROM contrast_outbox WHERE owner=? AND gid=?",
                arrayOf(owner.key,frozen.gid)).use{it.moveToFirst();it.getString(0)})
        }
    }

    @Test fun exactPullConfirmsLostReceiptAndMissingProofOutboxIsQuarantined() {
        db().use { q->
            val s=ContrastStore(q);s.cacheCatalog(owner,raw(),now)
            val frozen=completion(owner);s.complete(owner,frozen)
            s.applyPage(owner,0,CloudSync.ChangesPage(listOf(change(1,frozen.gid,JSONObject(frozen.payloadJson))),1,false))
            assertEquals("synced",s.row(owner,frozen.gid)!!.state)
            assertEquals(0,s.pendingCount(owner))
            val next=completion(owner);s.complete(owner,next)
            val damaged=JSONObject(next.payloadJson)
            damaged.getJSONArray("items").getJSONObject(0).getJSONObject("snapshot").remove("proof")
            q.execSQL("UPDATE contrast_outbox SET payload=? WHERE owner=? AND gid=?",arrayOf(damaged.toString(),owner.key,next.gid))
            assertNull(s.nextBatch(owner))
            assertEquals("rejected",s.row(owner,next.gid)!!.state)
            assertEquals(1,s.pendingCount(owner))
        }
    }

    @Test fun capabilityAndAccountGuardKeepExactBatchAcrossNetworkFailureAndOldHost()=runBlocking {
        db().use { q->
            val s=ContrastStore(q);s.cacheCatalog(owner,raw(),now)
            val frozen=completion(owner);s.complete(owner,frozen)
            val first=s.nextBatch(owner)!!
            val old=ContrastSyncEngine(s,status={_,_->JSONObject()},push={_,_,_,_->error("old host push")},
                pull={_,_->error("old host pull")},catalog={_->error("old host catalog")})
            assertFalse(old.sync(session,"qa").supported)
            assertEquals(first,s.nextBatch(owner))
            val disabled=ContrastSyncEngine(s,status={_,_->capable()},
                push={_,_,_,_->throw CloudSync.CloudSyncException("disabled","FEATURE_DISABLED",503)})
            assertFalse(disabled.sync(session,"qa").supported);assertEquals(first,s.nextBatch(owner))
            val lost=ContrastSyncEngine(s,status={_,_->capable()},push={_,items,key,_->
                assertEquals(first.key,key);assertEquals(first.items.toString(),items.toString());throw IOException("response lost")
            })
            try { lost.sync(session,"qa");fail("Lost acknowledgement expected") } catch(_:IOException){}
            assertEquals(first,s.nextBatch(owner));assertEquals(0L,s.cursor(owner))
            var active=true
            val switched=ContrastSyncEngine(s,status={_,_->capable()},push={_,_,_,_->active=false;listOf(CloudSync.PushOutcome(0,"applied",1,1))})
            try { switched.sync(session,"qa"){active};fail("Owner switch expected") }catch(_:CancellationException){}
            assertEquals(first,s.nextBatch(owner));assertEquals(0L,s.cursor(owner))
            val okay=ContrastSyncEngine(s,status={_,_->capable()},push={_,items,key,_->
                assertEquals(first.key,key);assertEquals(first.items.toString(),items.toString())
                listOf(CloudSync.PushOutcome(0,"applied",1,1))
            },pull={_,from->assertEquals(0L,from);CloudSync.ChangesPage(listOf(change(1,frozen.gid,JSONObject(frozen.payloadJson))),1,false)},
                catalog={_->raw()},utcMillis={now+1})
            val report=okay.sync(session,"qa")
            assertTrue(report.supported&&report.catalogRefreshed);assertEquals(1,report.pushed)
            assertEquals(1L,s.cursor(owner));assertEquals(0,s.pendingCount(owner))
            assertNull(s.row(other,frozen.gid))
        }
    }
}
