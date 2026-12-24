package com.lytree.qbank

import android.os.SystemClock
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.ui.MainActivity
import org.json.JSONObject
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.URL

/** Requires the disposable UI-QA fixture and an adb reverse to localhost:18792. Never run against production. */
@RunWith(AndroidJUnit4::class)
class UiOptimizationAcceptanceTest {
    @Test fun workspaceSearchAndNavigationRestore() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("uiqa") == "1")
        val inst=InstrumentationRegistry.getInstrumentation()
        val ctx=inst.targetContext
        val device=UiDevice.getInstance(inst)
        val base="http://127.0.0.1:18792"
        val previous=CloudSync.load(ctx)
        val obj=JSONObject(URL("$base/v1/client/local-session").readText())
        CloudSync.save(ctx,CloudSync.Session(base,"admin",obj.getString("accessToken"),0))
        fun click(sel:BySelector) {
            assertTrue("Missing selector: $sel",device.wait(Until.hasObject(sel),15000))
            device.findObject(sel).click()
            device.waitForIdle()
        }
        fun has(sel:BySelector)=device.wait(Until.hasObject(sel),15000)
        try {
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                scenario.onActivity { a->a.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_recite }
                click(By.text("背诵学习"))
                click(By.textStartsWith("QA合成词库"))
                assertTrue(has(By.textContains("2445 / 2445")))
                click(By.desc("筛选条目"))
                click(By.descStartsWith("分类："))
                assertTrue(has(By.text("选择分类")))
                device.findObject(By.clazz("android.widget.EditText")).text="108"
                assertTrue(has(By.text("第108组 QA分类")))
                click(By.text("第108组 QA分类"))
                click(By.text("确定"))
                click(By.text("完成"))
                assertTrue("late category is searchable",has(By.textContains("22 / 2445")))
                device.takeScreenshot(File(ctx.getExternalFilesDir(null),"ui-v4-recitation-filtered.png"))
                scenario.onActivity { a->a.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_papers }
                device.waitForIdle()
                scenario.onActivity { a->a.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_recite }
                assertTrue("same workspace/filter restored",has(By.textContains("22 / 2445")))
                click(By.desc("筛选条目"))
                device.takeScreenshot(File(ctx.getExternalFilesDir(null),"ui-v4-recitation-filter.png"))
                device.pressBack()
                assertTrue("cancel leaves applied category",has(By.textContains("22 / 2445")))
            }
        } finally {
            if(previous==null)CloudSync.clear(ctx) else CloudSync.save(ctx,previous)
        }
    }
}
