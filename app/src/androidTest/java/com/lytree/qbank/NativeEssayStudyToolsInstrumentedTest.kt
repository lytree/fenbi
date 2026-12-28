package com.lytree.qbank

import android.app.Activity
import android.content.Intent
import android.graphics.Rect
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.EssayLearningClient
import com.lytree.qbank.data.cloud.EssayStudyToolsClient as S
import com.lytree.qbank.ui.essay.EssayLearningActivity
import com.lytree.qbank.ui.essay.EssayStudyToolsActivity as Tools
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

/** Real loopback center and private bankqa namespace only; no external/model/production writes. */
@RunWith(AndroidJUnit4::class)
class NativeEssayStudyToolsInstrumentedTest {
    private val ins=InstrumentationRegistry.getInstrumentation()
    private val ctx=ins.targetContext
    private val args=InstrumentationRegistry.getArguments()
    private val device=UiDevice.getInstance(ins)
    private fun session():CloudSync.Session {
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&args.getString("essayToolsQa")=="true")
        val base=args.getString("base")!!;require(base=="http://127.0.0.1:51925")
        return CloudSync.Session(base,args.getString("identifier")!!,args.getString("token")!!,Long.MAX_VALUE,args.getString("accountId")!!)
    }
    private fun <T:View> find(v:View,match:(View)->T?):T?{
        match(v)?.let{return it}
        if(v is ViewGroup)for(i in 0 until v.childCount)find(v.getChildAt(i),match)?.let{return it}
        return null
    }
    private fun clickable(v:View,text:String):View?=find(v){n->
        if(n is TextView&&n.text.toString()==text&&n.isEnabled&&n.isShown){
            var p:View?=n
            while(p!=null&&!p.isClickable)p=p.parent as? View
            p?.takeIf{it.isEnabled&&it.isShown}
        }else null
    }
    private fun click(a:Activity,text:String){
        UiTestSync.await("实际控件 "+text){UiTestSync.main{clickable(a.window.decorView,text)!=null}}
        UiTestSync.main{val v=clickable(a.window.decorView,text)!!;v.requestRectangleOnScreen(Rect(0,0,v.width,v.height),true);assertTrue(v.performClick())}
    }
    private fun dialog(text:String,edit:String?=null){
        UiTestSync.await("实际弹窗 "+text){UiTestSync.main{android.view.inspector.WindowInspector.getGlobalWindowViews().any{clickable(it,text)!=null}}}
        UiTestSync.main{
            val window=android.view.inspector.WindowInspector.getGlobalWindowViews().first{clickable(it,text)!=null}
            if(edit!=null){val e=find(window){it as? EditText};assertNotNull(e);e!!.setText(edit)}
            assertTrue(clickable(window,text)!!.performClick())
        }
    }
    private fun status(a:Tools,part:String){UiTestSync.await("实际状态 "+part){UiTestSync.main{a.findViewById<TextView>(R.id.status).text.toString().contains(part)}}}
    private fun open(record:String):EssayLearningActivity{
        ins.startActivitySync(Intent(ctx,EssayLearningActivity::class.java).putExtra(EssayLearningActivity.RECORD,record).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return UiTestSync.awaitActivity(EssayLearningActivity::class.java,"实际申论答题卡")
    }
    private fun openTool(a:EssayLearningActivity,label:String,firstStatus:String):Tools{
        click(a,label);val tool=UiTestSync.awaitActivity(Tools::class.java,"原生专用工具");status(tool,firstStatus);return tool
    }
    private fun closeTool(a:Tools){UiTestSync.main{a.finish()};UiTestSync.awaitActivity(EssayLearningActivity::class.java,"返回原生答题卡")}
    private fun submit(a:EssayLearningActivity,api:EssayLearningClient,s:CloudSync.Session,record:String){
        click(a,"交卷并冻结");dialog("确认交卷");UiTestSync.await("已交卷"){runBlocking{api.snapshot(s,record).attempt.submitted}}
    }
    @Test fun manualStudyConflictPreservesLocalAndDedicatedDueQueue(){
        val s=session();CloudSync.save(ctx,s);val api=EssayLearningClient(ctx);val tools=S(ctx)
        try{
            val paper=runBlocking{api.catalog(s)}.papers.single{it.gid=="paper"}
            val attempt=runBlocking{api.start(s,EssayLearningClient.Start(paper.gid,paper.revision,UUID.randomUUID().toString(),"practice",listOf("q1")))}
            val r=attempt.gid;val q="q1"
            val a=open(r);val first=openTool(a,"人工材料拆解与提纲","中心已保存")
            click(first,"选择段落 p1");status(first,"本机未保存")
            click(first,"编辑笔记 1");dialog("确认本机修改","Android本机拆解");status(first,"本机未保存")
            click(first,"添加提纲项");status(first,"本机未保存")
            click(first,"编辑标题 1");dialog("确认本机修改","Android标题");status(first,"本机未保存")
            click(first,"引用 选段 1 / 提纲 1");status(first,"本机未保存")
            assertEquals(0,runBlocking{tools.study(s,r,q)}.revision)
            val remote=runBlocking{tools.study(s,r,q)}
            val other=S.Document(listOf(S.Selection(S.Ref("m1","p2"),"另一端","Remote 已保存")),emptyList())
            assertEquals(1,runBlocking{tools.save(s,r,q,remote,other)})
            click(first,"保存材料笔记");dialog("确认保存材料笔记");status(first,"中心已有其他版本")
            assertEquals(other,runBlocking{tools.study(s,r,q)}.document)
            closeTool(first)
            val restored=openTool(a,"人工材料拆解与提纲","中心已有其他版本")
            click(restored,"查看本机笔记");dialog("关闭")
            click(restored,"核对后保留本机版本");dialog("保留本机并重新绑定");status(restored,"已重新绑定")
            assertEquals(1,runBlocking{tools.study(s,r,q)}.revision)
            click(restored,"保存材料笔记");dialog("确认保存材料笔记");status(restored,"中心已核对收到相同笔记")
            val saved=runBlocking{tools.study(s,r,q)}
            assertEquals(2,saved.revision);assertEquals("Android本机拆解",saved.document.selections.single().note)
            assertEquals("Android标题",saved.document.outline.single().title);assertEquals(listOf(S.Ref("m1","p1")),saved.document.outline.single().references)
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-study-android-v2.png"))
            closeTool(restored)
            // This fixture has no originals and the central submit rules accept no draft response.
            submit(a,api,s,r)
            val excerpts=openTool(a,"申论专用摘录","明确确认才写入")
            click(excerpts,"从来源 1 摘录");dialog("下一步")
            dialog("论点");dialog("核对摘录","Android摘录笔记");dialog("确认保存摘录")
            status(excerpts,"摘录已核对")
            val card=runBlocking{tools.recitation(s,r,q)}.cards.single()
            assertEquals("Android摘录笔记",card.note);assertFalse(card.queued)
            click(excerpts,"加入申论复习");dialog("确认加入复习");status(excerpts,"中心已确认")
            assertTrue(runBlocking{tools.recitation(s,r,q)}.cards.single().queued)
            closeTool(excerpts)
            UiTestSync.main{a.onBackPressedDispatcher.onBackPressed()}
            val queue=openTool(a,"申论到期复习","只读取当前账号")
            assertEquals(1,runBlocking{tools.queue(s)}.total)
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-due-android.png"))
            click(queue,"已记住");dialog("确认已记住");status(queue,"中心已确认")
            assertEquals(0,runBlocking{tools.queue(s)}.total)
            val reviewed=runBlocking{tools.recitation(s,r,q)}.cards.single()
            assertEquals(1,reviewed.count);assertEquals(card.gid,reviewed.gid);assertTrue(reviewed.due>runBlocking{tools.recitation(s,r,q)}.now)
        }finally{UiTestSync.finishMatching{it is Tools||it is EssayLearningActivity};CloudSync.clear(ctx)}
    }
    @Test fun strictActiveAttemptHidesToolsAndCenterRejectsDirectRead(){
        val s=session();CloudSync.save(ctx,s);val api=EssayLearningClient(ctx);val tools=S(ctx)
        try{
            val paper=runBlocking{api.catalog(s)}.papers.single{it.gid=="paper"}
            val r=runBlocking{api.start(s,EssayLearningClient.Start(paper.gid,paper.revision,UUID.randomUUID().toString(),"simulation",emptyList()))}.gid
            val a=open(r);UiTestSync.await("严格答题卡已准备"){UiTestSync.main{a.findViewById<View>(R.id.answer).isEnabled}}
            assertFalse(UiTestSync.main{a.findViewById<View>(R.id.studyTools).isShown});assertFalse(UiTestSync.main{a.findViewById<View>(R.id.excerpts).isShown})
            val study=runBlocking{runCatching{tools.study(s,r,"q1")}.exceptionOrNull()}
            val excerpt=runBlocking{runCatching{tools.recitation(s,r,"q1")}.exceptionOrNull()}
            assertEquals(409,(study as EssayLearningClient.Failure).status);assertEquals(409,(excerpt as EssayLearningClient.Failure).status)
        }finally{UiTestSync.finishMatching{it is Tools||it is EssayLearningActivity};CloudSync.clear(ctx)}
    }
    @Test fun threePlatformStudyAndQueue(){
        val s=session();CloudSync.save(ctx,s);val api=EssayLearningClient(ctx);val tools=S(ctx)
        val r=requireNotNull(args.getString("webRecord"));val q="q1"
        try{
            assertTrue(runBlocking{api.snapshot(s,r).attempt.submitted})
            val a=open(r);val study=openTool(a,"人工材料拆解与提纲","中心已保存")
            if(args.getString("resumeStudyQa")=="true"){
                assertEquals(2,runBlocking{tools.study(s,r,q)}.revision)
                click(study,"编辑笔记 1")
                UiTestSync.main{val window=android.view.inspector.WindowInspector.getGlobalWindowViews().first{clickable(it,"确认本机修改")!=null};assertEquals("ANDROID-STUDY",find(window){it as? EditText}!!.text.toString())}
                dialog("取消")
                device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-three-study.png"))
                closeTool(study);UiTestSync.main{a.onBackPressedDispatcher.onBackPressed()}
                val queue=openTool(a,"申论到期复习","只读取当前账号")
                assertEquals(2,runBlocking{tools.queue(s)}.total)
                val readback=runBlocking{tools.recitation(s,r,q)}.cards
                assertEquals(2,readback.size);assertEquals(1,readback.sumOf{it.count});assertEquals(2,readback.map{it.sourceHash}.distinct().size)
                device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-three-again.png"))
                return
            }
            assertEquals("EDGE-STUDY",runBlocking{tools.study(s,r,q)}.document.selections.single().note)
            click(study,"编辑笔记 1")
            UiTestSync.main{val window=android.view.inspector.WindowInspector.getGlobalWindowViews().first{clickable(it,"确认本机修改")!=null};assertEquals("EDGE-STUDY",find(window){it as? EditText}!!.text.toString())}
            dialog("确认本机修改","ANDROID-STUDY");status(study,"本机未保存")
            click(study,"保存材料笔记");dialog("确认保存材料笔记");status(study,"中心已核对收到相同笔记")
            assertEquals(2,runBlocking{tools.study(s,r,q)}.revision)
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-three-study.png"))
            closeTool(study)
            val excerpts=openTool(a,"申论专用摘录","明确确认才写入")
            val existing=runBlocking{tools.recitation(s,r,q)}.cards.single();assertEquals("EDGE-EXCERPT",existing.note)
            click(excerpts,"加入申论复习");dialog("确认加入复习");status(excerpts,"中心已确认")
            click(excerpts,"从来源 2 摘录");dialog("下一步");dialog("论点");dialog("核对摘录","ANDROID-EXCERPT");dialog("确认保存摘录");status(excerpts,"摘录已核对")
            click(excerpts,"加入申论复习");dialog("确认加入复习");status(excerpts,"中心已确认")
            val cards=runBlocking{tools.recitation(s,r,q)}.cards
            assertEquals(2,cards.size);assertTrue(cards.all{it.queued});assertEquals(2,cards.map{it.sourceHash}.distinct().size)
            closeTool(excerpts);UiTestSync.main{a.onBackPressedDispatcher.onBackPressed()}
            val queue=openTool(a,"申论到期复习","只读取当前账号")
            assertEquals(2,runBlocking{tools.queue(s)}.total)
            click(queue,"再练一次");dialog("确认再练一次");status(queue,"中心已确认")
            assertEquals(2,runBlocking{tools.queue(s)}.total)
            assertEquals(1,runBlocking{tools.recitation(s,r,q)}.cards.sumOf{it.count})
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-three-again.png"))
        }finally{UiTestSync.finishMatching{it is Tools||it is EssayLearningActivity};CloudSync.clear(ctx)}
    }

    @Test fun actualPagedQueueAndConfirmedComment(){
        val s=session();CloudSync.save(ctx,s);val api=EssayLearningClient(ctx);val tools=S(ctx)
        val r=requireNotNull(args.getString("webRecord"));val q="q2"
        try{
            assertTrue(runBlocking{api.snapshot(s,r).attempt.submitted})
            val a=open(r);val excerpts=openTool(a,"申论专用摘录","明确确认才写入")
            val state=runBlocking{tools.recitation(s,r,q)}
            val source=state.sources.single{it.kind=="confirmed_comment"}
            assertEquals("采用明确措施，完善服务体系。",source.text)
            assertTrue(state.cards.isEmpty())
            val sourceIndex=state.sources.indexOf(source)+1
            click(excerpts,"从来源 $sourceIndex 摘录");dialog("下一步")
            dialog("论点");dialog("核对摘录","ANDROID-HUMAN-COMMENT");dialog("确认保存摘录");status(excerpts,"摘录已核对")
            val created=runBlocking{tools.recitation(s,r,q)}.cards.single()
            assertEquals("confirmed_comment",created.sourceKind);assertEquals(source.revision,created.sourceRevision);assertEquals(source.text,created.excerpt)
            click(excerpts,"加入申论复习");dialog("确认加入复习");status(excerpts,"中心已确认")
            closeTool(excerpts);UiTestSync.main{a.onBackPressedDispatcher.onBackPressed()}
            val queue=openTool(a,"申论到期复习","只读取当前账号")
            val p1=runBlocking{tools.queue(s)}
            assertEquals(33,p1.total);assertEquals(30,p1.entries.size);assertNotNull(p1.next)
            val p2=runBlocking{tools.queue(s,p1.next)}
            assertEquals(3,p2.entries.size);assertNull(p2.next);assertEquals(33,(p1.entries+p2.entries).map{it.card.gid}.distinct().size)
            fun containsNote(note:String):Boolean=UiTestSync.main{find(queue.window.decorView){v->(v as? TextView)?.takeIf{it.text.toString().contains("\n笔记："+note+"\n已复习 ")}}!=null}
            UiTestSync.await("原生首页实际30卡"){p1.entries.all{containsNote(it.card.note)}&&p2.entries.none{containsNote(it.card.note)}}
            click(queue,"下一页到期摘录")
            UiTestSync.await("原生次页实际3卡"){p2.entries.all{containsNote(it.card.note)}&&p1.entries.none{containsNote(it.card.note)}}
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-paged-android-tail.png"))
            val known=p2.entries.first().card
            click(queue,"已记住");dialog("确认已记住");status(queue,"中心已确认")
            val afterKnown=runBlocking{tools.recitation(s,known.record,known.question)}.cards.single{it.gid==known.gid}
            assertEquals(known.count+1,afterKnown.count);assertEquals(known.revision+1,afterKnown.revision)
            val now=runBlocking{tools.queue(s)};assertEquals(32,now.total);assertTrue(afterKnown.due-now.now in 86370000L..86400000L)
            val again=now.entries.first().card
            click(queue,"再练一次");dialog("确认再练一次");status(queue,"中心已确认")
            val afterAgain=runBlocking{tools.recitation(s,again.record,again.question)}.cards.single{it.gid==again.gid}
            assertEquals(again.count+1,afterAgain.count);assertEquals(again.revision+1,afterAgain.revision)
            val final=runBlocking{tools.queue(s)};assertEquals(32,final.total);assertTrue(afterAgain.due<=final.now)
            val tail=runBlocking{tools.queue(s,final.next)};assertEquals(2,tail.entries.size)
            assertEquals(32,(final.entries+tail.entries).map{it.card.gid}.distinct().size)
            assertTrue((final.entries+tail.entries).any{it.card.gid==afterAgain.gid});assertFalse((final.entries+tail.entries).any{it.card.gid==afterKnown.gid})
            File(ctx.getExternalFilesDir(null),"essay-paged-android-actions.txt").writeText(org.json.JSONObject().put("known",known.gid).put("again",again.gid).put("knownDue",afterKnown.due).put("againDue",afterAgain.due).toString())
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"essay-paged-android-after.png"))
        }finally{UiTestSync.finishMatching{it is Tools||it is EssayLearningActivity};CloudSync.clear(ctx)}
    }
}
