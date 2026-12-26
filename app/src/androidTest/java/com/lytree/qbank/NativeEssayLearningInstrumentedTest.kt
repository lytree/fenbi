package com.lytree.qbank

import android.content.Intent
import android.widget.EditText
import android.widget.TextView
import android.view.View
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.EssayLearningClient
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.essay.EssayLearningActivity
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
@RunWith(AndroidJUnit4::class)
class NativeEssayLearningInstrumentedTest {
    private val ins=InstrumentationRegistry.getInstrumentation()
    private val ctx=ins.targetContext
    private val args=InstrumentationRegistry.getArguments()
    private val device=UiDevice.getInstance(ins)
    private fun session():CloudSync.Session{
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&args.getString("nativeEssayQa")=="true")
        val base=args.getString("base")!!
        require(base=="http://127.0.0.1:51924")
        return CloudSync.Session(base,args.getString("identifier")!!,args.getString("token")!!,Long.MAX_VALUE,args.getString("accountId")!!)
    }
    private fun clickText(text:String){
        val node=UiTestSync.visible(UiSelector().text(text),text);assertTrue("click "+text,node.click())
    }
    private fun button(a:EssayLearningActivity,id:Int){
        UiTestSync.await("实际按钮可用 "+id){UiTestSync.main{a.findViewById<View>(id).isEnabled}}
        UiTestSync.main{val v=a.findViewById<View>(id);v.requestRectangleOnScreen(android.graphics.Rect(0,0,v.width,v.height),true);assertTrue(v.performClick())}
    }
    private fun dialog(text:String){
        fun find(v:View):TextView?{if(v is TextView&&v.text.toString()==text&&v.isClickable&&v.isEnabled&&v.isShown)return v
            if(v is android.view.ViewGroup)for(i in 0 until v.childCount)find(v.getChildAt(i))?.let{return it};return null}
        UiTestSync.await("实际弹窗 "+text){UiTestSync.main{android.view.inspector.WindowInspector.getGlobalWindowViews().any{find(it)!=null}}}
        UiTestSync.main{assertTrue(android.view.inspector.WindowInspector.getGlobalWindowViews().firstNotNullOf{find(it)}.performClick())}
    }
    private fun open():EssayLearningActivity {
        val m=ins.startActivitySync(Intent(ctx,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        UiTestSync.awaitActivity(MainActivity::class.java,"真实学习端首页")
        UiTestSync.main{m.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_recite;m.supportFragmentManager.executePendingTransactions()}
        clickText("申论专用训练")
        return UiTestSync.awaitActivity(EssayLearningActivity::class.java,"S6专用目录")
    }
    private fun back(a:EssayLearningActivity){UiTestSync.main{a.onBackPressedDispatcher.onBackPressed()}}
    private fun text(a:EssayLearningActivity,value:String)=UiTestSync.main{a.findViewById<EditText>(R.id.answer).setText(value)}
    private fun answer(a:EssayLearningActivity)=UiTestSync.main{a.findViewById<EditText>(R.id.answer).text.toString()}
    // A separate synthetic center caller confirms the grade; the Android product only reads it.
    private fun confirmSyntheticGrade(s:CloudSync.Session,gid:String,q:String){
        val path=s.baseUrl+"/v1/client/essay-attempts/"+gid+"/questions/"+q+"/grading"
        fun call(url:String,body:org.json.JSONObject?):org.json.JSONObject {
            val connection=(java.net.URL(url).openConnection() as java.net.HttpURLConnection).apply{
                requestMethod=if(body==null)"GET" else "POST";instanceFollowRedirects=false;setRequestProperty("Authorization","Bearer "+s.token)
                if(body!=null){doOutput=true;setRequestProperty("Content-Type","application/json")}
            }
            try{body?.let{connection.outputStream.use{out->out.write(it.toString().toByteArray(Charsets.UTF_8))}};assertEquals(200,connection.responseCode);return org.json.JSONObject(connection.inputStream.bufferedReader().use{it.readText()})}finally{connection.disconnect()}
        }
        val before=call(path,null).getJSONObject("answer")
        val confirmed=call(path+"/confirm",org.json.JSONObject().put("baseRev",before.getInt("rev")).put("score",13.5).put("comment","合成人工确认")).getJSONObject("answer")
        assertEquals("confirmed",confirmed.getString("reviewStatus"));assertEquals(13.5,confirmed.getDouble("earned"),0.0)
    }
    @Test fun crossEndPracticeConflictAndStrictDeadline(){
        val s=session();CloudSync.save(ctx,s)
        val api=EssayLearningClient(ctx)
        val existing=args.getString("webRecord")!!
        val paper=args.getString("paper")!!
        val webText=args.getString("webText")!!
        try{
            assertTrue(runBlocking{api.capability(s)})
            val a=open()
            val entry=runBlocking{api.catalog(s)}.attempts.single{it.gid==existing}
            assertEquals("active",entry.state)
            UiTestSync.visible(UiSelector().text("专项练习 · 进行中"),"Web同一专用尝试").click()
            UiTestSync.await("Android读取Web已收原文字"){answer(a)==webText}
            val first=runBlocking{api.snapshot(s,existing)}
            val question=first.questions.single().gid
            text(a,"Android保留本机草稿")
            UiTestSync.await("加密本机草稿已持久"){com.lytree.qbank.data.cloud.EssayLocalJournal(ctx,s).draft(existing,question)?.text=="Android保留本机草稿"}
            val prior=first.drafts[question]!!
            val remoteText="另一端中心已收更新 "+System.nanoTime();runBlocking{api.save(s,existing,question,first.attempt.revision,prior.revision,remoteText)}
            UiTestSync.await("实际中心更新冲突"){UiTestSync.main{a.findViewById<TextView>(R.id.conflictText).isShown&&a.findViewById<TextView>(R.id.conflictText).text.toString().contains(remoteText)}}
            assertEquals("Android保留本机草稿",answer(a))
            button(a,R.id.resolveConflict);dialog("保留并重新核对")
            assertEquals(remoteText,runBlocking{api.snapshot(s,existing).drafts[question]!!.text})
            button(a,R.id.save)
            UiTestSync.await("重新明确保存"){runBlocking{api.snapshot(s,existing).drafts[question]!!.text}=="Android保留本机草稿"}
            button(a,R.id.submit);dialog("确认交卷")
            UiTestSync.await("同一Web记录已冻结"){runBlocking{api.snapshot(s,existing).attempt.submitted}}
            UiTestSync.await("已冻结专项"){UiTestSync.main{a.findViewById<View>(R.id.summary).isShown}}
            confirmSyntheticGrade(s,existing,question)
            button(a,R.id.review)
            UiTestSync.await("只读复核"){UiTestSync.main{a.findViewById<TextView>(R.id.reviewContent).isShown}}
            UiTestSync.await("读取真实中心人工确认分"){UiTestSync.main{a.findViewById<TextView>(R.id.reviewContent).text.toString().contains("13.5/20")}}
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"native-essay-practice.png"))
            back(a);UiTestSync.visible(UiSelector().text("已发布申论试卷"),"返回目录")
            val p=runBlocking{api.catalog(s)}.papers.single{it.gid==paper}
            clickText(p.name)
            clickText("严格模拟（整卷，中心计时）");dialog("确认开始")
            UiTestSync.visible(UiSelector().textContains("严格模拟"),"严格模拟原生答题卡")
            UiTestSync.await("严格模拟文字输入已启用"){UiTestSync.main{a.findViewById<View>(R.id.answer).isEnabled}}
            val strict=runBlocking{api.catalog(s)}.attempts.first{it.mode=="simulation"&&it.state=="active"}
            val q=runBlocking{api.snapshot(s,strict.gid)}
            assertTrue(q.questions.size>=2)
            text(a,"T前已被中心收到")
            button(a,R.id.save)
            UiTestSync.await("T前真实收件"){runBlocking{api.snapshot(s,strict.gid).drafts[q.questions[0].gid]?.text}=="T前已被中心收到"}
            UiTestSync.await("第一题中心收件后可切换"){UiTestSync.main{a.findViewById<View>(R.id.answer).isEnabled}}
            UiTestSync.main{val v=a.findViewById<android.view.ViewGroup>(R.id.nav).getChildAt(1);v.requestRectangleOnScreen(android.graphics.Rect(0,0,v.width,v.height),true);assertTrue(v.performClick())}
            UiTestSync.await("第二题题干加载"){UiTestSync.main{a.findViewById<TextView>(R.id.questionLabel).text.toString().contains("第 2 题")}}
            text(a,"T后未收到的本机草稿")
            UiTestSync.await("第二题未收文字本机已持久"){com.lytree.qbank.data.cloud.EssayLocalJournal(ctx,s).draft(strict.gid,q.questions[1].gid)?.text=="T后未收到的本机草稿"}
            UiTestSync.await("等待真实服务器截止冻结",90000){UiTestSync.main{a.findViewById<View>(R.id.summary).isShown}}
            val done=runBlocking{api.snapshot(s,strict.gid)}
            assertEquals("T前已被中心收到",done.drafts[q.questions[0].gid]!!.text)
            assertNull(done.drafts[q.questions[1].gid])
            val rejected=runCatching{runBlocking{api.save(s,strict.gid,q.questions[1].gid,done.attempt.revision,0,"迟到文字")}}.exceptionOrNull()
            assertTrue(rejected is EssayLearningClient.Failure&&rejected.status==409)
            UiTestSync.await("T后禁止编辑/保存"){UiTestSync.main{!a.findViewById<View>(R.id.answer).isEnabled&&!a.findViewById<View>(R.id.save).isEnabled}}
            UiTestSync.await("未收文字与冻结卷隔离"){UiTestSync.main{a.findViewById<TextView>(R.id.conflictText).isShown&&a.findViewById<TextView>(R.id.conflictText).text.toString().contains("本机未收文字（不计分）")}}
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"native-essay-strict.png"))
            assertTrue(runBlocking{api.statistics(s)}.getJSONArray("modes").length()>=2)
        } finally {
            UiTestSync.finishMatching{it is EssayLearningActivity||it is MainActivity}
            CloudSync.clear(ctx)
        }
    }
    @Test fun reopenFrozenStrictAndReadOnlyPractice(){
        val s=session();CloudSync.save(ctx,s)
        val api=EssayLearningClient(ctx)
        val strict=args.getString("strictRecord")!!
        val existing=args.getString("webRecord")!!
        try{
            val a=open()
            val p=runBlocking{api.snapshot(s,existing)}
            assertTrue(p.attempt.submitted)
            assertEquals("Android保留本机草稿",p.drafts[p.questions.single().gid]?.text)
            clickText("专项练习 · 已交卷 / 复核")
            UiTestSync.await("专项已冻结"){UiTestSync.main{a.findViewById<View>(R.id.summary).isShown}}
            button(a,R.id.review)
            UiTestSync.await("真实中心人工分"){UiTestSync.main{a.findViewById<TextView>(R.id.reviewContent).text.toString().contains("13.5/20")}}
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"native-essay-practice.png"))
            back(a)
            clickText("严格模拟 · 已交卷 / 复核")
            UiTestSync.await("中心已冻结"){UiTestSync.main{a.findViewById<View>(R.id.summary).isShown}}
            val done=runBlocking{api.snapshot(s,strict)}
            assertTrue(done.attempt.submitted)
            assertEquals("T前已被中心收到",done.drafts[done.questions[0].gid]?.text)
            assertNull(done.drafts[done.questions[1].gid])
            UiTestSync.main{assertTrue(a.findViewById<android.view.ViewGroup>(R.id.nav).getChildAt(1).performClick())}
            UiTestSync.await("本机未收文字独立显示"){UiTestSync.main{a.findViewById<TextView>(R.id.conflictText).isShown&&a.findViewById<TextView>(R.id.conflictText).text.toString().contains("本机未收文字（不计分）")}}
            assertEquals("T后未收到的本机草稿",com.lytree.qbank.data.cloud.EssayLocalJournal(ctx,s).draft(strict,done.questions[1].gid)?.text)
            assertTrue(UiTestSync.main{!a.findViewById<View>(R.id.answer).isEnabled&&!a.findViewById<View>(R.id.save).isEnabled})
            val rejected=runCatching{runBlocking{api.save(s,strict,done.questions[1].gid,done.attempt.revision,0,"迟到文字")}}.exceptionOrNull()
            assertTrue(rejected is EssayLearningClient.Failure&&rejected.status==409)
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"native-essay-strict.png"))
            assertTrue(runBlocking{api.statistics(s)}.getJSONArray("modes").length()>=2)
        } finally {UiTestSync.finishMatching{it is EssayLearningActivity||it is MainActivity};CloudSync.clear(ctx)}
    }
}
