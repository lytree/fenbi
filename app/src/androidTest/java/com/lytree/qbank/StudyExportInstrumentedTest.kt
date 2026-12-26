package com.lytree.qbank

import android.content.Intent
import android.view.View
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.*
import com.lytree.qbank.ui.ReportActivity
import com.lytree.qbank.ui.MainActivity
import com.google.android.material.bottomnavigation.BottomNavigationView
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class StudyExportInstrumentedTest {
    private val ins=InstrumentationRegistry.getInstrumentation()
    private val ctx=ins.targetContext
    private fun session():CloudSync.Session {
        val a=InstrumentationRegistry.getArguments()
        assumeTrue(ctx.packageName.endsWith(".m2stage")&&a.getString("studyExportQa")=="true")
        assertNull(CloudSync.savedIdentity(ctx))
        val base=a.getString("studyBaseUrl")!!;require(base=="http://127.0.0.1:18873")
        return CloudSync.Session(base,a.getString("studyIdentifier")!!,a.getString("studyAccessToken")!!,Long.MAX_VALUE,a.getString("studyAccountId"))
    }
    private fun click(text:String){
        val selector=UiSelector().text(text)
        fun find(v:View):android.widget.TextView? {
            if(v is android.widget.TextView&&v.text.toString()==text&&v.isClickable&&v.isEnabled&&v.isShown)return v
            if(v is android.view.ViewGroup)for(i in 0 until v.childCount)find(v.getChildAt(i))?.let{return it}
            return null
        }
        if(text in setOf("预检选材","生成 PDF","返回作业","预览 PDF","重新选材")){
            UiTestSync.await(text){UiTestSync.main{
                android.view.inspector.WindowInspector.getGlobalWindowViews().any{find(it)!=null}
            }}
            UiTestSync.main{
                val v=android.view.inspector.WindowInspector.getGlobalWindowViews().firstNotNullOf{find(it)}
                v.requestRectangleOnScreen(android.graphics.Rect(0,0,v.width,v.height),true)
                assertTrue(v.performClick())
            }
        }else assertTrue(UiTestSync.visible(selector,text).click())
    }
    private fun selectFirst(){assertTrue(UiTestSync.visible(UiSelector().className("android.widget.CheckBox").instance(0),"实际选择第1项").click())}
    private fun generatePreview(){
        click("预检选材")
        UiTestSync.visible(UiSelector().textContains("预检通过"),"真实预检通过")
        click("生成 PDF")
        UiTestSync.visible(UiSelector().textContains("已生成，共"),"中心生成PDF",timeout=60000)
        click("预览 PDF")
        UiTestSync.visible(UiSelector().descriptionContains("第 1 页 PDF 预览"),"Android PdfRenderer真实页图")
    }
    @Test fun reportRedoAndReviewRenderNativePdf(){
        val session=session();CloudSync.save(ctx,session)
        try{
            runBlocking{RecordSyncCoordinator.sync(ctx,session)}
            val id=QBankDb.get(ctx).localIdOf("record","af72eaef-fca3-4ec7-b4c2-5e9f641c5acc")!!
            val intent=Intent(ctx,ReportActivity::class.java).putExtra(ReportActivity.EXTRA_RECORD_ID,id)
            ActivityScenario.launch<ReportActivity>(intent).use{
                click("学习导出")
                UiTestSync.visible(UiSelector().text("学习导出"),"真实学习导出选择")
                selectFirst();generatePreview()
                click("返回作业");click("重新选材")
                click("错题复盘册")
                val cb=UiTestSync.visible(UiSelector().className("android.widget.CheckBox").instance(0),"保留原选题")
                if(!cb.isChecked)assertTrue(cb.click())
                generatePreview()
            }
            android.util.Log.i("StudyM6","Android real report redo + review PdfRenderer previews complete")
        }finally{CloudSync.clear(ctx)}
    }
    @Test fun groupFoldRendersNativePdf(){
        val session=session();CloudSync.save(ctx,session)
        try{
            runBlocking{ContrastSyncCoordinator.sync(ctx,session)}
            val owner=StudyStore.cloudOwner(session)
            val group=ContrastStore(QBankDb.get(ctx).writableDatabase).catalog(owner)!!.groups.first{it.memberProofs.isNotEmpty()}
            ActivityScenario.launch(MainActivity::class.java).use{scenario->
                scenario.onActivity { a->
                    a.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_recite
                    a.supportFragmentManager.executePendingTransactions()

                }
                click("实词对比辨析")
                val label=group.path.joinToString(" / ").ifBlank{group.library}
                val selector=UiSelector().textContains(label)
                assertTrue(UiTestSync.visible(selector,"进入签名词组").click())
                click("对折默写纸")
                click("A4 对折默写纸")
                selectFirst();generatePreview()
            }
            android.util.Log.i("StudyM6","Android actual signed contrast group fold PdfRenderer preview complete")
        }finally{CloudSync.clear(ctx)}
    }
}