package com.lytree.qbank

import android.database.sqlite.SQLiteDatabase
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.StudyStore
import com.lytree.qbank.ui.calculation.*
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Explicit opt-in integration test. No real account, login preferences or production database. */
@RunWith(AndroidJUnit4::class)
class StudySyncInstrumentedTest {
    companion object {const val GID="497ca83e-e799-48e3-9fca-9367b439f811"}
    private val context=InstrumentationRegistry.getInstrumentation().targetContext
    @Test fun planRoundtrip() {
        val session=testSession()
        runBlocking {
            val day=CloudSync.planDay(session)
            val plan=day.getJSONObject("plan")
            val payload=plan.getJSONObject("payload")
            assertEquals("M2 Web",payload.getString("examName"))
            payload.put("examName","M2 Android")
            val item=org.json.JSONObject().put("entity","study_plan").put("gid",plan.getString("gid"))
                .put("baseRev",plan.getInt("rev")).put("op","upsert").put("payload",payload)
            val batch=org.json.JSONArray().put(item)
            val key=java.util.UUID.randomUUID().toString()
            repeat(2) { assertEquals("applied",CloudSync.push(session,batch,key).single().status) }
            assertEquals(plan.getInt("rev")+1,CloudSync.planDay(session).getInt("planRev"))
        }
    }
    @Test fun planDeviceAndCounts() {
        val session=testSession()
        assumeTrue(context.packageName.endsWith(".m2verify") && CloudSync.load(context)==null)
        runBlocking {
            for (redo in listOf(false,true)) {
                val gid=java.util.UUID.randomUUID().toString()
                fun change(type:String,id:String,payload:org.json.JSONObject)=org.json.JSONObject()
                    .put("entity",type).put("gid",id).put("op","upsert").put("baseRev",0).put("payload",payload)
                val record=org.json.JSONObject().put("name","M2").put("paperGid","m2")
                    .put("mode","practice").put("status","done").put("submittedAt",System.currentTimeMillis())
                    .put("preset",if(redo)"wrong_redo" else "paper_practice")
                val batch=org.json.JSONArray().put(change("record",gid,record))
                repeat(if(redo)2 else 10){i->
                    batch.put(change("record_answer","m2-$i",org.json.JSONObject().put("recordGid",gid)
                        .put("userAnswer",if(i<8)"A" else "").put("position",i).put("pendingReview",i==0)))
                }
                repeat(2){assertTrue(CloudSync.push(session,batch,gid).all{it.status=="applied"})}
            }
            val totals=CloudSync.planDay(session).getJSONObject("counts")
            assertEquals(8,totals.getInt("exam"))
            assertEquals(2,totals.getInt("redo"))
        }
        val device=androidx.test.uiautomator.UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
        CloudSync.save(context,session)
        try {
            androidx.test.core.app.ActivityScenario.launch(com.lytree.qbank.ui.MainActivity::class.java).use {
                val visible=androidx.test.uiautomator.By.textContains("刷题 8/10")
                assertTrue(device.wait(androidx.test.uiautomator.Until.hasObject(visible),15000))
                val text=device.findObject(visible).text
                assertTrue(text,text.contains("重练 2/2") && text.contains("继续刷题 2 题"))
            }
        } finally {CloudSync.clear(context)}
    }

    private fun testSession():CloudSync.Session {
        val args=InstrumentationRegistry.getArguments()
        val url=args.getString("studyBaseUrl").orEmpty().trimEnd('/')
        val token=args.getString("studyAccessToken").orEmpty()
        val id=args.getString("studyIdentifier").orEmpty()
        val accountId=args.getString("studyAccountId").orEmpty()
        assumeTrue("Requires explicit isolated synthetic study server",url.isNotBlank() && token.isNotBlank() && id.isNotBlank() && accountId.isNotBlank())
        require(url.startsWith("http://127.0.0.1:") || url.startsWith("http://10.0.2.2:"))
        return CloudSync.Session(url,id,token,Long.MAX_VALUE,accountId)
    }
    @Test fun offlineSessionPushesToRealCenterOnce() {
        val session=testSession()
        val owner=StudyStore.cloudOwner(session)
        val file=File.createTempFile("study-e2e",".sqlite",context.cacheDir)
        val q=BasicQuestion("q",CalculationKind.TWO_DIGIT_ADD_SUB,"37 + 58 =","两位数加减",95.0,0,false,
            CalcTolerance.Exact,TimeTargets(5.0,4.0,3.0))
        val payload=StudyCalculationCodec.encode(GID,1798301100000,q.kind,q.title,"fast",listOf(
            BasicAnswerRecord(q,"95",true,4999),BasicAnswerRecord(q,"95",true,5000),BasicAnswerRecord(q,"94",false,5001)))
        try {
            SQLiteDatabase.openOrCreateDatabase(file,null).use{ sql->
                StudyStore.createSchema(sql);val store=StudyStore(sql)
                store.complete(owner,GID,payload);store.complete(owner,GID,payload)
                assertEquals(1,store.rows(owner).size);assertEquals(1,store.pendingCount(owner))
            }
            SQLiteDatabase.openOrCreateDatabase(file,null).use { sql->
                val store=StudyStore(sql)
                // Send complete request successfully but simulate discarding its response, then reopen SQLite.
                val failed=StudySyncEngine(store,push={sess,items,key,device ->
                    assertEquals("applied",CloudSync.push(sess,items,key,device).single().status)
                    throw java.io.IOException("synthetic lost response")
                })
                assertTrue(runCatching {runBlocking {failed.sync(session,"study-m1-android")}}.isFailure)
                assertEquals(1,store.pendingCount(owner))
            }
            SQLiteDatabase.openOrCreateDatabase(file,null).use{sql->
                val store=StudyStore(sql)
                val report=runBlocking {StudySyncEngine(store).sync(session,"study-m1-android")}
                assertTrue(report.supported);assertEquals(1,report.pushed);assertEquals(0,report.pending)
                assertEquals(1,store.rows(owner).count{it.gid==GID})
                assertEquals("synced",store.row(owner,GID)!!.state)
                val records=runBlocking { CloudSync.changes(session,0,limit=500,expand=true,scope=StudyContract.SCOPE) }
                assertEquals(1,records.changes.count{it.gid==GID})
                val r=StudyCalculationCodec.decode(context,store.row(owner,GID)!!)
                assertEquals(3,r.answered);assertEquals(2,r.correct)
                assertEquals(listOf(4999L,5000L,5001L),r.answers.map{it.durationMs})
                android.util.Log.i("StudyM1","E2E gid=$GID rev=${store.row(owner,GID)!!.rev} answers=3 correct=2 exactlyOnce=true")
            }
        } finally {file.delete()}
    }
    @Test fun unsupportedRealCenterKeepsPending() {
        val session=testSession()
        val owner=StudyStore.cloudOwner(session)
        val gid=java.util.UUID.randomUUID().toString()
        val q=BasicQuestion("q",CalculationKind.TWO_DIGIT_ADD_SUB,"37 + 58 =","两位数加减",95.0,0,false,
            CalcTolerance.Exact,TimeTargets(2.8,2.2,1.8))
        val payload=StudyCalculationCodec.encode(gid,1798301100000,q.kind,q.title,"fast",listOf(
            BasicAnswerRecord(q,"95",true,2801)))
        SQLiteDatabase.create(null).use{ sql ->
            StudyStore.createSchema(sql)
            val store=StudyStore(sql)
            store.complete(owner,gid,payload)
            val report=runBlocking { StudySyncEngine(store,
                push={_,_,_,_->error("Unsupported server must never receive study push")},
                pull={_,_->error("Unsupported server must never receive study pull")}).sync(session,"study-m1-legacy") }
            assertFalse(report.supported);assertEquals(1,report.pending);assertEquals(1,store.rows(owner).size)
            assertEquals(0L,store.cursor(owner))
            android.util.Log.i("StudyM1","legacy real server: capability missing; one locally durable pending session; no push/pull")
        }
    }
    @Test fun remoteSessionCanBeReadFromRealCenter() {
        val session=testSession()
        val gid=InstrumentationRegistry.getArguments().getString("studyReadGid") ?: GID
        SQLiteDatabase.create(null).use{sql->
            StudyStore.createSchema(sql)
            val store=StudyStore(sql)
            val report=runBlocking {StudySyncEngine(store).sync(session,"study-m1-android-reader")}
            assertTrue(report.supported);assertEquals(0,report.pushed)
            val row=requireNotNull(store.row(StudyStore.cloudOwner(session),gid))
            val record=StudyCalculationCodec.decode(context,row)
            assertTrue(record.answers.isNotEmpty());assertEquals("synced",row.state)
            val args=InstrumentationRegistry.getArguments()
            args.getString("studyExpectedAnswers")?.toInt()?.let { assertEquals(it,record.answers.size) }
            args.getString("studyExpectedCorrect")?.toInt()?.let { assertEquals(it,record.correct) }
            android.util.Log.i("StudyM1","remote read gid=$gid rev=${row.rev} answers=${record.answers.size} correct=${record.correct}")
        }
    }
}
