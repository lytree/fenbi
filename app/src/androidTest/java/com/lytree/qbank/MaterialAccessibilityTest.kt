package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.ui.MaterialPopupActivity
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class MaterialAccessibilityTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(instrumentation)

    @After
    fun tearDown() {
        UiTestSync.finishMatching { it is MaterialPopupActivity && it.intent.getStringExtra(MaterialPopupActivity.EXTRA_MATERIAL)?.startsWith("资料分析材料") == true }
        device.setOrientationNatural(); device.unfreezeRotation()
    }

    @Test
    fun material_text_zoom_night_and_rotation_are_touch_accessible() {
        val material = "资料分析材料\n\n| 指标 | 2024 | 2025 |\n| --- | --- | --- |\n| 收入 | 5280 | 6120 |\n\n" +
            "这是一段用于检查长材料换行、表格和字号缩放的正文。".repeat(8)
        val activity = instrumentation.startActivitySync(
            Intent(ctx, MaterialPopupActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(MaterialPopupActivity.EXTRA_MATERIAL, material)
                .putExtra(MaterialPopupActivity.EXTRA_NIGHT, true)
                .putExtra(MaterialPopupActivity.EXTRA_FONT_SCALE, 1f)
        ) as MaterialPopupActivity
        currentMaterialActivity()
        UiTestSync.visible(UiSelector().textContains("资料分析材料"), "材料正文可见")
        val before = largestMaterialTextSize(activity)
        clickText("A+")
        val enlarged = largestMaterialTextSize(activity)
        assertTrue("A+ 应放大材料文字：$before -> $enlarged", enlarged > before)

        device.setOrientationLeft(); device.waitForIdle(); Thread.sleep(700)
        val rotated = currentMaterialActivity()
        UiTestSync.visible(UiSelector().textContains("资料分析材料"), "旋转后材料与缩放控件应保留")
        assertEquals("旋转后字号应保留", enlarged, largestMaterialTextSize(rotated), 0.5f)
        clickText("A-")
        assertEquals(before, largestMaterialTextSize(currentMaterialActivity()), 0.5f)
    }

    private fun currentMaterialActivity(): MaterialPopupActivity =
        UiTestSync.awaitActivity(MaterialPopupActivity::class.java, "材料阅读窗口已获得焦点") {
            it.intent.getStringExtra(MaterialPopupActivity.EXTRA_MATERIAL)?.startsWith("资料分析材料") == true
        }

    private fun clickText(text: String) {
        val node = UiTestSync.visible(UiSelector().text(text), "找不到 $text")
        assertTrue("实际点击 $text", node.click())
        instrumentation.waitForIdleSync()
        Thread.sleep(350)
    }

    private fun largestMaterialTextSize(activity: MaterialPopupActivity): Float {
        var max = 0f
        instrumentation.runOnMainSync {
            val root = activity.findViewById<android.view.ViewGroup>(R.id.materialContent)
            fun visit(view: android.view.View) {
                if (view is TextView) max = maxOf(max, view.textSize)
                if (view is android.view.ViewGroup) {
                    for (i in 0 until view.childCount) visit(view.getChildAt(i))
                }
            }
            visit(root)
        }
        return max
    }
}
