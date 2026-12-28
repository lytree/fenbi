package com.lytree.qbank

import android.content.Intent
import android.view.View
import android.widget.EditText
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.lytree.qbank.data.ai.*
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.EssayLearningClient
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.essay.EssayLearningActivity
import com.lytree.qbank.ui.essay.EssayPrivatePagesActivity
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Isolated synthetic device and real server, no media or model calls outside the local QA instance. */
@RunWith(AndroidJUnit4::class)
class NativeEssayOriginalInstrumentedTest {
    private val ins=InstrumentationRegistry.getInstrumentation();private val ctx=ins.targetContext
    private val args=InstrumentationRegistry.getArguments();private val device=UiDevice.getInstance(ins)
    private fun session():CloudSync.Session{
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&args.getString("essayOriginalQa")=="true")
        val base=args.getString("base")!!;require(base=="http://127.0.0.1:51924")
        return CloudSync.Session(base,args.getString("identifier")!!,args.getString("token")!!,Long.MAX_VALUE,args.getString("accountId")!!)
    }
    private fun click(text:String)=assertTrue(text,UiTestSync.visible(UiSelector().text(text),text).click())
    private fun button(a:android.app.Activity,id:Int){
        UiTestSync.await("实际按钮可用 "+id){UiTestSync.main{val v=a.findViewById<View>(id);v.isEnabled&&v.isShown}}
        UiTestSync.main{val v=a.findViewById<View>(id);v.requestRectangleOnScreen(android.graphics.Rect(0,0,v.width,v.height),true);assertTrue(v.performClick())}
    }
    private fun dialog(text:String){
        fun find(v:View):TextView?{if(v is TextView&&v.text.toString()==text&&v.isClickable&&v.isEnabled&&v.isShown)return v
            if(v is android.view.ViewGroup)for(i in 0 until v.childCount)find(v.getChildAt(i))?.let{return it};return null}
        UiTestSync.await("实际弹窗 "+text){UiTestSync.main{android.view.inspector.WindowInspector.getGlobalWindowViews().any{find(it)!=null}}}
        UiTestSync.main{assertTrue(android.view.inspector.WindowInspector.getGlobalWindowViews().firstNotNullOf{find(it)}.performClick())}
    }
    private fun open():EssayLearningActivity{
        val m=ins.startActivitySync(Intent(ctx,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        UiTestSync.awaitActivity(MainActivity::class.java,"真实学习端入口")
        UiTestSync.main{m.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_recite;m.supportFragmentManager.executePendingTransactions()}
        click("申论专用训练")
        return UiTestSync.awaitActivity(EssayLearningActivity::class.java,"专用答题目录")
    }
    private fun chooseImage(a:EssayPrivatePagesActivity,expected:Int=1){
        UiTestSync.await("原稿已核对可选择"){UiTestSync.main{a.findViewById<View>(R.id.picker).isEnabled&&a.findViewById<View>(R.id.picker).isShown}}
        UiTestSync.main{a.findViewById<EditText>(R.id.expected).setText(expected.toString())}
        button(a,R.id.picker)
        UiTestSync.await("Android系统文件选择器"){device.currentPackageName!=ctx.packageName}
        val name=args.getString("filename")?:"fenbi-essay-original-qa.png"
        var row=device.findObject(UiSelector().descriptionStartsWith(name))
        if(!row.waitForExists(1800)){
            listOf("Show roots","显示根目录","打开方式","Show roots menu").map{device.findObject(UiSelector().descriptionContains(it))}.firstOrNull{it.exists()}?.click()
            listOf("Downloads","Download","下载内容","下载").map{device.findObject(UiSelector().text(it))}.firstOrNull{it.waitForExists(1000)}?.click()
            row=device.findObject(UiSelector().descriptionStartsWith(name))
        }
        assertTrue("选择已知合成图片",row.waitForExists(10000));assertTrue(row.click())
        UiTestSync.await("本机已加密待发"){UiTestSync.main{a.findViewById<TextView>(R.id.pending).text.toString().contains("本机加密待发")}}
    }
    private fun openImage(a:EssayLearningActivity):EssayPrivatePagesActivity{
        button(a,R.id.originals);return UiTestSync.awaitActivity(EssayPrivatePagesActivity::class.java,"专用原稿实际页面")
    }
    private fun switch(a:EssayLearningActivity,n:Int){UiTestSync.main{assertTrue(a.findViewById<android.view.ViewGroup>(R.id.nav).getChildAt(n).performClick())}
        UiTestSync.await("切换题目"){UiTestSync.main{a.findViewById<TextView>(R.id.progress).text.toString().contains("第 "+(n+1)+"/")}}}
    private fun rawPut(s:CloudSync.Session,r:String,q:String,p:PrivatePageOutbox.Pending,bytes:ByteArray):Int{
        val c=(java.net.URL(s.baseUrl+"/v1/records/"+r+"/questions/"+q+"/private-pages/"+p.id+"?baseRev="+p.baseRev+"&order="+p.order+"&expectedPages="+p.expected).openConnection() as java.net.HttpURLConnection).apply{
            requestMethod="PUT";instanceFollowRedirects=false;setRequestProperty("Authorization","Bearer "+s.token);setRequestProperty("Content-Type",p.mime);doOutput=true;setFixedLengthStreamingMode(bytes.size)
        }
        try{c.outputStream.use{it.write(bytes)};return c.responseCode}finally{c.disconnect()}
    }
    @Test fun strictOriginalsActualPickerReceiptAndDeadline(){
        val s=session();CloudSync.save(ctx,s);val api=EssayLearningClient(ctx);val key=EssayPrivatePageClient.owner(s.baseUrl,s.accountId!!);val out=PrivatePageOutbox(ctx)
        try{
            val a=open();val paper=runBlocking{api.catalog(s)}.papers.single{it.gid==args.getString("paper")}
            click(paper.name);click("严格模拟（整卷，中心计时）");dialog("确认开始")
            UiTestSync.await("严格答题卡已准备"){UiTestSync.main{a.findViewById<View>(R.id.originals).isShown&&a.findViewById<View>(R.id.answer).isEnabled}}
            val strict=runBlocking{api.catalog(s)}.attempts.first{it.mode=="simulation"&&it.state=="active"}
            val snapshot=runBlocking{api.snapshot(s,strict.gid)};assertTrue(snapshot.questions.size>=2)
            val r=strict.gid;val q1=snapshot.questions[0].gid;val q2=snapshot.questions[1].gid
            val first=openImage(a);chooseImage(first)
            val p1=out.list(key,r,q1).single();assertEquals(args.getString("hash"),p1.hash)
            assertTrue(runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q1)!!.pages.isEmpty()})
            // Simulate a lost local acknowledgement: exact original reached the actual center, no local deletion or retry.
            val entry=out.load(key,r,q1,p1.id);assertTrue(rawPut(s,r,q1,p1,entry.image) in 200..299)
            UiTestSync.await("中心对应原稿收件后才清除本机待发"){out.list(key,r,q1).isEmpty()}
            assertEquals(p1.id,runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q1)!!.pages.single().id})
            assertEquals(p1.hash,runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q1)!!.pages.single().sha256})
            val beforeDeadline=runBlocking{EssayPrivatePageClient(ctx).target(s,r,q1)};assertTrue(beforeDeadline.canWrite())
            button(first,R.id.submit);UiTestSync.awaitActivity(EssayLearningActivity::class.java,"返回实际答题卡")
            switch(a,1);val second=openImage(a);chooseImage(second)
            val p2=out.list(key,r,q2).single();assertEquals(args.getString("hash"),p2.hash)
            assertTrue(runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q2)!!.pages.isEmpty()})
            button(second,R.id.submit);UiTestSync.awaitActivity(EssayLearningActivity::class.java,"返回答题卡核对全题待发")
            switch(a,0)
            UiTestSync.await("其他题未确认原稿阻止手工提交"){UiTestSync.main{!a.findViewById<View>(R.id.submit).isEnabled}}
            switch(a,1);val frozen=openImage(a)
            UiTestSync.await("等待真实60秒到期",90000){UiTestSync.main{frozen.findViewById<TextView>(R.id.progress).text.toString().contains("中心已冻结")}}
            assertFalse(UiTestSync.main{frozen.findViewById<View>(R.id.send).isEnabled})
            assertEquals(p2.id,out.list(key,r,q2).single().id)
            val rejected=rawPut(s,r,q2,p2,out.load(key,r,q2,p2.id).image);assertEquals(409,rejected)
            val final=runBlocking{api.snapshot(s,r)};assertTrue(final.attempt.submitted)
            val one=runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q1)!!};val two=runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q2)!!}
            assertEquals(p1.id,one.pages.single().id);assertTrue(one.frozenAnswerRev>0);assertTrue(two.pages.isEmpty())
            assertTrue(final.attempt.answers.first{it.gid==q1}.pending);assertFalse(final.attempt.answers.first{it.gid==q2}.pending)
            assertFalse(beforeDeadline.canWrite())
            assertTrue(runCatching{runBlocking{EssayPrivatePageClient(ctx).removeReceived(beforeDeadline,beforeDeadline.manifest.pages.single())}}.isFailure)
            val late=(java.net.URL(s.baseUrl+"/v1/records/"+r+"/questions/"+q1+"/private-pages/"+p1.id+"?baseRev="+one.revision).openConnection() as java.net.HttpURLConnection).apply{
                requestMethod="DELETE";instanceFollowRedirects=false;connectTimeout=10000;readTimeout=10000;setRequestProperty("Authorization","Bearer "+s.token)
            }
            try{assertEquals(409,late.responseCode)}finally{late.disconnect()}
            assertEquals(one.revision,runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q1)!!.revision})
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-original-strict-frozen.png"))
        }finally{UiTestSync.finishMatching{it is EssayPrivatePagesActivity||it is EssayLearningActivity||it is MainActivity};CloudSync.clear(ctx)}
    }
    @Test fun threePlatformStrictDeadline(){
        val s=session();CloudSync.save(ctx,s);val api=EssayLearningClient(ctx);val key=EssayPrivatePageClient.owner(s.baseUrl,s.accountId!!);val out=PrivatePageOutbox(ctx)
        try{
            val a=open();val paper=runBlocking{api.catalog(s)}.papers.single{it.gid==args.getString("paper")}
            click(paper.name);click("严格模拟（整卷，中心计时）");dialog("确认开始")
            UiTestSync.await("严格答题卡已准备"){UiTestSync.main{a.findViewById<View>(R.id.originals).isShown&&a.findViewById<View>(R.id.answer).isEnabled}}
            val strict=runBlocking{api.catalog(s)}.attempts.first{it.mode=="simulation"&&it.state=="active"}
            val snapshot=runBlocking{api.snapshot(s,strict.gid)};assertTrue(snapshot.questions.size>=2)
            val r=strict.gid;val q1=snapshot.questions[0].gid;val q2=snapshot.questions[1].gid
            File(ctx.getExternalFilesDir(null),"essay-three-strict-ready.txt").writeText(r)
            UiTestSync.await("Wails明确中心收件",25000){runBlocking{api.snapshot(s,r).drafts[q1]?.text=="WAILS-STRICT"}}
            UiTestSync.await("同账号实际原生读回"){UiTestSync.main{a.findViewById<EditText>(R.id.answer).text.toString()=="WAILS-STRICT"}}
            val first=openImage(a);chooseImage(first)
            val p1=out.list(key,r,q1).single();assertEquals(args.getString("hash"),p1.hash)
            assertTrue(runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q1)!!.pages.isEmpty()})
            // Explicit native UI confirmation: no API-simulated receipt counts as a client action.
            button(first,R.id.send);dialog("确认上传")
            UiTestSync.await("中心对应原稿收件后才清除本机待发"){out.list(key,r,q1).isEmpty()}
            assertEquals(p1.id,runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q1)!!.pages.single().id})
            assertEquals(p1.hash,runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q1)!!.pages.single().sha256})
            val beforeDeadline=runBlocking{EssayPrivatePageClient(ctx).target(s,r,q1)};assertTrue(beforeDeadline.canWrite())
            button(first,R.id.submit);UiTestSync.awaitActivity(EssayLearningActivity::class.java,"返回实际答题卡")
            switch(a,1);val second=openImage(a);chooseImage(second)
            val p2=out.list(key,r,q2).single();assertEquals(args.getString("hash"),p2.hash)
            assertTrue(runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q2)!!.pages.isEmpty()})
            button(second,R.id.submit);UiTestSync.awaitActivity(EssayLearningActivity::class.java,"返回答题卡核对全题待发")
            switch(a,0)
            UiTestSync.await("其他题未确认原稿阻止手工提交"){UiTestSync.main{!a.findViewById<View>(R.id.submit).isEnabled}}
            switch(a,1);val frozen=openImage(a)
            UiTestSync.await("等待真实60秒到期",90000){UiTestSync.main{frozen.findViewById<TextView>(R.id.progress).text.toString().contains("中心已冻结")}}
            assertFalse(UiTestSync.main{frozen.findViewById<View>(R.id.send).isEnabled})
            assertEquals(p2.id,out.list(key,r,q2).single().id)
            val rejected=rawPut(s,r,q2,p2,out.load(key,r,q2,p2.id).image);assertEquals(409,rejected)
            val final=runBlocking{api.snapshot(s,r)};assertTrue(final.attempt.submitted)
            val one=runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q1)!!};val two=runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q2)!!}
            assertEquals(p1.id,one.pages.single().id);assertTrue(one.frozenAnswerRev>0);assertTrue(two.pages.isEmpty())
            assertTrue(final.attempt.answers.first{it.gid==q1}.pending);assertFalse(final.attempt.answers.first{it.gid==q2}.pending)
            assertFalse(beforeDeadline.canWrite())
            assertTrue(runCatching{runBlocking{EssayPrivatePageClient(ctx).removeReceived(beforeDeadline,beforeDeadline.manifest.pages.single())}}.isFailure)
            val late=(java.net.URL(s.baseUrl+"/v1/records/"+r+"/questions/"+q1+"/private-pages/"+p1.id+"?baseRev="+one.revision).openConnection() as java.net.HttpURLConnection).apply{
                requestMethod="DELETE";instanceFollowRedirects=false;connectTimeout=10000;readTimeout=10000;setRequestProperty("Authorization","Bearer "+s.token)
            }
            try{assertEquals(409,late.responseCode)}finally{late.disconnect()}
            assertEquals(one.revision,runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q1)!!.revision})
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-three-strict-frozen.png"))
            button(frozen,R.id.submit);UiTestSync.awaitActivity(EssayLearningActivity::class.java,"返回冻结答卷");switch(a,0)
            val viewer=openImage(a)
            assertFalse(UiTestSync.main{viewer.findViewById<View>(R.id.organizePages).isShown||viewer.findViewById<View>(R.id.send).isEnabled})
            pageAction("查看原图第 1 页")
            fun shown(v:View):Boolean= (v is android.widget.ImageView && v.id==R.id.originalImage && v.isShown && v.drawable!=null) || (v is android.view.ViewGroup && (0 until v.childCount).any{shown(v.getChildAt(it))})
            UiTestSync.await("冻结原图实际显示"){UiTestSync.main{android.view.inspector.WindowInspector.getGlobalWindowViews().any{shown(it)}}}
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-three-strict-original.png"));dialog("关闭")
            assertEquals(one.pages,runBlocking{PrivateAnswerPagesClient(ctx).manifest(r,q1)!!.pages})
        }finally{UiTestSync.finishMatching{it is EssayPrivatePagesActivity||it is EssayLearningActivity||it is MainActivity};CloudSync.clear(ctx)}
    }
    @Test fun practiceExplicitUploadAndMissingPagesPreventManualSubmit(){
        val s=session();CloudSync.save(ctx,s);val api=EssayLearningClient(ctx);val key=EssayPrivatePageClient.owner(s.baseUrl,s.accountId!!);val out=PrivatePageOutbox(ctx)
        try {
            val a=open();val paper=runBlocking{api.catalog(s)}.papers.single{it.gid==args.getString("paper")}
            click(paper.name);click("专项练习（不限时）");click("整卷练习")
            UiTestSync.await("专项原稿入口已可用"){UiTestSync.main{a.findViewById<View>(R.id.originals).isShown&&a.findViewById<View>(R.id.answer).isEnabled}}
            val record=runBlocking{api.catalog(s)}.attempts.first{it.mode=="practice"&&it.state=="active"}.gid
            val snapshot=runBlocking{api.snapshot(s,record)};val q=snapshot.questions.first().gid
            val orig=openImage(a);chooseImage(orig,2)
            val p=out.list(key,record,q).single();button(orig,R.id.send);dialog("取消")
            assertTrue(runBlocking{PrivateAnswerPagesClient(ctx).manifest(record,q)!!.pages.isEmpty()})
            button(orig,R.id.send);dialog("确认上传")
            UiTestSync.await("明确上传已确认一页"){runBlocking{PrivateAnswerPagesClient(ctx).manifest(record,q)!!.pages.any{it.id==p.id}}&&out.list(key,record,q).isEmpty()}
            val missing=runBlocking{PrivateAnswerPagesClient(ctx).manifest(record,q)!!};assertEquals(listOf(2),missing.missing)
            button(orig,R.id.submit);UiTestSync.awaitActivity(EssayLearningActivity::class.java,"返回专项并尝试交卷")
            button(a,R.id.submit);dialog("确认交卷")
            UiTestSync.await("缺页明确阻止手工交卷"){UiTestSync.main{a.findViewById<TextView>(R.id.status).text.toString().contains("缺页")}}
            assertFalse(runBlocking{api.snapshot(s,record).attempt.submitted})
            val again=openImage(a);chooseImage(again,2)
            val p2=out.list(key,record,q).single();assertEquals(2,p2.order)
            button(again,R.id.send);dialog("确认上传")
            UiTestSync.await("两页实际收件并核对"){runBlocking{PrivateAnswerPagesClient(ctx).manifest(record,q)!!.pages.size==2}&&out.list(key,record,q).isEmpty()}
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-original-practice-received.png"))
            button(again,R.id.submit);UiTestSync.awaitActivity(EssayLearningActivity::class.java,"专项答卷已收齐")
            button(a,R.id.submit);dialog("确认交卷")
            UiTestSync.await("专项已真实交卷"){runBlocking{api.snapshot(s,record).attempt.submitted}}
            val m=runBlocking{PrivateAnswerPagesClient(ctx).manifest(record,q)!!};assertTrue(m.frozenAnswerRev>0);assertEquals(listOf(p.id,p2.id),m.pages.map{it.id});assertTrue(m.missing.isEmpty())
        }finally{UiTestSync.finishMatching{it is EssayPrivatePagesActivity||it is EssayLearningActivity||it is MainActivity};CloudSync.clear(ctx)}
    }

    private fun enterDialog(text:String){
        fun find(v:View):EditText?{
            if(v is EditText&&v.id==R.id.etInput&&v.isShown)return v
            if(v is android.view.ViewGroup)for(i in 0 until v.childCount)find(v.getChildAt(i))?.let{return it}
            return null
        }
        UiTestSync.await("实际输入弹窗"){UiTestSync.main{android.view.inspector.WindowInspector.getGlobalWindowViews().any{find(it)!=null}}}
        UiTestSync.main{android.view.inspector.WindowInspector.getGlobalWindowViews().firstNotNullOf{find(it)}.setText(text)}
    }
    private fun pageAction(text:String){
        fun find(v:View):View?{
            if(v.contentDescription?.toString()==text&&v.isShown&&v.isEnabled&&v.isClickable)return v
            if(v is android.view.ViewGroup)for(i in 0 until v.childCount)find(v.getChildAt(i))?.let{return it}
            return null
        }
        UiTestSync.await("实际页操作 "+text){UiTestSync.main{
            val v=android.view.inspector.WindowInspector.getGlobalWindowViews().firstNotNullOfOrNull{find(it)}
            if(v==null)false else{v.requestRectangleOnScreen(android.graphics.Rect(0,0,v.width,v.height),true);v.performClick()}
        }}
    }
    @Test fun editReceivedPagesAndViewFrozenOriginal(){
        val s=session();CloudSync.save(ctx,s)
        val api=EssayLearningClient(ctx);val images=EssayPrivatePageClient(ctx);val pages=PrivateAnswerPagesClient(ctx)
        val key=EssayPrivatePageClient.owner(s.baseUrl,s.accountId!!);val out=PrivatePageOutbox(ctx)
        try{
            val a=open();val paper=runBlocking{api.catalog(s)}.papers.single{it.gid==args.getString("paper")}
            click(paper.name);click("专项练习（不限时）");click("整卷练习")
            UiTestSync.await("专项编辑原稿入口"){UiTestSync.main{a.findViewById<View>(R.id.originals).isShown&&a.findViewById<View>(R.id.answer).isEnabled}}
            val record=runBlocking{api.catalog(s)}.attempts.first{it.mode=="practice"&&it.state=="active"}.gid
            val q=runBlocking{api.snapshot(s,record)}.questions.first().gid
            val orig=openImage(a)
            val ids=mutableListOf<String>()
            repeat(2){
                chooseImage(orig,3)
                val pending=out.list(key,record,q).single();ids.add(pending.id)
                // While a selected file is waiting, the received-page write buttons remain unavailable.
                assertTrue(UiTestSync.main{!orig.findViewById<View>(R.id.organizePages).isShown})
                button(orig,R.id.send);dialog("确认上传")
                UiTestSync.await("中心精确收件"){out.list(key,record,q).isEmpty()&&runBlocking{pages.manifest(record,q)!!.pages.any{it.id==pending.id}}}
            }
            val old=runBlocking{pages.manifest(record,q)!!};assertEquals(ids,old.pages.map{it.id});assertEquals(listOf(3),old.missing)
            pageAction("编辑原稿第 2 页");click("移动或交换页位");enterDialog("3");dialog("核对页位");dialog("取消")
            assertEquals(old.revision,runBlocking{pages.manifest(record,q)!!.revision})
            pageAction("编辑原稿第 2 页");click("移动或交换页位");enterDialog("3");dialog("核对页位");dialog("确认调整")
            UiTestSync.await("移动入缺位精确回读"){runBlocking{pages.manifest(record,q)!!.revision==old.revision+1}}
            val moved=runBlocking{pages.manifest(record,q)!!};assertEquals(listOf(2),moved.missing);assertEquals(3,moved.pages.last().order)
            assertEquals(old.pages.map{it.copy(order=if(it.id==ids[1])3 else 1)},moved.pages)
            // Isolated second-client authoritative CAS changes the same manifest.
            val stale=runBlocking{images.target(s,record,q)}
            val concurrent=runBlocking{images.reorder(stale,listOf(ids[0] to 3,ids[1] to 1),3)}
            assertEquals(stale.manifest.revision+1,concurrent.manifest.revision)
            assertTrue(runCatching{runBlocking{images.removeReceived(stale,stale.manifest.pages.first())}}.isFailure)
            assertEquals(concurrent.manifest.revision,runBlocking{pages.manifest(record,q)!!.revision})
            button(orig,R.id.refresh)
            UiTestSync.await("并发目录已更新"){UiTestSync.main{orig.findViewById<TextView>(R.id.received).text.toString().contains("2/3")}}
            pageAction("编辑原稿第 3 页");click("删除已接收页");dialog("取消")
            assertEquals(concurrent.manifest.revision,runBlocking{pages.manifest(record,q)!!.revision})
            pageAction("编辑原稿第 3 页");click("删除已接收页");dialog("确认删除中心页")
            UiTestSync.await("删除已确认"){runBlocking{pages.manifest(record,q)!!.pages.size==1}}
            val deleted=runBlocking{pages.manifest(record,q)!!}
            assertEquals(concurrent.manifest.revision+1,deleted.revision);assertEquals(listOf(ids[1]),deleted.pages.map{it.id})
            assertEquals(listOf(2,3),deleted.missing);assertEquals(3,deleted.expected)
            button(orig,R.id.submit);UiTestSync.awaitActivity(EssayLearningActivity::class.java,"回答题卡验证缺页")
            button(a,R.id.submit);dialog("确认交卷")
            UiTestSync.await("编辑删除引入缺页且阻止提交"){UiTestSync.main{a.findViewById<TextView>(R.id.status).text.toString().contains("缺页")}}
            assertFalse(runBlocking{api.snapshot(s,record).attempt.submitted})
            val edit=openImage(a)
            button(edit,R.id.organizePages);enterDialog("1");dialog("核对整理");dialog("确认调整")
            UiTestSync.await("整理总页数精确确认"){runBlocking{pages.manifest(record,q)!!.expected==1}}
            val ready=runBlocking{pages.manifest(record,q)!!};assertEquals(deleted.revision+1,ready.revision);assertTrue(ready.missing.isEmpty())
            assertEquals(deleted.pages,ready.pages)
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-original-edited.png"))
            button(edit,R.id.submit);UiTestSync.awaitActivity(EssayLearningActivity::class.java,"返回已整理答卷")
            button(a,R.id.submit);dialog("确认交卷")
            UiTestSync.await("中心实际冻结"){runBlocking{api.snapshot(s,record).attempt.submitted}}
            val frozen=runBlocking{pages.manifest(record,q)!!};assertTrue(frozen.frozenAnswerRev>0);assertEquals(ready.pages,frozen.pages)
            val viewer=openImage(a);UiTestSync.await("冻结查看按钮"){device.findObject(UiSelector().description("查看原图第 1 页")).exists()}
            assertFalse(UiTestSync.main{viewer.findViewById<View>(R.id.organizePages).isShown||viewer.findViewById<View>(R.id.send).isEnabled})
            pageAction("查看原图第 1 页")
            fun image(v:View):android.widget.ImageView?{
                if(v is android.widget.ImageView&&v.id==R.id.originalImage&&v.isShown&&v.drawable!=null)return v
                if(v is android.view.ViewGroup)for(i in 0 until v.childCount)image(v.getChildAt(i))?.let{return it}
                return null
            }
            UiTestSync.await("冻结原图实际显示"){UiTestSync.main{android.view.inspector.WindowInspector.getGlobalWindowViews().any{image(it)!=null}}}
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-original-frozen-view.png"))
            dialog("关闭")
            val after=runBlocking{pages.manifest(record,q)!!};assertEquals(frozen.revision,after.revision);assertEquals(frozen.pages,after.pages)
            assertTrue(runCatching{runBlocking{images.removeReceived(images.target(s,record,q),after.pages.single())}}.isFailure)
            assertEquals(after.revision,runBlocking{pages.manifest(record,q)!!.revision})
            val route=s.baseUrl+"/v1/records/"+record+"/questions/"+q+"/private-pages/"
            fun raw(method:String,url:String,body:ByteArray?=null):Int{
                val c=(java.net.URL(url).openConnection() as java.net.HttpURLConnection).apply{
                    requestMethod=method;instanceFollowRedirects=false;connectTimeout=10000;readTimeout=10000
                    setRequestProperty("Authorization","Bearer "+s.token)
                    if(body!=null){doOutput=true;setRequestProperty("Content-Type","application/json");setFixedLengthStreamingMode(body.size)}
                }
                return try{if(body!=null)c.outputStream.use{it.write(body)};c.responseCode} finally {c.disconnect()}
            }
            val page=after.pages.single()
            assertEquals(409,raw("DELETE",route+page.id+"?baseRev="+after.revision))
            val body=org.json.JSONObject().put("baseRev",after.revision).put("expectedPages",2)
                .put("pages",org.json.JSONArray().put(org.json.JSONObject().put("pageId",page.id).put("order",2)))
            assertEquals(409,raw("PUT",route+"order",body.toString().toByteArray(Charsets.UTF_8)))
            assertEquals(after.revision,runBlocking{pages.manifest(record,q)!!.revision})
        }finally{UiTestSync.finishMatching{it is EssayPrivatePagesActivity||it is EssayLearningActivity||it is MainActivity};CloudSync.clear(ctx)}
    }
    @Test fun threePlatformActualSharedRecord(){
        val s=session(); val api=EssayLearningClient(ctx); val pages=PrivateAnswerPagesClient(ctx)
        val record=requireNotNull(args.getString("webRecord"))
        val key=EssayPrivatePageClient.owner(s.baseUrl,s.accountId!!); val out=PrivatePageOutbox(ctx)
        val evidence=File(ctx.getExternalFilesDir(null),"essay-three-ready.txt")
        try{
            CloudSync.save(ctx,s)
            val a=open(); click("专项练习 · 进行中")
            UiTestSync.await("Edge真实保存文本"){UiTestSync.main{a.findViewById<EditText>(R.id.answer).text.toString()=="EDGE-FIRST"}}
            val q=runBlocking{api.snapshot(s,record)}.questions.single().gid
            UiTestSync.main{a.findViewById<EditText>(R.id.answer).setText("ANDROID-UNSAVED")}
            UiTestSync.await("本机草稿已持久"){com.lytree.qbank.data.cloud.EssayLocalJournal(ctx,s).draft(record,q)?.text=="ANDROID-UNSAVED"}
            evidence.writeText(record)
            UiTestSync.await("Wails真实跨端保存冲突",90000){UiTestSync.main{a.findViewById<TextView>(R.id.conflictText).isShown&&a.findViewById<TextView>(R.id.conflictText).text.toString().contains("WAILS-REMOTE")}}
            assertEquals("ANDROID-UNSAVED",UiTestSync.main{a.findViewById<EditText>(R.id.answer).text.toString()})
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-three-conflict.png"))
            button(a,R.id.resolveConflict);dialog("保留并重新核对")
            assertEquals("WAILS-REMOTE",runBlocking{api.snapshot(s,record).drafts[q]!!.text})
            button(a,R.id.save)
            UiTestSync.await("Android明确保存"){runBlocking{api.snapshot(s,record).drafts[q]!!.text}=="ANDROID-UNSAVED"}
            val orig=openImage(a);chooseImage(orig,2)
            val p1=out.list(key,record,q).single()
            button(orig,R.id.send);Thread.sleep(2300);assertTrue(runBlocking{pages.manifest(record,q)!!.pages.isEmpty()});dialog("确认上传")
            UiTestSync.await("第一原稿已收"){runBlocking{pages.manifest(record,q)!!.pages.size==1}&&out.list(key,record,q).isEmpty()}
            button(orig,R.id.submit);UiTestSync.awaitActivity(EssayLearningActivity::class.java,"返回专项")
            val again=openImage(a);chooseImage(again,2)
            val p2=out.list(key,record,q).single();assertEquals(2,p2.order)
            button(again,R.id.send);Thread.sleep(2300);assertEquals(1,runBlocking{pages.manifest(record,q)!!.pages.size});dialog("确认上传")
            UiTestSync.await("第二原稿已收"){runBlocking{pages.manifest(record,q)!!.pages.size==2}&&out.list(key,record,q).isEmpty()}
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-three-originals.png"))
            button(again,R.id.submit);UiTestSync.awaitActivity(EssayLearningActivity::class.java,"返回专项")
            button(a,R.id.submit);dialog("确认交卷")
            UiTestSync.await("共同记录冻结"){runBlocking{api.snapshot(s,record).attempt.submitted}}
            val frozen=runBlocking{pages.manifest(record,q)!!}
            assertEquals(listOf(p1.id,p2.id),frozen.pages.map{it.id});assertTrue(frozen.frozenAnswerRev>0)
            UiTestSync.await("桌面真实确认成绩",90000){runBlocking{api.review(s,record,q).earned==13.5}}
            button(a,R.id.review)
            UiTestSync.await("Android读取桌面人工成绩"){UiTestSync.main{a.findViewById<TextView>(R.id.reviewContent).text.toString().contains("13.5/20")}}
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-three-review.png"))
            val final=runBlocking{pages.manifest(record,q)!!};assertEquals(frozen.pages,final.pages);assertEquals(frozen.frozenAnswerRev,final.frozenAnswerRev)
        }finally{
            evidence.delete();UiTestSync.finishMatching{it is EssayPrivatePagesActivity||it is EssayLearningActivity||it is MainActivity};CloudSync.clear(ctx)
        }
    }

}
