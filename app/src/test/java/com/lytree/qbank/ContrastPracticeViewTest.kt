package com.lytree.qbank

import android.app.Activity
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.TextView
import com.lytree.qbank.engine.*
import com.lytree.qbank.ui.recite.ContrastPracticeView
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows

/** Exercise the independent view with synthetic data. No MuMu, DB, network, marks or real account. */
@RunWith(RobolectricTestRunner::class)
class ContrastPracticeViewTest {
    private fun View.textViews():List<TextView> =
        (if(this is TextView)listOf(this) else emptyList())+
            (if(this is ViewGroup)(0 until childCount).flatMap { getChildAt(it).textViews() } else emptyList())
    private fun View.click(prefix:String) = textViews().first {
        it is Button && it.text.startsWith(prefix) && it.isEnabled
    }.performClick()
    private fun View.has(prefix:String) = textViews().any { it.text.startsWith(prefix) }

    @Test fun readingAndRevealingDoNotCountAndCommitRunsOnlyOnce() {
        val host = Robolectric.buildActivity(Activity::class.java).setup().get()
        val controller=ContrastPracticeControllerTest.controller()
        var owner:String?=ContrastPracticeControllerTest.OWNER
        val writes=ArrayList<ContrastCompletion>()
        val view=ContrastPracticeView(host,controller,{owner},{frozen,done->
            writes.add(frozen);done(ContrastSaveResult.SAVED)
        })
        host.setContentView(view)
        view.click("遮挡自评")
        assertFalse(view.has("已掌握"))
        view.click("揭示释义")
        assertTrue(view.has("已掌握"))
        assertEquals(0,controller.summary().planCount)
        view.click("不确定")
        assertEquals(1,controller.summary().planCount)
        view.click("返回对照")
        view.click("确认选词")
        view.click("乙词")
        assertTrue(view.has("回答错误"))
        assertEquals(2,controller.summary().planCount)
        assertEquals(0,writes.size)
        view.click("完成练习")
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertEquals(1,writes.size)
        assertTrue(view.has("练习已保存"))
        assertTrue(controller.isCompleted())
        owner="other"
        view.click("返回")
        assertTrue(view.has("学习空间已改变"))
        assertFalse(view.has("甲词"))
        assertEquals(1,writes.size)
    }

    @Test fun unavailableProofOnlyAllowsReadingAndNoSave() {
        val host=Robolectric.buildActivity(Activity::class.java).setup().get()
        val group=ContrastCatalogCodec.decode(ContrastPracticeControllerTest.catalog(proof=false)).groups.single()
        val controller=ContrastPracticeControllerTest.controller(group)
        val view=ContrastPracticeView(host,controller,{ContrastPracticeControllerTest.OWNER},{_,_->fail("Should not save read-only history")})
        host.setContentView(view)
        assertFalse(view.has("确认选词"))
        view.click("遮挡阅读")
        view.click("揭示释义")
        assertFalse(view.has("已掌握"))
        assertTrue(view.has("当前词仅可回看"))
        assertEquals(0,controller.summary().planCount)
        assertFalse(view.textViews().first { it is Button && it.text=="完成练习" }.isEnabled)
    }
}
