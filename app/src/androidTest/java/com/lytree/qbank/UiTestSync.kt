package com.lytree.qbank

import android.app.Activity
import android.os.SystemClock
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject
import androidx.test.uiautomator.UiObjectNotFoundException
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.db.DbWrites

/** Deterministic foreground/visible-widget waits, without dismissing or suppressing application ANRs. */
internal object UiTestSync {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    val targetPackage get() = instrumentation.targetContext.packageName
    private val device get() = UiDevice.getInstance(instrumentation)
    const val READY_TIMEOUT = 20_000L

    fun <T> main(block: () -> T): T {
        var value: T? = null
        instrumentation.runOnMainSync { value = block() }
        @Suppress("UNCHECKED_CAST")
        return value as T
    }

    fun await(label: String, timeout: Long = READY_TIMEOUT, condition: () -> Boolean) {
        val until = SystemClock.uptimeMillis() + timeout
        do {
            if (condition()) return
            SystemClock.sleep(100)
        } while (SystemClock.uptimeMillis() < until)
        throw AssertionError("$label（等待 ${timeout}ms）；${diagnostics()}")
    }

    /** The newly displayed window must be RESUMED, visible and actually have window focus. */
    fun <T : Activity> awaitActivity(type: Class<T>, label: String, match: (T) -> Boolean = { true }): T {
        var result: T? = null
        await(label) {
            result = main {
                ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED)
                    .filter { type.isInstance(it) }
                    .map { type.cast(it)!! }
                    .firstOrNull { !it.isFinishing && !it.isDestroyed && it.window.decorView.isShown && it.hasWindowFocus() && match(it) }
            }
            result != null
        }
        return result!!
    }

    fun visible(selector: UiSelector, label: String, timeout: Long = READY_TIMEOUT): UiObject {
        val node = device.findObject(selector)
        await(label, timeout) { node.exists() }
        return node
    }

    fun text(selector: UiSelector, expected: String, timeout: Long = READY_TIMEOUT) {
        val node = device.findObject(selector)
        await("应显示 $expected", timeout) {
            try { node.exists() && node.text?.contains(expected) == true }
            catch (_: UiObjectNotFoundException) { false } // window/layout can change between exists and text
        }
    }

    /** Finish only activities owned by the current synthetic fixture, including recreated instances. */
    fun finishMatching(match: (Activity) -> Boolean) {
        val stages = listOf(Stage.CREATED, Stage.STARTED, Stage.RESUMED, Stage.PAUSED, Stage.STOPPED, Stage.RESTARTED)
        main {
            val lifecycle = ActivityLifecycleMonitorRegistry.getInstance()
            stages.flatMap { lifecycle.getActivitiesInStage(it) }.distinct()
                .filter { !it.isDestroyed && !it.isFinishing && match(it) }
                .forEach { it.finish() }
        }
        instrumentation.waitForIdleSync()
        DbWrites.flush()
    }

    fun diagnostics(): String {
        val activities = main {
            ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED)
                .joinToString { "${it.javaClass.simpleName}:focus=${it.hasWindowFocus()},shown=${it.window.decorView.isShown}" }
        }
        val texts = ArrayList<String>()
        val root = instrumentation.uiAutomation.rootInActiveWindow
        fun collect(node: android.view.accessibility.AccessibilityNodeInfo) {
            if (texts.size >= 20) return
            node.text?.toString()?.take(100)?.takeIf { it.isNotBlank() }?.let(texts::add)
            for (i in 0 until node.childCount) node.getChild(i)?.let(::collect)
        }
        root?.let(::collect)
        return "前台=${root?.packageName ?: "未知"}；RESUMED [$activities]；可见文本=$texts"
    }
}
