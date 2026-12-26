package com.lytree.qbank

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
class StudyRestoreInstrumentedTest {
    @Test fun actualCenterHeadAheadPausesAndRetainsLocalBatch(){
        val ins=InstrumentationRegistry.getInstrumentation()
        val ctx=ins.targetContext
        val a=InstrumentationRegistry.getArguments()
        assumeTrue(ctx.packageName.endsWith(".m2stage")&&a.getString("studyRestoreQa")=="true")
        assertNull(CloudSync.savedIdentity(ctx))
        val url=a.getString("studyBaseUrl")!!
        require(url.matches(Regex("http://127[.]0[.]0[.]1:1887[5-9]")))
        val session=CloudSync.Session(url,a.getString("studyIdentifier")!!,a.getString("studyAccessToken")!!,Long.MAX_VALUE,a.getString("studyAccountId"))
        val owner=StudyStore.cloudOwner(session)
        val db=QBankDb.get(ctx)
        val store=StudyStore(db.writableDatabase)
        CloudSync.save(ctx,session)
        try {
            val capability=runBlocking{CloudSync.syncStatus(session,0)}
            val f=capability.getJSONObject("studyFeatures")
            val generation=f.getString("restoreGeneration")
            val cursor=f.getJSONObject("entityHeads").getString("calc_session").toLong()+100
            StudyRestoreGuard.verify(db,owner,capability)
            // Simulated local confirmed-ahead checkpoint (isolated package only); never alters service.
            db.writableDatabase.execSQL("INSERT OR REPLACE INTO study_cursors(owner,cursor) VALUES(?,?)",arrayOf(owner.key,cursor))
            val gid=UUID.randomUUID().toString()
            val q=BasicQuestion("qa",CalculationKind.TWO_DIGIT_ADD_SUB,"37 + 58 =","M7 QA",95.0,0,false,CalcTolerance.Exact,TimeTargets(5.0,4.0,3.0))
            val payload=StudyCalculationCodec.encode(gid,System.currentTimeMillis(),q.kind,q.title,"fast",listOf(BasicAnswerRecord(q,"95",true,4999)))
            store.complete(owner,gid,payload)
            val original=store.nextBatch(owner)!!
            repeat(2){
                assertTrue(runCatching{runBlocking{StudySyncCoordinator.sync(ctx,session)}}.exceptionOrNull() is StudyRestoreGuard.Paused)
                assertTrue(StudyRestoreGuard.blocked(db,owner))
                assertEquals(cursor,store.cursor(owner))
                val pending=store.nextBatch(owner)!!
                assertEquals(original.key,pending.key);assertEquals(original.items.toString(),pending.items.toString())
                assertEquals(0,store.row(owner,gid)!!.rev)
                assertEquals(generation,db.syncState("study_generation:"+owner.key))
            }
            val center=runBlocking{CloudSync.syncStatus(session,0)}
            assertEquals(cursor-100,center.getJSONObject("studyFeatures").getJSONObject("entityHeads").getString("calc_session").toLong())
            ActivityScenario.launch(MainActivity::class.java).use{
                UiTestSync.visible(UiSelector().textContains("已暂停"),"真实学习中心暂停提示")
            }
            android.util.Log.i("StudyM7","Actual center confirmed rollback guard: preserved cursor=$cursor pending=1 fixed batch; center unchanged")
        }finally{CloudSync.clear(ctx)}
    }
}