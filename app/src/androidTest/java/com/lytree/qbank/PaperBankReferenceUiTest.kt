package com.lytree.qbank

import android.view.View
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.db.PaperImport
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.db.SetImport
import com.lytree.qbank.data.model.Option
import com.lytree.qbank.data.model.PaperKind
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.ui.MainActivity
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Only the disposable bankqa app: no personal or server data. */
@RunWith(AndroidJUnit4::class)
class PaperBankReferenceUiTest {
    @Test fun flatBankAndQuickToolsPreserveExistingNavigation() {
        val ins=InstrumentationRegistry.getInstrumentation()
        val ctx=ins.targetContext
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&InstrumentationRegistry.getArguments().getString("bankQa")=="true")
        assertNull(CloudSync.savedIdentity(ctx))
        val db=QBankDb.get(ctx)
        if(db.listPapers().none { it.name=="资料分析专项 · QA合成" }) {
            val options=listOf(Option("A","甲"),Option("B","乙"))
            fun q(i:Int,subject:String,material:String="")=Question(stem="合成题目 $i",subject=subject,
                material=material,options=options,answer="A")
            val paper=PaperImport("资料分析专项 · QA合成","",20,
                listOf(q(1,"资料分析","合成共享材料"),q(2,"资料分析","合成共享材料"),q(3,"数量关系")),
                sourceKind=PaperKind.OTHER)
            val second=PaperImport("常识判断专项 · QA合成","",10,listOf(q(4,"常识判断")),sourceKind=PaperKind.OTHER)
            db.importSets(listOf(SetImport("QA 合成行测题库","local",listOf(paper,second))),replace=false,logChanges=false)
        }
        val before=db.countRecords()
        val device=UiDevice.getInstance(ins)
        fun shot(name:String)=assertTrue(device.takeScreenshot(File(ctx.getExternalFilesDir(null),name)))
        fun click(selector:UiSelector,label:String)=assertTrue(UiTestSync.visible(selector,label).click())
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { a->
                a.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_papers
                a.supportFragmentManager.executePendingTransactions()
            }
            UiTestSync.visible(UiSelector().text("QA 合成行测题库"),"套卷标题")
            if(!device.findObject(UiSelector().text("资料分析专项 · QA合成")).exists())
                click(UiSelector().description("展开套卷"),"展开套卷")
            UiTestSync.visible(UiSelector().text("资料分析专项 · QA合成"),"试卷标题")
            shot("bank-catalog.png")
            click(UiSelector().description("展开试卷层级"),"独立展开试卷")
            UiTestSync.visible(UiSelector().text("资料分析"),"展开的大类")
            click(UiSelector().description("展开材料"),"独立展开材料")
            UiTestSync.visible(UiSelector().text("材料1"),"材料子层级")
            assertEquals(before,db.countRecords())
            shot("bank-expanded.png")
            click(UiSelector().description("练习工具"),"快捷工具")
            UiTestSync.visible(UiSelector().text("练习工具"),"面板标题")
            UiTestSync.visible(UiSelector().description("自选刷题"),"自选刷题入口")
            UiTestSync.visible(UiSelector().descriptionStartsWith("归档"),"试卷归档入口")
            for (label in listOf("练习记录", "历史汇总", "我的错题", "我的收藏", "服务端题库", "批量下载")) {
                assertFalse(device.findObject(UiSelector().description(label)).exists())
            }
            assertFalse(device.findObject(UiSelector().text("会员周报")).exists())
            shot("bank-tools.png")
            click(UiSelector().description("服务端试卷"),"进入服务端")
            UiTestSync.visible(UiSelector().text("服务端试卷"),"服务端标题")
            device.pressBack()
            UiTestSync.visible(UiSelector().text("本地试卷"),"返回本地")
            scenario.onActivity { a ->
                a.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId = R.id.nav_records
                a.supportFragmentManager.executePendingTransactions()
            }
            click(UiSelector().description("学习工具"),"学习菜单")
            UiTestSync.visible(UiSelector().text("复习"),"复习分组")
            UiTestSync.visible(UiSelector().description("我的错题"),"错题入口")
            UiTestSync.visible(UiSelector().description("我的收藏"),"收藏入口")
            shot("study-tools.png")
            click(UiSelector().description("我的错题"),"错题重练")
            UiTestSync.visible(UiSelector().text("我的错题"),"错题列表")
            assertEquals(before,db.countRecords())
        }
    }
}
