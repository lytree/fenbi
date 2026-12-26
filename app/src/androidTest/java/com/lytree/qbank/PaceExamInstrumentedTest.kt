package com.lytree.qbank

import android.content.Intent
import android.view.View
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.*
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.ReportActivity
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import kotlinx.coroutines.runBlocking

/** Isolated real M4 UI with a published synthetic server paper, no production credentials. */
@RunWith(AndroidJUnit4::class)
class PaceExamInstrumentedTest {
    @Test fun actualControlledExamProducesParentAndResult() {
        val ins=InstrumentationRegistry.getInstrumentation()
        val ctx=ins.targetContext
        val args=InstrumentationRegistry.getArguments()
        assumeTrue(ctx.packageName.endsWith(".m2stage") && args.getString("studyPaceQa")=="true")
        assertNull(CloudSync.savedIdentity(ctx))
        val base=args.getString("studyBaseUrl")!!
        require(base=="http://127.0.0.1:18865")
        val session=CloudSync.Session(base,args.getString("studyIdentifier")!!,args.getString("studyAccessToken")!!,Long.MAX_VALUE,args.getString("studyAccountId"))
        val owner=StudyStore.cloudOwner(session)
        val db=QBankDb.get(ctx)
        val store=PaceStore(db.writableDatabase)
        CloudSync.save(ctx,session)
        try {
            val paper=runBlocking {
                PaceSyncCoordinator.sync(ctx,session)
                assertTrue(PaceSyncCoordinator.available(ctx))
                CloudSync.fetchPaper(session,"b2976d01-8b53-4193-9da1-df3f8b24cea8").paper
            }
            assertEquals(3,paper.questions.size)
            val profile=store.profiles(owner.key).single{it.name=="M4 Web"}
            assertEquals(2,profile.profileRev)
            val existing=db.listRecords().firstOrNull{it.isOngoing && store.draft(owner.key,it.id)!=null}
            val rid=existing?.paperId?:db.importSets(listOf(SetImport("M4 QA only","server",listOf(paper),gid=paper.setGid)),replace=false,logChanges=false).single().papers.single().paperId
            val intent=Intent(ctx,ExamActivity::class.java).putExtra(ExamActivity.EXTRA_PAPER_ID,rid)
                .putExtra(ExamActivity.EXTRA_NEW_SESSION,existing==null).putExtra(ExamActivity.EXTRA_PACE_CONFIGURE,existing==null)
                .putExtra(ExamActivity.EXTRA_SESSION_PRESET,"paper_practice")
            existing?.let{intent.putExtra(ExamActivity.EXTRA_CLIENT_SESSION_ID,it.clientSessionId)}
            ActivityScenario.launch<ExamActivity>(intent).use { scenario ->
                if(existing==null) {
                    assertTrue(UiTestSync.visible(UiSelector().text("M4 Web"),"选择真实中心配时模板").click())
                    assertTrue(UiTestSync.visible(UiSelector().text("开始控时"),"按题号分配模块").click())
                }
                UiTestSync.await("实际控时条显示"){ UiTestSync.main {
                    android.view.inspector.WindowInspector.getGlobalWindowViews().any { it.findViewById<View>(R.id.tvPace)?.isShown==true }
                }}
                val recordId=db.listRecords().first{it.isOngoing}.id
                if(existing==null) {
                    val first=paper.questions[0].options.first{it.key=="A"}.text
                    assertTrue(UiTestSync.visible(UiSelector().text(first),"真实第一题").click())
                    scenario.onActivity { assertTrue(it.findViewById<View>(R.id.btnCard).performClick()) }
                    Thread.sleep(500)
                    scenario.onActivity { assertTrue(it.findViewById<View>(R.id.btnClose).performClick()) }
                    scenario.moveToState(Lifecycle.State.CREATED)
                    UiTestSync.await("后台控时检查点已落库"){store.draft(owner.key,recordId)?.checkpoint?.wasActive==false}
                    val before=store.draft(owner.key,recordId)!!.checkpoint
                    Thread.sleep(1200)
                    val stopped=store.draft(owner.key,recordId)!!.checkpoint
                    assertEquals(before.activeMs,stopped.activeMs)
                    assertTrue(before.navigationMs>=300L)
                    scenario.moveToState(Lifecycle.State.RESUMED)
                    UiTestSync.awaitActivity(ExamActivity::class.java,"前台恢复控时")
                    val second=paper.questions[1].options.first{it.key=="A"}.text
                    assertTrue(UiTestSync.visible(UiSelector().text(second),"真实第二题").click())
                }else {
                    assertEquals(existing.id,recordId)
                    assertTrue(store.draft(owner.key,recordId)!!.checkpoint.navigationMs>=300L)
                    assertEquals(2,store.draft(owner.key,recordId)!!.checkpoint.config.template.profileRev)
                }
                // Leave one item unanswered intentionally; report must keep its timing and blank classification.
                scenario.onActivity { assertTrue(it.findViewById<View>(R.id.btnCard).performClick()) }
                UiTestSync.await("答题卡交卷"){UiTestSync.main{android.view.inspector.WindowInspector.getGlobalWindowViews().any{it.findViewById<View>(R.id.btnSubmit)?.isShown==true}}}
                UiTestSync.main{assertTrue(android.view.inspector.WindowInspector.getGlobalWindowViews().mapNotNull{it.findViewById<View>(R.id.btnSubmit)}.first{it.isShown}.performClick())}
                UiTestSync.visible(UiSelector().text("确认交卷"),"交卷确认")
                assertTrue(UiTestSync.visible(UiSelector().text("仍然交卷"),"确认保留空答交卷").click())
                UiTestSync.awaitActivity(ReportActivity::class.java,"控时报告随真实交卷进入")
                val record=db.listRecords().single{it.isDone}
                assertEquals(2,record.answeredCount)
                UiTestSync.visible(UiSelector().text("控时报告"),"成绩页控时报告入口").click()
                UiTestSync.visible(UiSelector().text("模块控时报告"),"模块报告")
                runBlocking {
                    RecordSyncCoordinator.sync(ctx,session)
                    PaceSyncCoordinator.sync(ctx,session)
                }
                val gid=db.gidOf("record",record.id)!!
                val remote=store.result(owner.key,gid)!!
                val map=remote.getJSONArray("questionMap")
                assertEquals(3,map.length());assertEquals(paper.questions.map{it.gid},(0 until map.length()).map{map.getJSONObject(it).getString("questionGid")})
                val times=remote.getJSONArray("itemTimes")
                val sum=(0 until times.length()).sumOf{times.getJSONObject(it).getLong("durationMs")}
                assertEquals(sum+remote.getLong("navigationMs"),remote.getLong("activeMs"))
                val check=store.draft(owner.key,record.id)!!
                assertEquals("synced",check.state)
                android.util.Log.i("StudyM4","parent=$gid result=${check.checkpoint.resultGid} active=${remote.getLong("activeMs")} nav=${remote.getLong("navigationMs")} sections=${check.checkpoint.sectionTotals()}")
            }
        } finally {CloudSync.clear(ctx)}
    }
}
