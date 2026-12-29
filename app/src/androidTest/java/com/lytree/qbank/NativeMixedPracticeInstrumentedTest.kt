package com.lytree.qbank

import android.content.Intent
import android.content.Context
import android.view.View
import android.widget.TextView
import android.widget.EditText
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
import kotlinx.coroutines.runBlocking
import org.junit.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.runner.RunWith
import java.io.File

/** Actual native mixed answer production. Never writes a synthetic answer through external API. */
@RunWith(AndroidJUnit4::class)
class NativeMixedPracticeInstrumentedTest{
    private val inst=InstrumentationRegistry.getInstrumentation()
    private val ctx=ApplicationProvider.getApplicationContext<Context>()
    private val device=UiDevice.getInstance(inst)
    private val args=InstrumentationRegistry.getArguments()
    private fun click(label:String)=assertTrue(UiTestSync.visible(UiSelector().text(label),label).click())
    private fun dialog(label:String){
        fun find(v:View):TextView?{
            if(v is TextView&&v.text.toString()==label&&v.isClickable&&v.isEnabled&&v.isShown)return v
            if(v is android.view.ViewGroup)for(i in 0 until v.childCount)find(v.getChildAt(i))?.let{return it}
            return null
        }
        UiTestSync.await("真实确认弹窗 "+label){UiTestSync.main{
            android.view.inspector.WindowInspector.getGlobalWindowViews().asReversed().any{find(it)!=null}
        }}
        UiTestSync.main{assertTrue(android.view.inspector.WindowInspector.getGlobalWindowViews().asReversed().firstNotNullOf{find(it)}.performClick())}
    }
    private fun option(a:PrivatePaperPracticeActivity,key:String):View? {
        val row=a.findViewById<android.view.ViewGroup>(R.id.objectiveChoices)
        return (0 until row.childCount).map{row.getChildAt(it)}.firstOrNull{
            it.findViewById<TextView>(R.id.tvKey).tag==key
        }
    }
    private fun select(a:PrivatePaperPracticeActivity,key:String){
        UiTestSync.await("可用选项 "+key){UiTestSync.main{option(a,key)?.isEnabled==true}}
        UiTestSync.main{
            val row=requireNotNull(option(a,key))
            row.requestRectangleOnScreen(android.graphics.Rect(0,0,row.width,row.height),true)
            assertTrue(row.performClick())
        }
    }
    private fun assertSelected(a:PrivatePaperPracticeActivity,key:String,label:String){
        UiTestSync.await(label){UiTestSync.main{option(a,key)?.isSelected==true}}
    }
    private fun submit(a:PrivatePaperPracticeActivity){
        UiTestSync.await("中心核对完成，交卷按钮可用",45000){UiTestSync.main{a.findViewById<View>(R.id.submit).isEnabled}}
        UiTestSync.main{assertTrue(a.findViewById<View>(R.id.submit).performClick())}
    }
    private fun next(a:PrivatePaperPracticeActivity){
        UiTestSync.await("可用的下一题"){UiTestSync.main{a.findViewById<View>(R.id.next).isEnabled}}
        click("下一题")
    }
    private fun prev(a:PrivatePaperPracticeActivity){
        UiTestSync.await("可用的上一题"){UiTestSync.main{a.findViewById<View>(R.id.prev).isEnabled}}
        click("上一题")
    }
    private fun assertNoImage(a:PrivatePaperPracticeActivity){
        UiTestSync.await("客观题隐藏全部原稿入口"){UiTestSync.main{
            !a.findViewById<View>(R.id.pickerActions).isShown&&!a.findViewById<View>(R.id.send).isShown&&a.findViewById<View>(R.id.objectiveChoices).isShown
        }}
    }
    private fun scoreRead(s:CloudSync.Session,gid:String):org.json.JSONObject{
        val c=(java.net.URL(s.baseUrl+"/v1/records/"+gid+"?snapshotOnly=true").openConnection() as java.net.HttpURLConnection).apply{
            setRequestProperty("Authorization","Bearer "+s.token);connectTimeout=8000;readTimeout=10000;instanceFollowRedirects=false
        }
        return try{assertEquals(200,c.responseCode);org.json.JSONObject(c.inputStream.bufferedReader().use{it.readText()})}finally{c.disconnect()}
    }
    @Test fun actualMixedDownloadNativeChoicesOriginalSubmitAndGrade()=actualNativePractice(true)
    @Test fun actualSubjectiveDownloadOriginalSubmitV3()=actualNativePractice(false)
    private fun actualNativePractice(mixed:Boolean){
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&args.getString(if(mixed)"mixedPracticeQa" else "subjectiveTransferQa")=="true")
        val base=args.getString("base")!!;require(base==(if(mixed)"http://127.0.0.1:38633" else "http://127.0.0.1:38638"))
        assertNull(CloudSync.savedIdentity(ctx));val db=QBankDb.get(ctx)
        try{
            if(mixed)assertTrue(PrivateMixedPracticeRules.enabled(ctx)) else assertTrue(PrivateMixedTransferActivity.enabled(ctx,false))
            val s=runBlocking{CloudSync.login(ctx,base,args.getString("identifier")!!,args.getString("password")!!)}
            val pid=runBlocking{
                val catalog=CloudSync.pullCatalog(s);val p=catalog.flatMap{it.papers}.first{it.gid=="qa-paper"}
                db.applyCatalog(catalog);val repository=com.lytree.qbank.data.offline.PaperDownloads.bindSession(ctx,s)
                requireNotNull(repository.enqueuePaper(p.gid));kotlinx.coroutines.withTimeout(60_000){repository.awaitIdle(listOf(p.gid))}
                require(db.findDownloadTask(p.gid)?.state==com.lytree.qbank.data.offline.DownloadTask.STATE_DOWNLOADED)
                db.localIdOf("paper",p.gid)!!
            }
            val main=inst.startActivitySync(Intent(ctx,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
            UiTestSync.awaitActivity(MainActivity::class.java,"真实题库首页")
            UiTestSync.main{main.findViewById<com.google.android.material.bottomnavigation.BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_papers;main.supportFragmentManager.executePendingTransactions()}
            val name=db.getPaper(pid)!!.name
            if(!device.findObject(UiSelector().text(name)).exists())UiTestSync.visible(UiSelector().description("展开套卷"),"展开套卷").click()
            UiTestSync.visible(UiSelector().text(name),"实际混合试卷").longClick();click("纸质答卷练习（不限时）")
            var a=UiTestSync.awaitActivity(PrivatePaperPracticeActivity::class.java,"真实混合答卷")
            UiTestSync.visible(UiSelector().textContains("中心已接收 0/0"),"主观原稿")
            val rid=db.findOngoingSessionForLaunch(pid,"private-paper","practice","paper_practice")!!.first
            val gid=db.gidOf("record",rid)!!;val qs=db.sessionQuestions(rid)
            assertEquals(if(mixed)4 else 1,qs.size);for(q in qs){val e=db.privateFrozenEvidence(rid,q.id)!!;assertTrue(e.download.revision>0&&e.canonical.length==64)}
            // Real picker with synthetic PNG placed by the QA runner.
            UiTestSync.main{a.findViewById<EditText>(R.id.expected).setText("1")}
            click("选择PNG / JPEG原稿")
            UiTestSync.await("系统文件选择器"){device.currentPackageName!=ctx.packageName}
            val fileName="fenbi-native-mixed-page.png"
            var row=device.findObject(UiSelector().descriptionStartsWith(fileName))
            if(!row.waitForExists(1800)){
                listOf("Show roots","显示根目录","打开方式","Show roots menu").map{device.findObject(UiSelector().descriptionContains(it))}.firstOrNull{it.exists()}?.click()
                listOf("下载","下载内容","Downloads","Download").map{device.findObject(UiSelector().text(it))}.firstOrNull{it.waitForExists(1000)}?.click()
                row=device.findObject(UiSelector().descriptionStartsWith(fileName))
            }
            if(!row.waitForExists(2000))row=device.findObject(UiSelector().text(fileName))
            assertTrue("实际合成文件",row.waitForExists(10000));assertTrue(row.click())
            UiTestSync.visible(UiSelector().textContains("本机加密待发"),"实际待发原稿")
            click("确认上传本机待发原稿");click("确认上传")
            UiTestSync.visible(UiSelector().textContains("中心已接收 1/1"),"真实原稿收件")
            val before=runBlocking{PrivateAnswerPagesClient(ctx).manifest(gid,qs.first().gid)!!}
            assertEquals(1,before.pages.size);assertTrue(before.missing.isEmpty())
            if(!mixed){
                submit(a);dialog("取消");assertEquals("ongoing",scoreRead(s,gid).getString("status"))
                submit(a);dialog("核对并交卷")
                UiTestSync.await("真实主观交卷并冻结",60000){scoreRead(s,gid).optString("status")=="done"}
                UiTestSync.awaitActivity(ReportActivity::class.java,"实际纯主观报告")
                val frozen=runBlocking{PrivateAnswerPagesClient(ctx).manifest(gid,qs.first().gid)!!}
                assertTrue(frozen.frozenAnswerRev>0);assertEquals(before.pages,frozen.pages)
                val result=scoreRead(s,gid);assertEquals(1,result.getJSONArray("answers").length());assertEquals(20.0,result.getDouble("fullScore"),0.0)
                click("主观卷签名")
                val transfer=UiTestSync.awaitActivity(PrivateMixedTransferActivity::class.java,"纯主观签名卷")
                UiTestSync.await("v3可签出且无正式判分按钮",45000){UiTestSync.main{
                    transfer.findViewById<View>(R.id.export).isEnabled&&!transfer.findViewById<View>(R.id.grade).isShown
                }}
                println("NATIVE_SUBJECTIVE_ACTUAL_RECORD="+gid)
                return
            }
            next(a);assertNoImage(a);select(a,"A")
            assertSelected(a,"A","单选已保存")
            if(!mixed){
                submit(a);dialog("取消");assertEquals("ongoing",scoreRead(s,gid).getString("status"))
                submit(a);dialog("核对并交卷")
                UiTestSync.await("真实主观交卷并冻结",60000){scoreRead(s,gid).optString("status")=="done"}
                UiTestSync.awaitActivity(ReportActivity::class.java,"实际纯主观报告")
                val frozen=runBlocking{PrivateAnswerPagesClient(ctx).manifest(gid,qs.first().gid)!!}
                assertTrue(frozen.frozenAnswerRev>0);assertEquals(before.pages,frozen.pages)
                val result=scoreRead(s,gid);assertEquals(1,result.getJSONArray("answers").length());assertEquals(20.0,result.getDouble("fullScore"),0.0)
                click("主观卷签名")
                val transfer=UiTestSync.awaitActivity(PrivateMixedTransferActivity::class.java,"纯主观签名卷")
                UiTestSync.await("v3可签出且无正式判分按钮",45000){UiTestSync.main{
                    transfer.findViewById<View>(R.id.export).isEnabled&&!transfer.findViewById<View>(R.id.grade).isShown
                }}
                println("NATIVE_SUBJECTIVE_ACTUAL_RECORD="+gid)
                return
            }
            next(a);assertNoImage(a);select(a,"A");select(a,"C")
            assertSelected(a,"C","多选已保存")
            next(a);assertNoImage(a);select(a,"T")
            assertSelected(a,"T","判断已保存")
            // Close native activity and reopen the same record. No new session or answer API calls.
            UiTestSync.finishMatching{it is PrivatePaperPracticeActivity}
            a=inst.startActivitySync(Intent(ctx,PrivatePaperPracticeActivity::class.java).putExtra(PrivatePaperPracticeActivity.RECORD,rid).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as PrivatePaperPracticeActivity
            UiTestSync.awaitActivity(PrivatePaperPracticeActivity::class.java,"原生恢复同一答卷")
            UiTestSync.visible(UiSelector().textContains("中心已接收 1/1"),"恢复原稿")
            next(a);assertNoImage(a);assertSelected(a,"A","恢复单选")
            next(a);assertNoImage(a);assertSelected(a,"A","恢复多选A");assertSelected(a,"C","恢复多选C")
            next(a);assertNoImage(a);assertSelected(a,"T","恢复判断")
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"native-mixed-answer.png"))
            submit(a);dialog("取消")
            assertEquals("ongoing",scoreRead(s,gid).getString("status"))
            submit(a);dialog("核对并交卷")
            UiTestSync.await("实际交卷并冻结",60000){scoreRead(s,gid).optString("status")=="done"}
            val report=UiTestSync.awaitActivity(ReportActivity::class.java,"实际练习报告")
            val frozen=runBlocking{PrivateAnswerPagesClient(ctx).manifest(gid,qs.first().gid)!!}
            assertTrue(frozen.frozenAnswerRev>0);assertEquals(before.pages,frozen.pages)
            val result=scoreRead(s,gid);assertEquals(4,result.getJSONArray("answers").length())
            val objective=(0 until result.getJSONArray("answers").length()).map{result.getJSONArray("answers").getJSONObject(it)}.associateBy{it.getString("questionGid")}
            assertEquals("A",objective.getValue("qa-single").getString("userAnswer"))
            assertEquals("A,C",objective.getValue("qa-multi").getString("userAnswer"))
            assertEquals("T",objective.getValue("qa-judge").getString("userAnswer"))
            // The explicit native report action runs the real center deterministic grading, never AI.
            click("签名卷")
            val transfer=UiTestSync.awaitActivity(PrivateMixedTransferActivity::class.java,"签名卷")
            fun gradeButton(){
                UiTestSync.await("正式判分能力与源记录已核对",45000){UiTestSync.main{
                    val v=transfer.findViewById<View>(R.id.grade);v.isShown&&v.isEnabled
                }}
                UiTestSync.main{val v=transfer.findViewById<View>(R.id.grade);v.requestRectangleOnScreen(android.graphics.Rect(0,0,v.width,v.height),true);assertTrue(v.performClick())}
            }
            gradeButton();dialog("取消");assertFalse(scoreRead(s,gid).getJSONArray("answers").getJSONObject(1).optString("gradingSource")=="server_auto")
            gradeButton();dialog("确认正式判分")
            UiTestSync.visible(UiSelector().textContains("中心判分已确认"),"中心正式判分回执")
            val graded=scoreRead(s,gid);assertEquals(6.0,graded.getDouble("score"),0.0);assertEquals(26.0,graded.getDouble("fullScore"),0.0)
            val rows=graded.getJSONArray("answers");for(i in 1 until rows.length())assertEquals("server_auto",rows.getJSONObject(i).getString("gradingSource"))
            assertTrue(rows.getJSONObject(0).optBoolean("pendingReview"))
            val client=PrivateMixedTransferClient(ctx)
            val zip=runBlocking{val cap=client.status(s)!!;val source=client.source(s,gid);require(source.problem==null);client.export(s,source,cap,"qa-mixed-target","qa-mixed-target-account")}
            assertTrue(zip.size>0)
            File(ctx.getExternalFilesDir(null),"native-mixed-produced.zip").writeBytes(zip)
            println("NATIVE_MIXED_ACTUAL_RECORD="+gid)
        }finally{
            UiTestSync.finishMatching{it is PrivatePaperPracticeActivity||it is ReportActivity||it is PrivateMixedTransferActivity||it is MainActivity}
            CloudSync.clear(ctx)
        }
    }

    /** Resume the same ongoing native attempt after the UI cancellation timing retry, no fabricated answer writes. */
    @Test fun resumeActualMixedThenConfirmGradeAndExport(){
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&args.getString("mixedPracticeQa")=="true")
        val base=args.getString("base")!!;require(base=="http://127.0.0.1:38633")
        val gid=args.getString("resumeGid")!!;require(gid.matches(Regex("[A-Za-z0-9._:-]{1,160}")))
        val db=QBankDb.get(ctx)
        try{
            val s=runBlocking{CloudSync.login(ctx,base,args.getString("identifier")!!,args.getString("password")!!)}
            val rid=db.localIdOf("record",gid)?:error("原生本机答卷不存在")
            assertEquals("ongoing",scoreRead(s,gid).getString("status"))
            val questions=db.sessionQuestions(rid);assertEquals(4,questions.size)
            val before=runBlocking{PrivateAnswerPagesClient(ctx).manifest(gid,questions.first().gid)!!};assertEquals(1,before.pages.size)
            val a=inst.startActivitySync(Intent(ctx,PrivatePaperPracticeActivity::class.java).putExtra(PrivatePaperPracticeActivity.RECORD,rid).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as PrivatePaperPracticeActivity
            UiTestSync.awaitActivity(PrivatePaperPracticeActivity::class.java,"原生恢复同一实际答卷")
            UiTestSync.visible(UiSelector().textContains("中心已接收 1/1"),"恢复原稿")
            next(a);assertNoImage(a);assertSelected(a,"A","恢复单选")
            next(a);assertNoImage(a);assertSelected(a,"A","恢复多选A");assertSelected(a,"C","恢复多选C")
            next(a);assertNoImage(a);assertSelected(a,"T","恢复判断")
            UiTestSync.await("判断状态"){UiTestSync.main{
                val row=a.findViewById<android.view.ViewGroup>(R.id.objectiveChoices);row.childCount==2&&row.getChildAt(0).isSelected&&!row.getChildAt(1).isSelected
            }}
            inst.waitForIdleSync();device.takeScreenshot(File(ctx.getExternalFilesDir(null),"native-mixed-answer-final.png"))
            submit(a);dialog("取消");assertEquals("ongoing",scoreRead(s,gid).getString("status"))
            submit(a);dialog("核对并交卷")
            UiTestSync.await("实际交卷并冻结",60000){scoreRead(s,gid).optString("status")=="done"}
            val report=UiTestSync.awaitActivity(ReportActivity::class.java,"原生真实报告")
            val frozen=runBlocking{PrivateAnswerPagesClient(ctx).manifest(gid,questions.first().gid)!!}
            assertTrue(frozen.frozenAnswerRev>0);assertEquals(before.pages,frozen.pages)
            val result=scoreRead(s,gid);val answers=result.getJSONArray("answers")
            assertEquals(4,answers.length());val by=(0 until answers.length()).associateBy{answers.getJSONObject(it).getString("questionGid")}
            assertEquals("A",answers.getJSONObject(by.getValue("qa-single")).getString("userAnswer"))
            assertEquals("A,C",answers.getJSONObject(by.getValue("qa-multi")).getString("userAnswer"))
            assertEquals("T",answers.getJSONObject(by.getValue("qa-judge")).getString("userAnswer"))
            UiTestSync.visible(UiSelector().text("签名卷"),"报告签名卷入口").click()
            val transfer=UiTestSync.awaitActivity(PrivateMixedTransferActivity::class.java,"签名卷实际界面")
            fun gradeButton(){
                UiTestSync.await("正式判分入口已核对",45000){UiTestSync.main{val v=transfer.findViewById<View>(R.id.grade);v.isShown&&v.isEnabled}}
                UiTestSync.main{val v=transfer.findViewById<View>(R.id.grade);v.requestRectangleOnScreen(android.graphics.Rect(0,0,v.width,v.height),true);assertTrue(v.performClick())}
            }
            gradeButton();dialog("取消");assertNotEquals("server_auto",scoreRead(s,gid).getJSONArray("answers").getJSONObject(1).optString("gradingSource"))
            gradeButton();dialog("确认正式判分")
            UiTestSync.visible(UiSelector().textContains("中心判分已确认"),"原生正式判分确认")
            val graded=scoreRead(s,gid);assertEquals(6.0,graded.getDouble("score"),0.0);assertEquals(26.0,graded.getDouble("fullScore"),0.0)
            val rows=graded.getJSONArray("answers");for(i in 1 until rows.length())assertEquals("server_auto",rows.getJSONObject(i).getString("gradingSource"))
            assertTrue(rows.getJSONObject(0).optBoolean("pendingReview"))
            inst.waitForIdleSync();device.takeScreenshot(File(ctx.getExternalFilesDir(null),"native-mixed-formal-score.png"))
            val client=PrivateMixedTransferClient(ctx)
            val zip=runBlocking{val cap=client.status(s)!!;val source=client.source(s,gid);require(source.problem==null);client.export(s,source,cap,"qa-mixed-target","qa-mixed-target-account")}
            File(ctx.getExternalFilesDir(null),"native-mixed-produced-resumed.zip").writeBytes(zip)
            android.util.Log.i("FenbiMixedActualQA","ACTUAL_RECORD="+gid+" ZIP_SHA="+PrivateMixedTransferClient.sha(zip))
        }finally{
            UiTestSync.finishMatching{it is PrivatePaperPracticeActivity||it is ReportActivity||it is PrivateMixedTransferActivity||it is MainActivity}
            CloudSync.clear(ctx)
        }
    }
}