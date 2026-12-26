package com.lytree.qbank

import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.db.StudyStore
import com.lytree.qbank.ui.calculation.*
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File
import java.util.UUID

@RunWith(RobolectricTestRunner::class)
class StudySyncTest {
    private val context=RuntimeEnvironment.getApplication()
    private val session=CloudSync.Session("http://synthetic.test","A","synthetic",Long.MAX_VALUE,"account-1")
    private val owner=StudyStore.cloudOwner(session)
    private val sessionB=session.copy(accountId="account-2")
    private val ownerB=StudyStore.cloudOwner(sessionB)
    private val capability=JSONObject("""{"studyFeatures":{"scope":"study-v1","schemaVersions":[1],"entities":["calc_session"]}}""")
    private fun newGid()=UUID.randomUUID().toString()
    private fun payload(gid:String, correct: Boolean=true):JSONObject {
        val q=BasicQuestion("q",CalculationKind.TWO_DIGIT_ADD_SUB,"37 + 58 =","两位数加减",95.0,0,false,
            CalcTolerance.Exact,TimeTargets(2.8,2.2,1.8))
        return StudyCalculationCodec.encode(gid,1798301100000, q.kind,q.title,"fast",
            listOf(BasicAnswerRecord(q,if(correct)"95" else "94",correct,4999)))
    }
    private fun db()=SQLiteDatabase.create(null).also { StudyStore.createSchema(it) }
    private fun change(seq:Long,gid:String,rev:Int=1,p:JSONObject=payload(gid))=
        CloudSync.Change(seq,"calc_session",gid,"upsert",rev,1798301100000+seq,p)

    @Test fun v29AdditiveUpgradePreservesExistingTablesAndCanRepeat() {
        val helper=QBankDb(context)
        SQLiteDatabase.create(null).use { legacy ->
            legacy.execSQL("CREATE TABLE records(id INTEGER PRIMARY KEY, name TEXT)")
            legacy.execSQL("INSERT INTO records VALUES(1,'old')")
            helper.onUpgrade(legacy,29,30)
            helper.onUpgrade(legacy,29,30)
            assertEquals(33, QBankDb.DB_VERSION)
            assertEquals("old",legacy.rawQuery("SELECT name FROM records WHERE id=1",null).use { it.moveToFirst();it.getString(0) })
            val store=StudyStore(legacy)
            val gid=newGid()
            store.complete(owner,gid,payload(gid))
            assertEquals(1,store.rows(owner).size)
            assertEquals(1,store.pendingCount(owner))
        }
        helper.close()
    }

    @Test fun localCompletionAndBatchSurviveProcessReopenAndLostResponse() {
        val file=File.createTempFile("study-test",".sqlite",context.cacheDir)
        try {
            val gid=newGid()
            val p=payload(gid)
            var firstKey=""
            var firstBody=""
            SQLiteDatabase.openOrCreateDatabase(file,null).use { sql ->
                StudyStore.createSchema(sql)
                val store=StudyStore(sql)
                store.complete(owner,gid,p)
                store.complete(owner,gid,p)
                assertEquals(1,store.rows(owner).size);assertEquals(1,store.pendingCount(owner))
                val failure=StudySyncEngine(store,status={_,_->capability},push={_,items,key,_ ->
                    firstKey=key;firstBody=items.toString();throw java.io.IOException("response lost")
                },pull={_,_->error("no pull")})
                assertTrue(runCatching { runBlocking { failure.sync(session,"test") } }.isFailure)
                assertEquals(1,store.pendingCount(owner))
            }
            SQLiteDatabase.openOrCreateDatabase(file,null).use { sql ->
                val store=StudyStore(sql)
                val success=StudySyncEngine(store,status={_,_->capability},push={_,items,key,_ ->
                    assertEquals(firstKey,key);assertEquals(firstBody,items.toString())
                    listOf(CloudSync.PushOutcome(0,"applied",1,1))
                },pull={_,cursor->assertEquals(0L,cursor);CloudSync.ChangesPage(listOf(change(1,gid,p=p)),1,false)})
                val report=runBlocking { success.sync(session,"test") }
                assertEquals(1,report.pushed);assertEquals(0,report.pending)
                assertEquals(1,store.rows(owner).size);assertEquals(1L,store.cursor(owner))
                assertEquals("synced",store.row(owner,gid)!!.state)
                assertEquals(95.0,StudyCalculationCodec.decode(context,store.row(owner,gid)!!).answers.single().question.correctValue,0.0)
            }
        } finally { file.delete() }
    }

    @Test fun unsupportedServerAndOtherOwnersNeverConsumeOriginalQueue() = db().use { sql->
        val store=StudyStore(sql)
        val gid=newGid()
        store.complete(owner,gid,payload(gid))
        store.complete(StudyStore.Owner("local:test",false),gid,payload(gid))
        val old=StudySyncEngine(store,status={_,_->JSONObject()},push={_,_,_,_->error("must not push")},
            pull={_,_->error("must not pull")})
        val r=runBlocking { old.sync(session,"test") }
        assertFalse(r.supported)
        assertEquals(1,store.pendingCount(owner))
        assertEquals(0,store.pendingCount(ownerB))
        assertEquals(0,store.rows(ownerB).size)
        assertEquals(0,store.pendingCount(StudyStore.Owner("local:test",false)))
        assertNotNull(store.row(StudyStore.Owner("local:test",false),gid))
        assertEquals(0L,store.cursor(ownerB))
    }

    @Test fun mixedResponsesAndMissingIndexAreAtomic() = db().use { sql->
        val store=StudyStore(sql)
        repeat(3){val gid=newGid();store.complete(owner,gid,payload(gid))}
        val batch=store.nextBatch(owner)!!
        assertEquals(3,batch.items.length())
        assertTrue(runCatching{store.acknowledge(owner,batch,listOf(CloudSync.PushOutcome(0,"applied",1,1)))}.isFailure)
        assertEquals(batch.key,store.nextBatch(owner)!!.key)
        assertEquals(3,store.pendingCount(owner))
        store.acknowledge(owner,batch,listOf(CloudSync.PushOutcome(2,"rejected",error=JSONObject().put("code","BAD_PAYLOAD")),
            CloudSync.PushOutcome(0,"applied",1,1),CloudSync.PushOutcome(1,"conflict",serverRev=1)))
        assertEquals(2,store.pendingCount(owner));assertEquals(0,store.retryableCount(owner))
        assertEquals(setOf("synced","conflict","rejected"),store.rows(owner).map{it.state}.toSet())
        assertNull(store.nextBatch(owner))
    }

    @Test fun pageRollbackAndTombstoneIgnoreStaleCreation()=db().use{sql->
        val store=StudyStore(sql)
        val gids=(1..201).map {newGid()}
        val first=gids.take(200).mapIndexed{i,g->change((i+1).toLong(),g)}
        store.applyPage(owner,0,CloudSync.ChangesPage(first,200,true))
        val last=change(201,gids.last())
        val bad=change(202,newGid(),p=JSONObject())
        assertTrue(runCatching {store.applyPage(owner,200,CloudSync.ChangesPage(listOf(last,bad),202,false))}.isFailure)
        assertEquals(200,store.rows(owner).size);assertEquals(200L,store.cursor(owner))
        store.applyPage(owner,200,CloudSync.ChangesPage(listOf(last),201,false))
        assertEquals(201,store.rows(owner).size);assertEquals(201L,store.cursor(owner))
        val gid=gids.first()
        val tomb=JSONObject().put("schemaVersion",1).put("deletedAt",1798301101000)
        store.applyPage(owner,201,CloudSync.ChangesPage(listOf(change(202,gid,2,tomb)),202,false))
        store.applyPage(owner,202,CloudSync.ChangesPage(listOf(change(203,gid,1)),203,false))
        assertTrue(store.row(owner,gid)!!.deleted)
        assertEquals(200,store.rows(owner).size)
    }

    @Test fun crossPlatformSkippedUngradedHistoryVector() {
        val root=generateSequence(File(requireNotNull(System.getProperty("user.dir")))){it.parentFile}
            .first { File(it,"tools/contracts/study-vectors.json").isFile }
        val catalog=JSONObject(File(root,"tools/contracts/study-vectors.json").readText())
        val sessions=catalog.getJSONArray("sessions")
        val vector=(0 until sessions.length()).map { sessions.getJSONObject(it) }.first { it.getString("id")=="valid_skipped_ungraded_history" }
        val row=StudyStore.Row(vector.getString("gid"),vector.getJSONObject("payload"),1,"synced",false)
        val decoded=StudyCalculationCodec.decode(context,row)
        assertEquals(3,decoded.answers.size)
        assertEquals(2,decoded.answered)
        assertEquals(1,decoded.answers.count{!it.skipped && it.correctKnown})
        assertEquals(1,decoded.correct)
        assertEquals(100,decoded.accuracy);assertTrue(decoded.accuracyKnown)
        assertFalse(decoded.durationKnown)
        assertFalse(decoded.gradeAvailable)
        assertEquals(Evaluation.KEEP_GOING,decoded.evaluation)
        assertTrue(decoded.answers.any{it.skipped})
        assertTrue(decoded.answers.any{!it.skipped && !it.correctKnown})
    }

    @Test fun permanentBatchRejectionDoesNotRetryAndRetainsOriginalPayload() = db().use { sql ->
        val store=StudyStore(sql);val gid=newGid();store.complete(owner,gid,payload(gid))
        var calls=0
        val engine=StudySyncEngine(store,status={_,_->capability},push={_,_,_,_->
            calls++;throw CloudSync.CloudSyncException("bad request","IDEMPOTENCY_KEY_REUSED",409)
        },pull={_,cursor->CloudSync.ChangesPage(emptyList(),cursor,false)})
        val r=runBlocking {engine.sync(session,"test")}
        assertEquals(1,calls);assertEquals(1,r.pending);assertEquals(0,store.retryableCount(owner))
        assertTrue(store.issueDetails(owner).single().contains("IDEMPOTENCY_KEY_REUSED"))
        assertTrue(StudyContract.equivalent(payload(gid),store.row(owner,gid)!!.payload))
    }

    @Test fun changedLoginAfterResponseDoesNotCommitOrAdvance() = db().use{sql->
        val store=StudyStore(sql);val gid=newGid();store.complete(owner,gid,payload(gid))
        var active=true
        val engine=StudySyncEngine(store,status={_,_->capability},
            push={_,_,_,_->active=false;listOf(CloudSync.PushOutcome(0,"applied",1,1))},
            pull={_,_->error("no pull")})
        assertTrue(runCatching{runBlocking{engine.sync(session,"test"){active}}}.isFailure)
        assertEquals(1,store.pendingCount(owner));assertEquals(0L,store.cursor(owner));assertEquals(0,store.rows(ownerB).size)
    }
}
