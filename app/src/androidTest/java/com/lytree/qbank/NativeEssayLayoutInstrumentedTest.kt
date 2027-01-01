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
            fun ready(index:Int?=null):Boolean {
                var valid=false
                scenario.onActivity{a->
                    val nav=a.findViewById<ViewGroup>(R.id.nav)
                    val label=a.findViewById<TextView>(R.id.questionLabel).text.toString()
                    valid=a.findViewById<View>(R.id.attempt).isShown&&nav.childCount==remote.questions.size&&
                        (0 until nav.childCount).all{i->nav.getChildAt(i)?.contentDescription=="第 ${remote.questions[i].position+1} 题"}&&
                        a.findViewById<View>(R.id.answer).isEnabled&&a.findViewById<View>(R.id.materialAndAnswer).isEnabled&&
                        label.isNotBlank()&&(index==null||label.startsWith("第 ${remote.questions[index].position+1} 题 ·")&&nav.getChildAt(index).isSelected)
                }
                return valid
            }
            UiTestSync.await("合成专用尝试已渲染 ${remote.questions.size} 个题号且可作答"){ready()}
            fun select(index:Int){
                UiTestSync.await("题号导航与冻结题序一致：${remote.questions[index].position+1}"){ready()}
                scenario.onActivity{a->val nav=a.findViewById<ViewGroup>(R.id.nav);val button=nav.getChildAt(index);assertNotNull("真实题号按钮缺失",button);assertEquals("第 ${remote.questions[index].position+1} 题",button.contentDescription);assertTrue(button.performClick())}
                UiTestSync.await("目标题已选中且渲染：${remote.questions[index].position+1}"){ready(index)};ins.waitForIdleSync()
            }
            fun mode(id:Int){scenario.onActivity{assertTrue(it.findViewById<View>(id).performClick())};ins.waitForIdleSync()}
            fun checkShown(material:Boolean,answer:Boolean){scenario.onActivity{assertEquals(material,it.findViewById<View>(R.id.materialScroll).visibility==View.VISIBLE);assertEquals(answer,it.findViewById<View>(R.id.answerScroll).visibility==View.VISIBLE)}}
            select(summary);checkShown(true,true)
            scenario.onActivity{a->a.findViewById<EditText>(R.id.answer).apply{setText("独立申论布局测试");setSelection(2,4)};a.findViewById<ScrollView>(R.id.materialScroll).scrollTo(0,100)}
            mode(R.id.answerOnly);checkShown(false,true)
            select(essay);scenario.onActivity{a->val width=a.findViewById<View>(R.id.layoutPanes).width/a.resources.displayMetrics.density;assertEquals(width>=600,a.findViewById<View>(R.id.materialScroll).visibility==View.VISIBLE)}
            mode(R.id.materialOnly);checkShown(true,false)
            select(summary);checkShown(false,true)
            UiTestSync.await("原草稿与选区恢复至 2–4"){var matches=false;scenario.onActivity{a->val t=a.findViewById<EditText>(R.id.answer);matches=t.text.toString()=="独立申论布局测试"&&t.selectionStart==2&&t.selectionEnd==4};matches}
            scenario.onActivity{a->val t=a.findViewById<EditText>(R.id.answer);assertEquals("独立申论布局测试",t.text.toString());assertEquals(2,t.selectionStart);assertEquals(4,t.selectionEnd)}
            scenario.recreate()
            UiTestSync.await("重建后合成答卷题号、内容与选中态恢复"){ready(summary)}
            checkShown(false,true)
            UiTestSync.await("原草稿与选区恢复至 2–4"){var matches=false;scenario.onActivity{a->val t=a.findViewById<EditText>(R.id.answer);matches=t.text.toString()=="独立申论布局测试"&&t.selectionStart==2&&t.selectionEnd==4};matches}
            scenario.onActivity{a->val t=a.findViewById<EditText>(R.id.answer);assertEquals("独立申论布局测试",t.text.toString());assertEquals(2,t.selectionStart);assertEquals(4,t.selectionEnd)}
            mode(R.id.materialAndAnswer);checkShown(true,true);select(essay);checkShown(true,false)
            select(application);checkShown(true,true)
            scenario.onActivity{a->assertTrue(a.findViewById<TextView>(R.id.formatHint).text.toString().contains(remote.questions[application].formatHint))}
            assertTrue(runBlocking{api.snapshot(session,record)}.drafts.isEmpty()) // Layout operations never receive an answer.
        }
    }
}