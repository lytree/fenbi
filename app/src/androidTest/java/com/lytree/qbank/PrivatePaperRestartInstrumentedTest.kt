package com.lytree.qbank

import android.content.Intent
import android.view.View
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.lytree.qbank.data.ai.*
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.paper.PrivatePaperPracticeActivity
import com.lytree.qbank.ui.record.RecordLauncher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Split-run QA: host force-stops the disposable package and disconnects only the isolated reverse between stages. */
@RunWith(AndroidJUnit4::class)
class PrivatePaperRestartInstrumentedTest {
    private val ins=InstrumentationRegistry.getInstrumentation()
    private val ctx=ins.targetContext
    private val args=InstrumentationRegistry.getArguments()
    private val db=QBankDb.get(ctx)
    private val pref=ctx.getSharedPreferences("private_restart_qa",0)
    private val device=UiDevice.getInstance(ins)
    private val base="http://127.0.0.1:38630"
    private fun guarded(stage:String){
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&args.getString("privateRestartQa")==stage&&args.getString("base")==base)
    }
    private fun clickText(text:String)=assertTrue("click: "+text,UiTestSync.visible(UiSelector().text(text),text).click())
    private fun dialogClick(text:String){
        fun find(v:View):android.widget.TextView?{
            if(v is android.widget.TextView&&v.text.toString()==text&&v.isClickable&&v.isEnabled&&v.isShown)return v
            if(v is android.view.ViewGroup)for(i in 0 until v.childCount)find(v.getChildAt(i))?.let{return it}
            return null
        }
        UiTestSync.await("实际弹窗按钮 "+text){UiTestSync.main{android.view.inspector.WindowInspector.getGlobalWindowViews().any{find(it)!=null}}}
        UiTestSync.main{val v=android.view.inspector.WindowInspector.getGlobalWindowViews().firstNotNullOf{find(it)};assertTrue(v.performClick())}
    }
    private fun openPaper(pid:Long):PrivatePaperPracticeActivity{
        val main=ins.startActivitySync(Intent(ctx,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        UiTestSync.awaitActivity(MainActivity::class.java,"题库首页")
        UiTestSync.main{main.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_papers;main.supportFragmentManager.executePendingTransactions()}
        val name=db.getPaper(pid)!!.name
        if(!device.findObject(UiSelector().text(name)).exists())UiTestSync.visible(UiSelector().description("展开套卷"),"展开套卷").click()
        UiTestSync.visible(UiSelector().text(name),"真实主观题试卷").longClick()
        clickText("纸质答卷练习（不限时）")
        return UiTestSync.awaitActivity(PrivatePaperPracticeActivity::class.java,"真实纸质练习")
    }
    private fun resume():PrivatePaperPracticeActivity{
        val rid=pref.getLong("rid",0);assertTrue(rid>0)
        val record=db.recordById(rid)!!
        val main=ins.startActivitySync(Intent(ctx,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        UiTestSync.awaitActivity(MainActivity::class.java,"学习端首页")
        UiTestSync.main{RecordLauncher.open(main,db,record,CoroutineScope(Dispatchers.Main))}
        return UiTestSync.awaitActivity(PrivatePaperPracticeActivity::class.java,"从真实记录入口续做")
    }
    private fun pending():Pair<PrivatePaperLocalScope.Value,PrivatePageOutbox.Pending>{
        val rid=pref.getLong("rid",0);val qid=db.sessionQuestions(rid).single().id
        val l=PrivatePaperLocalScope.resolve(ctx,rid,qid)
        return l to PrivatePageOutbox(ctx).list(l.owner,l.record,l.question).single()
    }
    private fun shot(name:String)=assertTrue(device.takeScreenshot(File(ctx.getExternalFilesDir(null),name)))
    @Test fun stageWithRealSystemDocumentsPicker(){
        guarded("stage");assertNull(CloudSync.savedIdentity(ctx))
        val s=runBlocking{CloudSync.login(ctx,base,args.getString("identifier")!!,args.getString("password")!!)}
        val pid=runBlocking{val catalog=CloudSync.pullCatalog(s);db.applyCatalog(catalog)
            val repository=com.lytree.qbank.data.offline.PaperDownloads.bindSession(ctx,s)
            requireNotNull(repository.enqueuePaper("qa-paper"))
            kotlinx.coroutines.withTimeout(60_000){repository.awaitIdle(listOf("qa-paper"))}
            require(db.findDownloadTask("qa-paper")?.state==com.lytree.qbank.data.offline.DownloadTask.STATE_DOWNLOADED)
            requireNotNull(db.paperIdByGid("qa-paper"))}
        val a=openPaper(pid)
        UiTestSync.visible(UiSelector().textContains("中心已接收 0/0"),"中心已确认真实记录")
        val rid=db.findOngoingSessionForLaunch(pid,"private-paper","practice","paper_practice")!!.first
        pref.edit().putLong("rid",rid).commit()
        clickText("选择PNG / JPEG原稿")
        UiTestSync.await("系统文件选择器"){device.currentPackageName!=ctx.packageName}
        val filename="fenbi-private-qa-restart.png"
        var item=device.findObject(UiSelector().descriptionStartsWith(filename))
        if(!item.waitForExists(2500)){
            val roots=listOf("Show roots","显示根目录","打开方式","Show roots menu").map{device.findObject(UiSelector().descriptionContains(it))}
                .firstOrNull{it.exists()}
            roots?.click()
            val downloads=listOf("Downloads","Download","下载内容","下载").map{device.findObject(UiSelector().text(it))}.firstOrNull{it.waitForExists(1000)}
            downloads?.click()
            item=device.findObject(UiSelector().descriptionStartsWith(filename))
        }
        assertTrue("必须在真实系统选择器选择已知合成下载文件",item.waitForExists(10000))
        assertTrue(item.click())
        UiTestSync.visible(UiSelector().textContains("本机加密待发"),"系统选择返回原稿已加密保留")
        val (l,p)=pending();assertEquals(args.getString("hash"),p.hash)
        assertNull(PrivatePageOutbox(ctx).pickerTicket(l.owner,l.record))
        assertTrue(runBlocking{PrivateAnswerPagesClient(ctx).manifest(l.record,l.question)!!.pages.isEmpty()})
        pref.edit().putString("id",p.id).putString("sha",p.hash).commit()
        shot("private-restart-stage.png")
        // Leave the authenticated original owner and encrypted outbox intact for host-managed kill/offline test.
        UiTestSync.finishMatching{it is PrivatePaperPracticeActivity||it is MainActivity}
    }
    @Test fun afterForceStopOfflineShowsSameEncryptedPageAndNoUpload(){
        guarded("offline")
        val a=resume()
        UiTestSync.visible(UiSelector().textContains("本机加密待发"),"重启离线待发恢复",30000)
        val (l,p)=pending()
        assertEquals(pref.getString("id",""),p.id);assertEquals(pref.getString("sha",""),p.hash)
        val raw=PrivatePageOutbox(ctx).load(l.owner,l.record,l.question,p.id).image
        assertEquals(p.bytes,raw.size);assertEquals(0x89,raw.first().toInt() and 255)
        assertTrue(PrivatePageOutbox(ctx).list(l.owner+"-other",l.record,l.question).isEmpty())
        UiTestSync.await("离线禁用上传与交卷",30000){UiTestSync.main{!a.findViewById<View>(R.id.send).isEnabled&&!a.findViewById<View>(R.id.submit).isEnabled}}
        assertTrue(UiTestSync.main{!a.findViewById<View>(R.id.picker).isShown})
        shot("private-restart-offline.png")
        UiTestSync.finishMatching{it is PrivatePaperPracticeActivity||it is MainActivity}
    }
    @Test fun reconnectRequiresExplicitSendAndConfirmsSameId(){
        guarded("reconnect")
        val activity=resume()
        UiTestSync.visible(UiSelector().textContains("中心已接收 0/0"),"重连实际目录仍未上传",30000)
        val(l,p)=pending();assertEquals(pref.getString("id",""),p.id)
        assertTrue(runBlocking{PrivateAnswerPagesClient(ctx).manifest(l.record,l.question)!!.pages.isEmpty()})
        UiTestSync.await("明确上传已启用"){UiTestSync.main{activity.findViewById<View>(R.id.send).isEnabled}}
        UiTestSync.main{val v=activity.findViewById<View>(R.id.send);v.requestRectangleOnScreen(android.graphics.Rect(0,0,v.width,v.height),true);assertTrue(v.performClick())};dialogClick("取消")
        assertTrue(runBlocking{PrivateAnswerPagesClient(ctx).manifest(l.record,l.question)!!.pages.isEmpty()})
        UiTestSync.main{assertTrue(activity.findViewById<View>(R.id.send).performClick())};dialogClick("确认上传")
        UiTestSync.visible(UiSelector().textContains("中心已接收 1/1"),"明确授权原稿收件")
        val m=runBlocking{PrivateAnswerPagesClient(ctx).manifest(l.record,l.question)!!}
        assertEquals(p.id,m.pages.single().id);assertEquals(p.hash,m.pages.single().sha256)
        assertTrue(PrivatePageOutbox(ctx).list(l.owner,l.record,l.question).isEmpty())
        UiTestSync.main{assertTrue(activity.findViewById<View>(R.id.submit).performClick())};dialogClick("核对并交卷")
        UiTestSync.await("真实原稿交卷冻结",45000){runBlocking{PrivateAnswerPagesClient(ctx).manifest(l.record,l.question)?.frozenAnswerRev?:0}>0}
        assertEquals(0.0,db.getRecord(l.localRecord)!!.score,0.0);assertTrue(db.getRecord(l.localRecord)!!.results.single().pendingReview)
        UiTestSync.finishMatching{it is PrivatePaperPracticeActivity||it is MainActivity||it is com.lytree.qbank.ui.ReportActivity}
        CloudSync.clear(ctx)
    }
}
