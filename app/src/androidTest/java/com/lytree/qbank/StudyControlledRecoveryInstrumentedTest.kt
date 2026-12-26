package com.lytree.qbank

import android.widget.TextView
import android.view.View
import android.view.ViewGroup
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.*
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.calculation.*
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class StudyControlledRecoveryInstrumentedTest {
    private val ins=InstrumentationRegistry.getInstrumentation()
    private val ctx=ins.targetContext
    private fun session():CloudSync.Session{
        val a=InstrumentationRegistry.getArguments()
        assumeTrue(ctx.packageName.endsWith(".m2stage")&&a.getString("studyControlledRecoveryQa")=="true")
        assertNull(CloudSync.savedIdentity(ctx))
        val base=a.getString("studyBaseUrl")!!
        require(base.matches(Regex("http://127[.]0[.]0[.]1:188[0-9]{2}"))&&base!="http://127.0.0.1:18859")
        return CloudSync.Session(base,a.getString("studyIdentifier")!!,a.getString("studyAccessToken")!!,Long.MAX_VALUE,a.getString("studyAccountId"))
    }
    private fun click(label:String){
        fun find(v:View):TextView?{
            if(v is TextView&&v.text.toString()==label&&v.isClickable&&v.isEnabled&&v.isShown)return v
            if(v is ViewGroup)for(i in 0 until v.childCount)find(v.getChildAt(i))?.let{return it}
            return null
        }
        UiTestSync.await(label){UiTestSync.main{android.view.inspector.WindowInspector.getGlobalWindowViews().any{find(it)!=null}}}
        UiTestSync.main{
            val v=android.view.inspector.WindowInspector.getGlobalWindowViews().firstNotNullOf{find(it)}
            v.requestRectangleOnScreen(android.graphics.Rect(0,0,v.width,v.height),true)
            assertTrue(v.performClick())
        }
    }
    private fun seedLocalRollback(s:CloudSync.Session):Pair<StudyRecoveryStore,StudyControlledRecovery.Center>{
        val o=StudyStore.cloudOwner(s)
        val db=QBankDb.get(ctx)
        val center=runBlocking{StudyControlledRecovery.center(CloudSync.syncStatus(s,0))}
        db.setSyncState("study_generation:"+o.key,UUID.randomUUID().toString())
        db.setSyncState("study_restore_pause:"+o.key,"true")
        db.setSyncState(SyncEngine.KEY_CURSOR,"444444")
        db.writableDatabase.execSQL("INSERT OR REPLACE INTO study_cursors(owner,cursor) VALUES(?,?)",arrayOf(o.key,center.heads.getValue("calc_session")+100))
        return StudyRecoveryStore(db.writableDatabase,o) to center
    }
    @Test fun actualUiCancelThenConfirmAndSecondRecovery(){
        val s=session();CloudSync.save(ctx,s)
        try {
            val(store,center)=seedLocalRollback(s)
            val old=store.snapshot()
            ActivityScenario.launch(MainActivity::class.java).use {
                UiTestSync.visible(UiSelector().textContains("已暂停"),"学习中心暂停状态")
                click("恢复核对")
                UiTestSync.visible(UiSelector().textContains("没有旧待发"),"实际核对五流")
                click("生成保护备份")
                UiTestSync.visible(UiSelector().textContains("保护备份已写入并校验"),"本机保护备份")
                click("确认安全重拉")
                UiTestSync.visible(UiSelector().text("从中心安全重拉学习记录？"),"明确二次确认")
                click("取消")
                assertTrue(store.paused());assertEquals(old,store.snapshot())
                // Re-enter confirmation after cancellation: only now authorize a commit.
                click("确认安全重拉")
                click("确认重拉")
                UiTestSync.await("真实中心五流已原子切换",60000){!store.paused()}
                assertEquals(center.heads,store.cursors());assertEquals(center.generation,store.generation())
                assertEquals("444444",QBankDb.get(ctx).syncState(SyncEngine.KEY_CURSOR))
                assertTrue(java.io.File(ctx.filesDir,"study-recovery").listFiles()!!.any{it.extension=="json"&&it.length()>0})
            }
            // Recreated Activity and a second synthetic generation mismatch, never re-use a previous unconfirmed staging state.
            seedLocalRollback(s)
            val check=runBlocking{StudyControlledRecovery.inspect(ctx)}
            val backup=runBlocking{StudyControlledRecovery.backup(ctx,check)}
            assertTrue(runCatching{runBlocking{StudyControlledRecovery.recover(ctx,backup,false)}}.isFailure)
            assertTrue(store.paused())
            runBlocking{StudyControlledRecovery.recover(ctx,backup,true)}
            assertFalse(store.paused());assertEquals(center.heads,store.cursors())
            assertEquals("444444",QBankDb.get(ctx).syncState(SyncEngine.KEY_CURSOR))
            android.util.Log.i("StudyM7Recovery","Real controlled recovery: UI cancel then commit, second recovery checks five heads, ordinary cursor unchanged")
        }finally{CloudSync.clear(ctx)}
    }
    @Test fun actualReceiptLookupNeverReleasesOldBatch(){
        val s=session();CloudSync.save(ctx,s)
        try{
            val(store,center)=seedLocalRollback(s)
            val o=StudyStore.cloudOwner(s)
            val local=StudyStore(QBankDb.get(ctx).writableDatabase)
            val gid=UUID.randomUUID().toString()
            val q=BasicQuestion("q",CalculationKind.TWO_DIGIT_ADD_SUB,"37+58=","M7 QA",95.0,0,false,CalcTolerance.Exact,TimeTargets(5.0,4.0,3.0))
            local.complete(o,gid,StudyCalculationCodec.encode(gid,System.currentTimeMillis(),q.kind,q.title,"fast",listOf(BasicAnswerRecord(q,"95",true,1000))))
            val original=local.nextBatch(o)!!
            val raw=store.snapshot()
            val checked=runBlocking{StudyControlledRecovery.inspect(ctx)}
            assertTrue(checked.blockers.isNotEmpty())
            val backup=runBlocking{StudyControlledRecovery.backup(ctx,checked)}
            val receipts=runBlocking{StudyControlledRecovery.receipts(ctx,checked)}
            assertEquals("missing",receipts.single().status)
            assertTrue(runCatching{runBlocking{StudyControlledRecovery.recover(ctx,backup,true)}}.isFailure)
            assertEquals(raw,store.snapshot());assertTrue(store.paused())
            assertEquals(original.key,local.nextBatch(o)!!.key);assertEquals(original.items.toString(),local.nextBatch(o)!!.items.toString())
            assertEquals(center,runBlocking{StudyControlledRecovery.center(CloudSync.syncStatus(s,0))})
            ActivityScenario.launch(MainActivity::class.java).use {
                click("恢复核对")
                UiTestSync.visible(UiSelector().textContains("存在待处理"),"保留待发提示")
                click("生成保护备份")
                UiTestSync.visible(UiSelector().textContains("保护备份已写入并校验"),"待发保护备份")
                val ui=UiTestSync.visible(UiSelector().text("确认安全重拉"),"恢复按钮明确禁用")
                assertFalse(ui.isEnabled)
                click("只读核对待发回执")
                UiTestSync.visible(UiSelector().textContains("missing"),"实际只读回执状态")
            }
            assertEquals(original.key,local.nextBatch(o)!!.key)
            android.util.Log.i("StudyM7Recovery","Real read-only missing receipt and blocked UI: fixed batch retained, server head unchanged")
        }finally{CloudSync.clear(ctx)}
    }
    @Test fun actualPausedBusinessWritesAreBlockedBeforeNetwork(){
        val s=session();CloudSync.save(ctx,s)
        try {
            val(store,center)=seedLocalRollback(s)
            val o=StudyStore.cloudOwner(s)
            val raw=store.snapshot()
            runBlocking {
                assertTrue(runCatching{RecordSyncCoordinator.sync(ctx,s)}.exceptionOrNull() is StudyRestoreGuard.Paused)
                assertTrue(runCatching{StudySyncCoordinator.sync(ctx,s)}.exceptionOrNull() is StudyRestoreGuard.Paused)
                val export=StudyExportHttpTransport(ctx,s,o){StudyStore.currentOwner(ctx).key}
                val blocked=runCatching{export.submit("{}",UUID.randomUUID().toString())}.exceptionOrNull()
                assertEquals("STUDY_RESTORE_PAUSED",(blocked as? com.lytree.qbank.engine.StudyExportFailure)?.code)
                val cancel=runCatching{export.cancel(UUID.randomUUID().toString())}.exceptionOrNull()
                assertEquals("STUDY_RESTORE_PAUSED",(cancel as? com.lytree.qbank.engine.StudyExportFailure)?.code)
                assertEquals(center,StudyControlledRecovery.center(CloudSync.syncStatus(s,0)))
            }
            assertEquals(raw,store.snapshot());assertTrue(store.paused())
            android.util.Log.i("StudyM7Recovery","Real paused ordinary+study sync and export submit/cancel blocked locally; five heads unchanged")
        }finally{CloudSync.clear(ctx)}
    }
    @Test fun actualLegacyAfterWitnessedGenerationPausesWhileFirstLegacyConnectionWorks(){
        val s=session();require(s.baseUrl=="http://127.0.0.1:18881")
        CloudSync.save(ctx,s)
        try {
            val o=StudyStore.cloudOwner(s);val db=QBankDb.get(ctx)
            val before=runBlocking{CloudSync.syncStatus(s,0)}
            assertTrue(before.optJSONObject("studyFeatures")?.optString("restoreGeneration").isNullOrBlank())
            runBlocking{StudyWriteGate.verify(ctx,s)}
            assertFalse(StudyRestoreGuard.blocked(db,o))
            // Only isolated device witness is synthesized; actual M1 response lacks generation.
            db.setSyncState("study_generation:"+o.key,UUID.randomUUID().toString())
            val local=StudyStore(db.writableDatabase)
            val gid=UUID.randomUUID().toString()
            val q=BasicQuestion("q",CalculationKind.TWO_DIGIT_ADD_SUB,"37+58=","M7 QA",95.0,0,false,CalcTolerance.Exact,TimeTargets(5.0,4.0,3.0))
            local.complete(o,gid,StudyCalculationCodec.encode(gid,System.currentTimeMillis(),q.kind,q.title,"fast",listOf(BasicAnswerRecord(q,"95",true,1000))))
            val fixed=local.nextBatch(o)!!
            val cursor=local.cursor(o)
            assertTrue(runCatching{runBlocking{StudyWriteGate.verify(ctx,s)}}.exceptionOrNull() is StudyRestoreGuard.Paused)
            assertTrue(runCatching{runBlocking{StudySyncCoordinator.sync(ctx,s)}}.exceptionOrNull() is StudyRestoreGuard.Paused)
            assertEquals(cursor,local.cursor(o));assertEquals(fixed.key,local.nextBatch(o)!!.key);assertEquals(fixed.items.toString(),local.nextBatch(o)!!.items.toString())
            assertTrue(StudyRestoreGuard.blocked(db,o))
            val after=runBlocking{CloudSync.syncStatus(s,0)}
            assertEquals(before.optString("latestSeq"),after.optString("latestSeq"))
            android.util.Log.i("StudyM7Recovery","A15 old v1.10.11 actual status: first legacy accepts, G1 witness then absent generation pauses and preserves old batch")
        }finally{CloudSync.clear(ctx)}
    }
}