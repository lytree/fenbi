package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.graphics.Rect
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.ai.*
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.ReportActivity
import com.lytree.qbank.ui.paper.PrivatePaperPracticeActivity
import com.lytree.qbank.ui.record.PrivateMixedTransferActivity
import com.lytree.qbank.ui.record.RecordLauncher
import com.google.android.material.bottomnavigation.BottomNavigationView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/** Only the disposable bankqa app + isolated QA proxy. Host removes its reverse and force-stops
 * between stages; the first real original PUT is committed upstream but its receipt is withheld.
 * No direct API writes of answers/pages, no model, and no fake local/session state. */
@RunWith(AndroidJUnit4::class)
class NativeMixedOfflineInstrumentedTest {
    private val inst=InstrumentationRegistry.getInstrumentation()
    private val ctx=ApplicationProvider.getApplicationContext<Context>()
    private val args=InstrumentationRegistry.getArguments()
    private val device=UiDevice.getInstance(inst)
    private val db=QBankDb.get(ctx)
    private val pref=ctx.getSharedPreferences("mixed_offline_qa",0)
    private val base="http://127.0.0.1:38635"
    private val questionGids=listOf("qa-question","qa-single","qa-multi","qa-judge","qa-single2","qa-multi2","qa-judge2","qa-single3","qa-multi3","qa-question2")
    private val expected=listOf("","A","A,C","T","B","B,C","F","A","C","") // 6 correct, 2 deliberately incorrect; two actual originals
    private fun guard(stage:String){
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&args.getString("mixedOfflineQa")==stage&&args.getString("base")==base)
        assertTrue(PrivateMixedPracticeRules.enabled(ctx));assertTrue(PrivateMixedTransferActivity.enabled(ctx))
    }
    private fun launchMain():MainActivity {
        val main=inst.startActivitySync(Intent(ctx,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        return UiTestSync.awaitActivity(MainActivity::class.java,"真实学习端首页"){it==main}
    }
    private fun openPaper(pid:Long):PrivatePaperPracticeActivity {
        val main=launchMain()
        UiTestSync.main{main.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_papers;main.supportFragmentManager.executePendingTransactions()}
        val label=db.getPaper(pid)!!.name
        if(!device.findObject(UiSelector().text(label)).exists())UiTestSync.visible(UiSelector().description("展开套卷"),"展开套卷").click()
        assertTrue(UiTestSync.visible(UiSelector().text(label),"实际十题混合卷").longClick())
        assertTrue(UiTestSync.visible(UiSelector().text("纸质答卷练习（不限时）"),"实际纸质入口").click())
        return UiTestSync.awaitActivity(PrivatePaperPracticeActivity::class.java,"实际十题答题页")
    }
    private fun rid()=pref.getLong("rid",0).also{assertTrue(it>0)}
    private fun gid()=requireNotNull(db.gidOf("record",rid())).also{assertEquals(pref.getString("gid",null),it)}
    private fun resume():PrivatePaperPracticeActivity {
        val main=launchMain();val r=requireNotNull(db.recordById(rid()));assertTrue(r.isOngoing)
        UiTestSync.main{RecordLauncher.open(main,db,r,CoroutineScope(Dispatchers.Main))}
        return UiTestSync.awaitActivity(PrivatePaperPracticeActivity::class.java,"实际原生记录续做")
    }
    private fun clickId(a:android.app.Activity,id:Int){
        UiTestSync.await("实际可用按钮 $id",45000){UiTestSync.main{val v=a.findViewById<View>(id);v!=null&&v.isShown&&v.isEnabled}}
        UiTestSync.main{val v=a.findViewById<View>(id);v.requestRectangleOnScreen(Rect(0,0,v.width,v.height),true);assertTrue(v.performClick())}
    }
    private fun dialog(label:String){
        fun find(v:View):TextView?{
            if(v is TextView&&v.text.toString()==label&&v.isClickable&&v.isEnabled&&v.isShown)return v
            if(v is ViewGroup)for(i in 0 until v.childCount)find(v.getChildAt(i))?.let{return it}
            return null
        }
        UiTestSync.await("真实确认弹窗 $label"){UiTestSync.main{android.view.inspector.WindowInspector.getGlobalWindowViews().asReversed().any{find(it)!=null}}}
        UiTestSync.main{assertTrue(android.view.inspector.WindowInspector.getGlobalWindowViews().asReversed().firstNotNullOf{find(it)}.performClick())}
    }
    private fun ready(a:PrivatePaperPracticeActivity,position:Int){
        // Busy navigation failures (offline) must settle before assertions/next click.
        UiTestSync.await("第 ${position+1}/10 题核对结束",90000){UiTestSync.main{
            a.findViewById<TextView>(R.id.progress).text.toString()=="第 ${position+1}/10 题"&&a.findViewById<View>(R.id.refresh).isEnabled
        }}
    }
    private fun next(a:PrivatePaperPracticeActivity,position:Int){clickId(a,R.id.next);ready(a,position)}
    private fun keys(a:PrivatePaperPracticeActivity):Set<String> = UiTestSync.main {
        val group=a.findViewById<ViewGroup>(R.id.objectiveChoices)
        (0 until group.childCount).map{group.getChildAt(it) as TextView}.filter{it.isSelected}
            .map{it.text.toString().removePrefix("✓ ").substringBefore(" ·")}.toSet()
    }
    private fun assertObjective(a:PrivatePaperPracticeActivity,p:Int){
        ready(a,p)
        assertTrue(UiTestSync.main{a.findViewById<View>(R.id.objectiveChoices).isShown&&!a.findViewById<View>(R.id.pickerActions).isShown&&!a.findViewById<View>(R.id.send).isShown})
    }
    private fun choose(a:PrivatePaperPracticeActivity,p:Int,key:String,chosen:Set<String>){
        UiTestSync.await("第 ${p+1} 题选择 $key"){UiTestSync.main{
            val group=a.findViewById<ViewGroup>(R.id.objectiveChoices)
            (0 until group.childCount).map{group.getChildAt(it) as TextView}.any{it.isEnabled&&it.text.toString().removePrefix("✓ ").startsWith("$key ·")}
        }}
        UiTestSync.main{
            val group=a.findViewById<ViewGroup>(R.id.objectiveChoices)
            val option=(0 until group.childCount).map{group.getChildAt(it) as TextView}.single{it.text.toString().removePrefix("✓ ").startsWith("$key ·")}
            option.requestRectangleOnScreen(Rect(0,0,option.width,option.height),true);assertTrue(option.performClick())
        }
        ready(a,p);assertEquals(chosen,keys(a))
    }
    private fun verifyEvidence(){
        val qs=db.sessionQuestions(rid());assertEquals(questionGids,qs.map{it.gid})
        qs.forEachIndexed{i,q->
            val e=requireNotNull(db.privateFrozenEvidence(rid(),q.id));assertEquals(i,e.position);assertEquals(gid(),e.record)
            assertEquals(q.gid,e.download.question);assertTrue(e.download.revision>0);assertEquals(64,e.canonical.length)
            val stored=pref.getString("evidence-$i",null)
            if(stored==null)assertTrue(pref.edit().putString("evidence-$i",e.canonical).commit()) else assertEquals(stored,e.canonical)
        }
    }
    private fun pending(p:Int):Pair<PrivatePaperLocalScope.Value,PrivatePageOutbox.Pending>{
        val q=db.sessionQuestions(rid())[p];val scope=PrivatePaperLocalScope.resolve(ctx,rid(),q.id)
        return scope to PrivatePageOutbox(ctx).list(scope.owner,scope.record,scope.question).single()
    }
    private fun firstPending(){
        val(l,p)=pending(0);assertEquals(pref.getString("page0-id",null),p.id);assertEquals(args.getString("hash1"),p.hash)
        val raw=PrivatePageOutbox(ctx).load(l.owner,l.record,l.question,p.id).image
        assertEquals(p.bytes,raw.size);assertEquals(p.hash,PrivateMixedTransferClient.sha(raw))
        assertNull(PrivatePageOutbox(ctx).pickerTicket(l.owner,l.record));assertTrue(PrivatePageOutbox(ctx).list(l.owner+"-other",l.record,l.question).isEmpty())
    }
    private fun chooseOriginal(a:PrivatePaperPracticeActivity,p:Int,file:String,hash:String){
        ready(a,p);UiTestSync.main{a.findViewById<EditText>(R.id.expected).setText("1")};clickId(a,R.id.picker)
        UiTestSync.await("系统选择器"){device.currentPackageName!=ctx.packageName}
        var item=device.findObject(UiSelector().descriptionStartsWith(file))
        if(!item.waitForExists(2000)){
            listOf("Show roots","显示根目录","打开方式","Show roots menu").map{device.findObject(UiSelector().descriptionContains(it))}.firstOrNull{it.exists()}?.click()
            listOf("下载","下载内容","Downloads","Download").map{device.findObject(UiSelector().text(it))}.firstOrNull{it.waitForExists(1000)}?.click()
            item=device.findObject(UiSelector().descriptionStartsWith(file))
        }
        if(!item.waitForExists(2000))item=device.findObject(UiSelector().text(file))
        assertTrue("真实系统选择 $file",item.waitForExists(10000));assertTrue(item.click())
        UiTestSync.visible(UiSelector().textContains("本机加密待发"),"真实待发");ready(a,p)
        val(_,page)=pending(p);assertEquals(hash,page.hash);assertEquals(1,page.expected)
        assertTrue(pref.edit().putString("page$p-id",page.id).commit())
    }
    private fun manifest(p:Int)=runBlocking{requireNotNull(PrivateAnswerPagesClient(ctx).manifest(gid(),questionGids[p]))}
    private fun read():JSONObject{
        val s=requireNotNull(CloudSync.load(ctx));val c=(URL(s.baseUrl+"/v1/records/"+gid()+"?snapshotOnly=true").openConnection() as HttpURLConnection).apply{
            connectTimeout=8000;readTimeout=12000;instanceFollowRedirects=false;setRequestProperty("Authorization","Bearer "+s.token)
        }
        return try{assertEquals(200,c.responseCode);JSONObject(c.inputStream.bufferedReader().use{it.readText()})}finally{c.disconnect()}
    }
    private fun assertDrafts(){
        val qs=db.sessionQuestions(rid());val drafts=db.loadDraftAnswers(rid()).associateBy{it.questionId}
        for(i in 1..8)assertEquals(questionGids[i],expected[i],drafts[qs[i].id]?.userAnswer)
    }
    private fun shot(name:String)=assertTrue(device.takeScreenshot(File(ctx.getExternalFilesDir(null),"mixed-offline-$name.png")))
    private fun close(){UiTestSync.finishMatching{it is PrivatePaperPracticeActivity||it is MainActivity||it is ReportActivity||it is PrivateMixedTransferActivity}}

    @Test fun prepareUnknownReceiptFromActualOriginal(){
        guard("stage");assertNull(CloudSync.savedIdentity(ctx));assertEquals(0,pref.getLong("rid",0))
        val s=runBlocking{CloudSync.login(ctx,base,args.getString("identifier")!!,args.getString("password")!!)}
        val pid=runBlocking{
            val catalog=CloudSync.pullCatalog(s);db.applyCatalog(catalog)
            val repository=com.lytree.qbank.data.offline.PaperDownloads.bindSession(ctx,s)
            requireNotNull(repository.enqueuePaper("qa-paper"));kotlinx.coroutines.withTimeout(60_000){repository.awaitIdle(listOf("qa-paper"))}
            require(db.findDownloadTask("qa-paper")?.state==com.lytree.qbank.data.offline.DownloadTask.STATE_DOWNLOADED)
            requireNotNull(db.paperIdByGid("qa-paper"))
        }
        try{
            val a=openPaper(pid);ready(a,0)
            val id=db.findOngoingSessionForLaunch(pid,"private-paper","practice","paper_practice")!!.first
            val record=requireNotNull(db.gidOf("record",id));assertTrue(pref.edit().putLong("rid",id).putString("gid",record).commit())
            verifyEvidence();assertTrue(manifest(0).pages.isEmpty());assertEquals("ongoing",read().getString("status"))
            chooseOriginal(a,0,"fenbi-mixed-offline-first.png",args.getString("hash1")!!)
            clickId(a,R.id.send);dialog("确认上传")
            UiTestSync.await("代理已失去真实PUT响应且阻止收件查询",90000){UiTestSync.main{
                a.findViewById<TextView>(R.id.status).text.toString().contains("操作未确认")&&a.findViewById<View>(R.id.refresh).isEnabled
            }}
            firstPending();verifyEvidence();shot("unknown-receipt")
            android.util.Log.i("FenbiMixedOfflineQA","STAGED_RECORD=$record")
        }finally{close()}
    }

    @Test fun afterProcessRestartOfflineAnswersPersistWithoutWritingCenter(){
        guard("offline")
        try{
            val a=resume();ready(a,0);firstPending();verifyEvidence()
            assertTrue(UiTestSync.main{!a.findViewById<View>(R.id.send).isEnabled&&!a.findViewById<View>(R.id.submit).isEnabled&&!a.findViewById<View>(R.id.pickerActions).isShown})
            val actions=listOf(listOf("A"),listOf("C","A"),listOf("F","T"),listOf("B"),listOf("B","A","A","C"),listOf("F"),listOf("A"),listOf("C"))
            for(p in 1..8){
                next(a,p);assertObjective(a,p);var selected=emptySet<String>()
                for(k in actions[p-1]){selected=if(p in setOf(2,5,8))if(k in selected)selected-k else selected+k else if(selected==setOf(k))emptySet() else setOf(k);choose(a,p,k,selected)}
                assertEquals(expected[p].split(',').toSet(),keys(a));assertFalse(UiTestSync.main{a.findViewById<View>(R.id.submit).isEnabled})
            }
            assertDrafts();next(a,9);assertTrue(UiTestSync.main{!a.findViewById<View>(R.id.submit).isEnabled&&!a.findViewById<View>(R.id.pickerActions).isShown})
            firstPending();verifyEvidence();assertTrue(db.recordById(rid())!!.isOngoing);shot("offline-ten")
        }finally{close()}
    }

    @Test fun reconnectChecksSameReceiptThenAllFrozenAndSigns(){
        guard("reconnect")
        try{
            val a=resume();ready(a,0);firstPending();assertDrafts();verifyEvidence()
            val m=manifest(0);assertEquals(pref.getString("page0-id",null),m.pages.single().id);assertEquals(args.getString("hash1"),m.pages.single().sha256)
            assertTrue(m.missing.isEmpty());assertEquals(0L,m.frozenAt)
            clickId(a,R.id.send);dialog("取消");firstPending();assertEquals(m.pages,manifest(0).pages)
            // Explicit retry checks already accepted receipt; host asserts this causes no second PUT.
            clickId(a,R.id.send);dialog("确认上传");ready(a,0)
            UiTestSync.visible(UiSelector().textContains("中心已确认原稿收件"),"原始同一收件核对已成功",45000)
            val q=db.sessionQuestions(rid()).first();val l=PrivatePaperLocalScope.resolve(ctx,rid(),q.id)
            assertTrue(PrivatePageOutbox(ctx).list(l.owner,l.record,l.question).isEmpty());assertEquals(m.revision,manifest(0).revision);assertEquals(m.pages,manifest(0).pages)
            for(p in 1..8){next(a,p);assertObjective(a,p);assertEquals(expected[p].split(',').toSet(),keys(a))}
            next(a,9);assertTrue(manifest(9).pages.isEmpty())
            clickId(a,R.id.submit);dialog("核对并交卷")
            UiTestSync.await("第二道主观题缺原稿严格拒交",120000){UiTestSync.main{
                a.findViewById<TextView>(R.id.status).text.toString().contains("每道主观题均需完整原稿")&&a.findViewById<View>(R.id.refresh).isEnabled
            }}
            assertEquals("ongoing",read().getString("status"));assertDrafts();verifyEvidence()
            chooseOriginal(a,9,"fenbi-mixed-offline-second.png",args.getString("hash2")!!)
            clickId(a,R.id.send);dialog("确认上传");ready(a,9)
            UiTestSync.visible(UiSelector().textContains("中心已接收 1/1"),"第二道主观真实收件")
            val m2=manifest(9);assertEquals(pref.getString("page9-id",null),m2.pages.single().id);assertEquals(args.getString("hash2"),m2.pages.single().sha256)
            clickId(a,R.id.submit);dialog("取消");assertEquals("ongoing",read().getString("status"))
            clickId(a,R.id.submit);dialog("核对并交卷")
            UiTestSync.await("全部十题实际交卷",120000){read().optString("status")=="done"}
            UiTestSync.awaitActivity(ReportActivity::class.java,"十题真实报告")
            for((p,prior) in listOf(0 to m,9 to m2)){val frozen=manifest(p);assertTrue(frozen.frozenAnswerRev>0&&frozen.frozenAt>0&&frozen.missing.isEmpty());assertEquals(prior.pages,frozen.pages)}
            val before=read();assertEquals(10,before.getJSONArray("answers").length());assertEquals(10,before.getJSONArray("items").length())
            assertTrue(UiTestSync.visible(UiSelector().text("签名卷"),"签名卷真实入口").click())
            val transfer=UiTestSync.awaitActivity(PrivateMixedTransferActivity::class.java,"十题签名卷")
            clickId(transfer,R.id.grade);dialog("取消");assertEquals(before.getInt("rev"),read().getInt("rev"))
            clickId(transfer,R.id.grade);dialog("确认正式判分")
            UiTestSync.visible(UiSelector().textContains("中心判分已确认"),"实际正式判分回执",45000)
            val graded=read();assertEquals(12.0,graded.getDouble("score"),0.0);assertEquals(56.0,graded.getDouble("fullScore"),0.0)
            val rows=graded.getJSONArray("answers");val by=(0 until rows.length()).map{rows.getJSONObject(it)}.associateBy{it.getString("questionGid")}
            for(p in 1..8){val row=by.getValue(questionGids[p]);assertEquals(expected[p],row.getString("userAnswer"));assertEquals("server_auto",row.getString("gradingSource"));assertEquals(if(p<=6)2.0 else 0.0,row.getDouble("earned"),0.0);assertEquals(0,row.getInt("privatePageCount"))}
            for(p in listOf(0,9)){val row=by.getValue(questionGids[p]);assertTrue(row.optBoolean("pendingReview"));assertEquals(1,row.getInt("privatePageCount"))}
            val client=PrivateMixedTransferClient(ctx);val s=requireNotNull(CloudSync.load(ctx));val zip=runBlocking{
                val cap=requireNotNull(client.status(s));val source=client.source(s,gid());assertNull(source.problem);client.export(s,source,cap,"qa-mixed-target","qa-mixed-target-account")
            }
            assertTrue(zip.size>0);File(ctx.getExternalFilesDir(null),"mixed-offline-produced.zip").writeBytes(zip);shot("formal")
            android.util.Log.i("FenbiMixedOfflineQA","ACTUAL_RECORD="+gid()+" ZIP_SHA="+PrivateMixedTransferClient.sha(zip))
        }finally{close();CloudSync.clear(ctx)}
    }
}
