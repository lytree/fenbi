package com.lytree.qbank

import android.view.View
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiSelector
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.*
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.calculation.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import kotlinx.coroutines.runBlocking

@RunWith(AndroidJUnit4::class)
class CalculationReplayInstrumentedTest {
    companion object {
        const val ROOT_A="31ef8cdf-c32e-4e45-a1ba-ab981a5f1a11"
        const val ROOT_B="31ef8cdf-c32e-4e45-a1ba-ab981a5f1a12"
    }
    private val ins=InstrumentationRegistry.getInstrumentation()
    private val ctx=ins.targetContext
    private fun session():CloudSync.Session {
        val a=InstrumentationRegistry.getArguments()
        assumeTrue(ctx.packageName.endsWith(".m2stage") && a.getString("studyReplayQa")=="true")
        assertNull(CloudSync.savedIdentity(ctx))
        val url=a.getString("studyBaseUrl")?:error("isolated URL required")
        require(url=="http://127.0.0.1:18864")
        return CloudSync.Session(url,a.getString("studyIdentifier")!!,a.getString("studyAccessToken")!!,Long.MAX_VALUE,a.getString("studyAccountId"))
    }
    private fun q(i:Int)=BasicQuestion("$i",CalculationKind.TWO_DIGIT_ADD_SUB,"${37+i} + 58 =","M3 QA",95.0+i,0,false,CalcTolerance.Exact,TimeTargets(5.0,4.0,3.0))
    private fun payload(gid:String,at:Long,answers:List<BasicAnswerRecord>)=
        StudyCalculationCodec.encode(gid,at,CalculationKind.TWO_DIGIT_ADD_SUB,"M3 QA","fast",answers)
    @Test fun createTwoRootSessionsAndPreviewDistinctReplayQuestions() {
        val session=session()
        val owner=StudyStore.cloudOwner(session)
        val store=StudyStore(QBankDb.get(ctx).writableDatabase)
        val at=System.currentTimeMillis()
        store.complete(owner,ROOT_A,payload(ROOT_A,at,listOf(
            BasicAnswerRecord(q(0),"95",true,4999),BasicAnswerRecord(q(1),"96",true,5000),
            BasicAnswerRecord(q(2),"90",false,5001),BasicAnswerRecord(q(3),"98",true,5001))))
        store.complete(owner,ROOT_B,payload(ROOT_B,at+1,listOf(BasicAnswerRecord(q(4),"90",false,1000))))
        runBlocking {
            val r=StudySyncEngine(store).sync(session,"m3-android-qa")
            assertEquals(2,r.pushed);assertEquals(0,r.pending)
        }
        val roots=CalculationReplay.roots(store.rows(owner))
        assertEquals(3,roots.size);assertEquals(listOf(2,1),CalculationReplay.groups(roots).map{it.roots.size})
        CloudSync.save(ctx,session)
        try {
            openHistory(5) {
                UiTestSync.visible(UiSelector().text("错题/超时复盘"),"M3 复盘入口").click()
                UiTestSync.visible(UiSelector().text("待复盘/未判定"),"选择待复盘").click()
                UiTestSync.visible(UiSelector().textContains("待复盘/未判定 · 3 题"),"三道去重根题")
                UiTestSync.visible(UiSelector().textContains("39 + 58 ="),"错误超时原题")
                UiTestSync.visible(UiSelector().textContains("40 + 58 ="),"正确超时原题")
                UiTestSync.visible(UiSelector().textContains("41 + 58 ="),"跨来源错题")
                android.util.Log.i("StudyM3","Android roots: A=$ROOT_A B=$ROOT_B replay roots=3 groups=2; 4/3 correct 2 overtime")
            }
        } finally { CloudSync.clear(ctx) }
    }

    @Test fun readRemoteReplaysAndRefreshMetState() {
        val session=session()
        val owner=StudyStore.cloudOwner(session)
        val store=StudyStore(QBankDb.get(ctx).writableDatabase)
        runBlocking { StudySyncEngine(store).sync(session,"m3-android-qa-reader") }
        val roots=CalculationReplay.roots(store.rows(owner))
        assertEquals(3,roots.size)
        assertTrue(roots.all{it.state=="met" && it.attempts>=2})
        CloudSync.save(ctx,session)
        try {
            openHistory(8) {
                UiTestSync.visible(UiSelector().text("错题/超时复盘"),"M3 复盘入口").click()
                UiTestSync.visible(UiSelector().text("已达标"),"选择已达标").click()
                UiTestSync.visible(UiSelector().textContains("已达标 · 3 题"),"三道根题达标回读")
                android.util.Log.i("StudyM3","Android cross-device remote replay all three roots met, original answers retained")
            }
        }finally{CloudSync.clear(ctx)}
    }
    private fun openHistory(calcCount:Int,block:()->Unit) {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val current=CloudSync.load(ctx) ?: error("missing QA identity")
            assertEquals(calcCount,runBlocking { CloudSync.planDay(current).getJSONObject("counts").getInt("calc") })
            scenario.onActivity { activity->
                activity.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_recite
                activity.supportFragmentManager.executePendingTransactions()
                activity.findViewById<View>(R.id.calc).performClick()
                activity.supportFragmentManager.executePendingTransactions()
            }
            scenario.onActivity { activity -> assertTrue(activity.findViewById<View>(R.id.btnHistory).performClick()) }
            block()
        }
    }
}
