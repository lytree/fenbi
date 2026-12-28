package com.lytree.qbank

import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.*
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.study.PlanState
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import kotlinx.coroutines.runBlocking
import java.time.LocalDate
import java.util.UUID

/** Deliberately opt-in and restricted to the dedicated synthetic Android application ID. */
@RunWith(AndroidJUnit4::class)
class DailyPlanInstrumentedTest {
    private val ins=InstrumentationRegistry.getInstrumentation()
    private val context=ins.targetContext
    private val device=UiDevice.getInstance(ins)
    private fun qa() {
        assumeTrue(context.packageName.endsWith(".m2stage") && InstrumentationRegistry.getArguments().getString("studyPlanQa")=="true")
        assertNull(CloudSync.savedIdentity(context))
    }
    private fun payload(name:String="M2 local",target:Int=3)=JSONObject("""{
        "schemaVersion":1,"enabled":true,"zoneId":"Asia/Shanghai","effectiveDay":"${LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"))}",
        "examName":"$name","weekdayTargets":{"exam":$target,"redo":0,"calc":0,"contrast":0},
        "weekendTargets":{"exam":$target,"redo":0,"calc":0,"contrast":0}
    }""")
    private fun assertPlanAbsent() {
        UiTestSync.visible(UiSelector().resourceId(context.packageName+":id/ovToday"),"保留今日学习统计")
        assertFalse(device.findObject(UiSelector().textContains("今日计划")).exists())
        assertFalse(device.findObject(UiSelector().textContains("继续刷题")).exists())
    }
    @Test fun retiredPlanDoesNotAppearAndLocalDraftRemains() {
        qa()
        val db=QBankDb.get(context)
        val owner=StudyStore.currentOwner(context)
        val key="study_plan:"+owner.key
        val state=PlanState(null)
        state.putDraft(null,payload(),false)
        val raw=state.serialize()
        db.setSyncState(key,raw)
        ActivityScenario.launch(MainActivity::class.java).use {
            assertPlanAbsent()
            it.onActivity { a-> a.supportFragmentManager.fragments.filterIsInstance<com.lytree.qbank.ui.Refreshable>().forEach { f->f.refresh() } }
            assertPlanAbsent()
        }
        assertEquals(raw,db.syncState(key))
    }

    @Test fun oldServerPreservesQueuedPlanWithoutSendingNewEntity() {
        qa()
        val args=InstrumentationRegistry.getArguments()
        val url=args.getString("studyBaseUrl") ?: error("QA center URL required")
        require(url.startsWith("http://127.0.0.1:18861"))
        val session=CloudSync.Session(url,args.getString("studyIdentifier")!!,args.getString("studyAccessToken")!!,Long.MAX_VALUE,args.getString("studyAccountId"))
        val owner=StudyStore.cloudOwner(session)
        val db=QBankDb.get(context)
        val key="study_plan:"+owner.key
        val state=PlanState(null)
        state.putDraft(null,payload("M2 old pending"),true)
        val before=state.batch().toString()
        val pending=state.pending
        db.setSyncState(key,state.serialize())
        runBlocking {assertFalse(PlanState.supported(CloudSync.syncStatus(session,0)))}
        CloudSync.save(context,session)
        try {
            ActivityScenario.launch(MainActivity::class.java).use {
                assertPlanAbsent()
            }
            val reopened=PlanState(db.syncState(key))
            assertEquals(pending,reopened.pending)
            assertEquals(before,reopened.batch().toString())
            assertEquals(0L,reopened.cursor)
            android.util.Log.i("StudyM2","M1 center: durable plan pending, no filtered requests, cursor=0")
        } finally {CloudSync.clear(context)}
    }
    @Test fun retiredPlanDoesNotReplayLegacyPendingBatch() {
        qa()
        val args=InstrumentationRegistry.getArguments()
        val url=args.getString("studyBaseUrl") ?: error("QA center URL required")
        require(url.startsWith("http://127.0.0.1:18859"))
        val session=CloudSync.Session(url,args.getString("studyIdentifier")!!,args.getString("studyAccessToken")!!,Long.MAX_VALUE,args.getString("studyAccountId"))
        val owner=StudyStore.cloudOwner(session)
        val db=QBankDb.get(context)
        val key="study_plan:"+owner.key
        val day=runBlocking {CloudSync.planDay(session)}
        val original=day.optJSONObject("latestPlan") ?: day.getJSONObject("plan")
        assertEquals("M2 Web",original.getJSONObject("payload").getString("examName"))
        val state=PlanState(null)
        state.acceptDay(day)
        state.putDraft(original,JSONObject(original.getJSONObject("payload").toString()).put("examName","M2 Android"),true)
        db.setSyncState(key,state.serialize())
        runBlocking {
            assertEquals("applied",CloudSync.push(session,state.batch(),state.pending!!).single().status)
            // Intentionally discard receipt. The retired UI must not replay or clear the durable batch.
            assertEquals(original.getInt("rev")+1,CloudSync.planDay(session).getInt("planRev"))
            for (redo in listOf(false,true)) {
                val gid=UUID.randomUUID().toString()
                fun change(type:String,id:String,payload:JSONObject)=JSONObject()
                    .put("entity",type).put("gid",id).put("op","upsert").put("baseRev",0).put("payload",payload)
                val record=JSONObject().put("name","M2 Android QA").put("paperGid","m2")
                    .put("mode","practice").put("status","done").put("submittedAt",System.currentTimeMillis())
                    .put("preset",if(redo)"wrong_redo" else "paper_practice")
                val batch=org.json.JSONArray().put(change("record",gid,record))
                repeat(if(redo)2 else 10){i->
                    batch.put(change("record_answer","m2-$i",JSONObject().put("recordGid",gid)
                        .put("userAnswer",if(i<8)"A" else "").put("position",i).put("pendingReview",i==0)))
                }
                repeat(2){assertTrue(CloudSync.push(session,batch,gid).all{it.status=="applied"})}
            }
        }
        CloudSync.save(context,session)
        try {
            ActivityScenario.launch(MainActivity::class.java).use {
                assertPlanAbsent()
                val archived=PlanState(db.syncState(key))
                assertEquals(state.pending,archived.pending)
                assertEquals(state.batch().toString(),archived.batch().toString())
                val readback=runBlocking { CloudSync.planDay(session) }
                assertEquals(original.getInt("rev")+1,readback.getInt("planRev"))
                assertEquals(8,readback.getJSONObject("counts").getInt("exam"))
                assertEquals(2,readback.getJSONObject("counts").getInt("redo"))
            }
        } finally {CloudSync.clear(context)}
    }
}
