package com.lytree.qbank

import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.*
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.ReportActivity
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
    @Test fun realPlanRecommendationStartsAndSubmitsPartialPaperThenRefreshes() {
        qa()
        val id=9_987_990_000L
        val db=QBankDb.get(context)
        val sql=db.writableDatabase
        assertEquals(0,db.countRecords())
        sql.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,'M2 QA synthetic',?,0,'exam','GENERAL')",arrayOf(id,System.currentTimeMillis()))
        repeat(3){ i ->
            val q=id+100+i
            sql.execSQL("INSERT INTO questions(id,type,stem,material,options,answer,analysis,score) VALUES(?,'single',?,'',?,'A','解析',1)",
                arrayOf(q,"M2 QA question $i","""[{"key":"A","text":"甲计划$i"},{"key":"B","text":"乙计划$i"}]"""))
            sql.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,?)",arrayOf(id,q,i))
        }
        val owner=StudyStore.currentOwner(context)
        val state=PlanState(null)
        state.putDraft(null,payload(),false)
        db.setSyncState("study_plan:"+owner.key,state.serialize())
        ActivityScenario.launch(MainActivity::class.java).use {
            val plan=UiTestSync.visible(UiSelector().textContains("刷题 0/3"),"今日计划初始零计数")
            assertTrue(plan.text.contains("继续刷题 3 题"))
            assertTrue(plan.click())
            val activity=UiTestSync.awaitActivity(ExamActivity::class.java,"从计划推荐进入真实答题")
            assertTrue(UiTestSync.visible(UiSelector().text("甲计划0"),"第一题选项").click())
            assertTrue(UiTestSync.visible(UiSelector().text("甲计划1"),"第二题选项").click())
            UiTestSync.visible(UiSelector().text("甲计划2"),"第三题未答")
            // Summary card is partly recycled by the pager on this viewport; open the real answer-card action.
            UiTestSync.main { assertTrue(activity.findViewById<android.view.View>(R.id.btnCard).performClick()) }
            UiTestSync.await("答题卡交卷") { UiTestSync.main { android.view.inspector.WindowInspector.getGlobalWindowViews().any { w -> w.findViewById<android.view.View>(R.id.btnSubmit)?.isShown==true } } }
            UiTestSync.main { assertTrue(android.view.inspector.WindowInspector.getGlobalWindowViews().mapNotNull{w->w.findViewById<android.view.View>(R.id.btnSubmit)}.first{v->v.isShown}.performClick()) }
            UiTestSync.visible(UiSelector().text("确认交卷"),"确认交卷")
            assertTrue(UiTestSync.visible(UiSelector().text("仍然交卷").clickable(true),"保留空答交卷").click())
            UiTestSync.awaitActivity(ReportActivity::class.java,"交卷后报告")
            val record=db.listRecords().single { r->r.isDone }
            assertEquals(2,record.answeredCount)
            assertEquals("paper_practice",record.preset)
            device.pressBack()
            UiTestSync.awaitActivity(MainActivity::class.java,"返回学习中心")
            val updated=UiTestSync.visible(UiSelector().textContains("刷题 2/3"),"实际作答计数刷新")
            assertTrue(updated.text.contains("继续刷题 1 题"))
            assertEquals(2,db.listRecords().single { r->r.isDone }.answeredCount)
            // Delete the precise synthetic record and refresh; it must be removed from daily count.
            db.deleteRecord(record.id)
            it.onActivity { a-> a.supportFragmentManager.fragments.filterIsInstance<com.lytree.qbank.ui.Refreshable>().forEach { f->f.refresh() } }
            UiTestSync.visible(UiSelector().textContains("刷题 0/3"),"删除后计划回算")
            android.util.Log.i("StudyM2","real recommendation -> UI 2 answered, 1 blank -> submit -> 2/3, deletion -> 0/3")
        }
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
                UiTestSync.visible(UiSelector().textContains("旧服务 · 本机暂存"),"M1 兼容状态")
            }
            val reopened=PlanState(db.syncState(key))
            assertEquals(pending,reopened.pending)
            assertEquals(before,reopened.batch().toString())
            assertEquals(0L,reopened.cursor)
            android.util.Log.i("StudyM2","M1 center: durable plan pending, no filtered requests, cursor=0")
        } finally {CloudSync.clear(context)}
    }
    @Test fun newServerPlanLostResponseAndAndroidCounts() {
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
            // Intentionally discard receipt. The real PlanView must resend the exact durable key and body.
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
                val visible=UiTestSync.visible(UiSelector().textContains("刷题 8/10"),"Android 端核账")
                val text=visible.text
                assertTrue(text,text.contains("重练 2/2") && text.contains("继续刷题 2 题"))
                assertTrue(text,text.contains("M2 Android"))
                val confirmed=PlanState(db.syncState(key))
                assertNull(confirmed.pending)
                assertTrue(confirmed.cursor>0)
                assertEquals(original.getInt("rev")+1,confirmed.latest!!.getInt("rev"))
                android.util.Log.i("StudyM2","Android replay durable state once; 8/10+2/2, complete 1/2, remaining 2, rev=${confirmed.latest!!.getInt("rev")}")
            }
        } finally {CloudSync.clear(context)}
    }
}
