package com.lytree.qbank

import android.view.View
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.*
import com.lytree.qbank.engine.*
import com.lytree.qbank.ui.MainActivity
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ContrastPracticeInstrumentedTest {
    private val ins=InstrumentationRegistry.getInstrumentation()
    private val ctx=ins.targetContext
    @Test fun actualPlanContrastChoiceAndSelfAssessment() {
        val args=InstrumentationRegistry.getArguments()
        assumeTrue(ctx.packageName.endsWith(".m2stage")&&args.getString("studyContrastQa")=="true")
        assertNull(CloudSync.savedIdentity(ctx))
        val base=args.getString("studyBaseUrl")!!
        require(base=="http://127.0.0.1:18871")
        val session=CloudSync.Session(base,args.getString("studyIdentifier")!!,args.getString("studyAccessToken")!!,Long.MAX_VALUE,args.getString("studyAccountId"))
        val owner=StudyStore.cloudOwner(session)
        val store=ContrastStore(QBankDb.get(ctx).writableDatabase)
        CloudSync.save(ctx,session)
        try {
            runBlocking{assertTrue(ContrastSyncCoordinator.sync(ctx,session)!!.supported)}
            val group=store.catalog(owner)!!.groups.single{it.groupGid=="10f5eab2-4f7b-4921-a46d-08c712d3e78f"}
            assertEquals("workspace",group.source);assertEquals(3L,group.contentRev);assertEquals(3,group.choices.size)
            val a=group.members.single{it.word.contains("甲")}.wordId
            val b=group.members.single{it.word.contains("乙")}.wordId
            fun click(text:String)=assertTrue(UiTestSync.visible(UiSelector().text(text),text).click())
            fun openPlan(count:Int) {
                UiTestSync.visible(UiSelector().textContains("辨析 $count/4"),"今日计划辨析 $count/4")
                assertTrue(UiTestSync.visible(UiSelector().textContains("继续辨析"),"辨析计划推荐").click())
            }
            fun sync(){runBlocking{ContrastSyncCoordinator.sync(ctx,session)}}
            ActivityScenario.launch(MainActivity::class.java).use {
                openPlan(0)
                // The server may recommend another signed group; explicitly choose the QA group.
                UiTestSync.visible(UiSelector().text("遮挡自评"),"推荐词组已打开")
                it.onActivity{ activity->assertTrue(activity.findViewById<View>(R.id.btnBack).performClick()) }
                val label=group.path.joinToString(" / ").ifBlank{group.library}
                val selector=UiSelector().textContains(label)
                val device=androidx.test.uiautomator.UiDevice.getInstance(ins)
                var found=device.findObject(selector)
                repeat(30){ if(!found.exists()){device.swipe(device.displayWidth/2,device.displayHeight*3/4,device.displayWidth/2,device.displayHeight/4,10);found=device.findObject(selector)} }
                assertTrue(UiTestSync.visible(selector,"QA 签名词组").click())
                click("确认选词 · 3 题")
                group.choices.forEachIndexed{idx,q->
                    val option=q.options.single{it.wordId==when(q.correctId){a->b;b->a;else->q.correctId}}
                    click(option.text)
                    UiTestSync.visible(UiSelector().text(if(q.correctId in listOf(a,b))"回答错误"else"回答正确"),"选词反馈")
                    if(idx<2)click("下一题")
                }
                click("返回对照")
                click("遮挡自评")
                click("揭示释义")
                click("换下一词（不计次）")
                click("揭示释义")
                click("不确定")
                click("完成练习")
                UiTestSync.visible(UiSelector().text("练习已保存"),"场次已落盘")
                sync()
                assertEquals(4,runBlocking{CloudSync.planDay(session).getJSONObject("counts").getInt("contrast")})
            }
                        val sessions=store.rows(owner)
            assertEquals(1,sessions.size)
            assertEquals(4,sessions.sumOf{ContrastPracticeStatistics.summarize(it.payload).planCount})
            assertEquals(3,sessions.sumOf{ContrastPracticeStatistics.summarize(it.payload).choiceAnswered})
            assertEquals(1,sessions.sumOf{ContrastPracticeStatistics.summarize(it.payload).choiceCorrect})
            val wrong=ContrastPracticeStatistics.mistakes(owner.key,listOf(group),store.history(owner))
            assertEquals(2,wrong.size);assertTrue(wrong.all{it.occurrences==1})
            android.util.Log.i("StudyM5","Android actual contrast sessions "+sessions.joinToString{it.gid}+" plan=4 choice=1/3 directional errors=2")
        }finally{CloudSync.clear(ctx)}
    }
}