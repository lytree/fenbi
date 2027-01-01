package com.lytree.qbank

import android.content.Intent
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.ScrollView
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.EssayLearningClient
import com.lytree.qbank.ui.essay.EssayLearningActivity
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Explicit isolated-device fixture; never launches or writes the formal app. */
@RunWith(AndroidJUnit4::class)
class NativeEssayLayoutInstrumentedTest {
    @Test fun perQuestionLayoutAndOriginalDraftSurviveRecreation(){
        val ins=InstrumentationRegistry.getInstrumentation();val ctx=ins.targetContext;val args=InstrumentationRegistry.getArguments()
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&args.getString("nativeEssayLayoutQa")=="true")
        val base=args.getString("base")!!;require(base=="http://127.0.0.1:51924")
        val record=args.getString("layoutRecord")!!
        val session=CloudSync.Session(base,args.getString("identifier")!!,args.getString("token")!!,Long.MAX_VALUE,args.getString("accountId")!!)
        CloudSync.save(ctx,session)
        val api=EssayLearningClient(ctx);val remote=runBlocking{api.snapshot(session,record)}
        require(remote.attempt.mode=="practice"&&!remote.attempt.submitted&&remote.drafts.isEmpty())
        val summary=remote.questions.indexOfFirst{it.kind=="summary"};val essay=remote.questions.indexOfFirst{it.kind=="essay"};val application=remote.questions.indexOfFirst{it.kind=="application"&&it.formatHint.isNotBlank()}
        require(listOf(summary,essay,application).all{it>=0})
        ActivityScenario.launch<EssayLearningActivity>(Intent(ctx,EssayLearningActivity::class.java).putExtra(EssayLearningActivity.RECORD,record)).use{scenario->
            var active=false
            UiTestSync.await("合成专用尝试可编辑"){scenario.onActivity{active=it.findViewById<View>(R.id.answer).isEnabled};active}
            fun select(index:Int){scenario.onActivity{a->assertTrue(a.findViewById<ViewGroup>(R.id.nav).getChildAt(index).performClick())};ins.waitForIdleSync()}
            fun mode(id:Int){scenario.onActivity{assertTrue(it.findViewById<View>(id).performClick())};ins.waitForIdleSync()}
            fun checkShown(material:Boolean,answer:Boolean){scenario.onActivity{assertEquals(material,it.findViewById<View>(R.id.materialScroll).visibility==View.VISIBLE);assertEquals(answer,it.findViewById<View>(R.id.answerScroll).visibility==View.VISIBLE)}}
            select(summary);checkShown(true,true)
            scenario.onActivity{a->a.findViewById<EditText>(R.id.answer).apply{setText("独立申论布局测试");setSelection(2,4)};a.findViewById<ScrollView>(R.id.materialScroll).scrollTo(0,100)}
            mode(R.id.answerOnly);checkShown(false,true)
            select(essay);scenario.onActivity{a->val width=a.findViewById<View>(R.id.layoutPanes).width/a.resources.displayMetrics.density;assertEquals(width>=600,a.findViewById<View>(R.id.materialScroll).visibility==View.VISIBLE)}
            mode(R.id.materialOnly);checkShown(true,false)
            select(summary);checkShown(false,true)
            scenario.onActivity{a->val t=a.findViewById<EditText>(R.id.answer);assertEquals("独立申论布局测试",t.text.toString());assertEquals(2,t.selectionStart);assertEquals(4,t.selectionEnd)}
            scenario.recreate();active=false
            UiTestSync.await("重建后合成答卷恢复"){scenario.onActivity{active=it.findViewById<View>(R.id.answer).isEnabled};active}
            checkShown(false,true)
            scenario.onActivity{a->val t=a.findViewById<EditText>(R.id.answer);assertEquals("独立申论布局测试",t.text.toString());assertEquals(2,t.selectionStart);assertEquals(4,t.selectionEnd)}
            mode(R.id.materialAndAnswer);checkShown(true,true);select(essay);checkShown(true,false)
            select(application);checkShown(true,true)
            scenario.onActivity{a->assertTrue(a.findViewById<TextView>(R.id.formatHint).text.toString().contains(remote.questions[application].formatHint))}
            assertTrue(runBlocking{api.snapshot(session,record)}.drafts.isEmpty()) // Layout operations never receive an answer.
        }
    }
}