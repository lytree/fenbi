package com.lytree.qbank

import android.content.Intent
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.ScrollView
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Until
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

/** Only dedicated bankqa + whitelisted isolated reverse port; fixture must have multiple long frozen materials. */
@RunWith(AndroidJUnit4::class)
class NativeEssayMaterialsInstrumentedTest {
    @Test fun materialIdentityAndPerMaterialScrollRemainWhenReturningAndRecreated(){
        val ins=InstrumentationRegistry.getInstrumentation();val ctx=ins.targetContext;val args=InstrumentationRegistry.getArguments();val device=UiDevice.getInstance(ins)
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&args.getString("nativeEssayMaterialsQa")=="true")
        val base=args.getString("base")!!;require(base=="http://127.0.0.1:51924")
        val record=args.getString("materialRecord")!!
        val session=CloudSync.Session(base,args.getString("identifier")!!,args.getString("token")!!,Long.MAX_VALUE,args.getString("accountId")!!)
        CloudSync.save(ctx,session);val api=EssayLearningClient(ctx);val initial=runBlocking{api.snapshot(session,record)}
        require(initial.attempt.mode=="practice"&&!initial.attempt.submitted&&initial.drafts.isEmpty())
        val q1=initial.questions.indexOfFirst{it.materials.size>=2};val q2=initial.questions.indexOfFirst{it.materials.size==1};require(q1>=0&&q2>=0)
        ActivityScenario.launch<EssayLearningActivity>(Intent(ctx,EssayLearningActivity::class.java).putExtra(EssayLearningActivity.RECORD,record)).use{scenario->
            fun ready(index:Int?=null):Boolean{var yes=false;scenario.onActivity{a->val nav=a.findViewById<ViewGroup>(R.id.nav);yes=nav.childCount==initial.questions.size&&a.findViewById<View>(R.id.answer).isEnabled&&(index==null||nav.getChildAt(index).isSelected)};return yes}
            fun select(index:Int){UiTestSync.await("冻结题号可用"){ready()};scenario.onActivity{a->assertTrue(a.findViewById<ViewGroup>(R.id.nav).getChildAt(index).performClick())};UiTestSync.await("指定冻结题号选中"){ready(index)}}
            fun materialSelected(n:Int):Boolean{var yes=false;scenario.onActivity{a->yes=a.findViewById<TextView>(R.id.materialChoice).text.toString().startsWith("材料 $n/")};return yes}
            fun choose(n:Int){scenario.onActivity{a->assertTrue(a.findViewById<View>(R.id.materialChoice).performClick())};val option=device.wait(Until.findObject(By.text("$n. ${initial.questions[q1].materials[n-1].title}")),5000);assertNotNull(option);option.click();UiTestSync.await("材料稳定标识被选中"){materialSelected(n)}}
            fun scroll(y:Int){scenario.onActivity{a->a.findViewById<ScrollView>(R.id.materialScroll).scrollTo(0,y)};UiTestSync.await("独立材料真实滚动到 $y"){var yes=false;scenario.onActivity{yes=it.findViewById<ScrollView>(R.id.materialScroll).scrollY==y};yes}}
            fun restored(y:Int){UiTestSync.await("恢复独立材料位置 $y"){var yes=false;scenario.onActivity{yes=it.findViewById<ScrollView>(R.id.materialScroll).scrollY==y};yes}}
            select(q1);UiTestSync.await("第一材料选中"){materialSelected(1)}
            scenario.onActivity{a->a.findViewById<EditText>(R.id.answer).apply{setText("合成多材料作答");setSelection(2,4)}};scroll(80)
            choose(2);restored(0);scroll(140);choose(1);restored(80);choose(2);restored(140)
            select(q2);scenario.onActivity{a->assertEquals(View.GONE,a.findViewById<View>(R.id.materialChoice).visibility)};select(q1);UiTestSync.await("返回原材料"){materialSelected(2)};restored(140)
            scenario.onActivity{a->val t=a.findViewById<EditText>(R.id.answer);assertEquals("合成多材料作答",t.text.toString());assertEquals(2,t.selectionStart);assertEquals(4,t.selectionEnd)}
            scenario.recreate();UiTestSync.await("Activity重建恢复原题和材料"){ready(q1)&&materialSelected(2)};restored(140)
            scenario.onActivity{a->val t=a.findViewById<EditText>(R.id.answer);assertEquals("合成多材料作答",t.text.toString());assertEquals(2,t.selectionStart);assertEquals(4,t.selectionEnd)}
            assertTrue(runBlocking{api.snapshot(session,record)}.drafts.isEmpty())
        }
    }
}
