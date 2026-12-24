package com.lytree.qbank

import android.app.Activity
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import androidx.core.view.descendants
import com.lytree.qbank.data.recite.ReciteOffline
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.ui.widget.FbTitleBar
import com.lytree.qbank.ui.recite.WorkspaceStudyView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.shadows.ShadowDialog

@RunWith(RobolectricTestRunner::class)
class WorkspaceStudyViewTest {
    private fun ViewGroup.texts() = descendants.filterIsInstance<TextView>()
    private fun ViewGroup.click(prefix: String) {
        texts().first { it.text.startsWith(prefix) && it.hasOnClickListeners() }.performClick()
    }

    @Test
    fun migrateOfflineCopyWithoutLeakingOtherSpaces() {
        val context = org.robolectric.RuntimeEnvironment.getApplication()
        val session = CloudSync.Session("https://example.invalid", "migration", java.util.UUID.randomUUID().toString(), 0)
        val old = ReciteOffline.file(context, "workspaces-v2", session)
        old.writeText("""{"spaces":[{"id":"a"},{"id":"b"}],"folders":[],"tags":[],"links":[],
            "items":[{"id":"1","workspaceId":"a","body":{"text":"甲"}},
                     {"id":"2","workspaceId":"b","body":{"text":"乙"}}]}""")
        val catalog = ReciteOffline.local(context, session, "")!!
        assertFalse(catalog.toString().contains("body"))
        val first = ReciteOffline.local(context, session, "a")!!.toString()
        assertTrue(first.contains("甲"))
        assertFalse(first.contains("乙"))
        assertTrue(ReciteOffline.local(context, session, "b")!!.toString().contains("乙"))
        assertTrue(ReciteOffline.local(context, session.copy(identifier = "other"), "") == null)
    }

    @Test
    fun customPracticeKeepsAnswersSeparateAndRestoresSelection() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        activity.setTheme(R.style.Theme_QBank)
        val session = CloudSync.Session("https://example.invalid", "local", java.util.UUID.randomUUID().toString(), 0)
        CloudSync.save(activity, session)
        val view = WorkspaceStudyView(activity, session, FbTitleBar(activity), CoroutineScope(Dispatchers.Unconfined), Dispatchers.Unconfined) {
            JSONObject("""{"spaces":[{"id":"w","name":"知识卡","kind":"cards"}],
                "tags":[{"id":"t","name":"标签甲"}],"links":[],"folders":[{"id":"f","name":"分类甲"}],"items":[
                {"id":"a","title":"甲","directoryId":"f","workspaceId":"w","tags":["t"],"body":{"text":"说明","customQuestions":[
                {"id":"one","type":"single","stem":"题一","options":["甲","乙"],"answer":"B","explanation":"解析一"},
                {"id":"two","type":"multiple","stem":"题二","options":["甲","乙"],"answer":"AB","explanation":"解析二"}]}}]}""")
        }
        activity.setContentView(view)
        view.load("")
        view.click("知识卡")
        view.click("甲")
        assertTrue(view.texts().any { it.text == "分类：分类甲 · 标签：标签甲" })
        fun dialog() = ShadowDialog.getLatestDialog().window!!.decorView as ViewGroup
        view.click("1　题一")
        assertFalse(dialog().texts().any { it.text.contains("解析一") })
        dialog().click("B　乙")
        dialog().click("核对答案")
        assertTrue(dialog().texts().any { it.text.contains("解析一") && it.text.contains("答对了") })
        dialog().click("下一题")
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
        assertTrue(dialog().texts().any { it.text == "题二" })
        assertFalse(dialog().descendants.filterIsInstance<android.widget.CheckBox>().any { it.isChecked })
        dialog().click("返回正文")
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
        view.click("1　题一")
        assertTrue(dialog().descendants.filterIsInstance<android.widget.CheckBox>().last().isChecked)
        CloudSync.clear(activity)
    }

    @Test
    fun wordListShowsMeaningAndUpdatesReadStatus() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        activity.setTheme(R.style.Theme_QBank)
        val session = CloudSync.Session("https://example.invalid", "local", java.util.UUID.randomUUID().toString(), 0)
        CloudSync.save(activity, session)
        val view = WorkspaceStudyView(activity, session, FbTitleBar(activity), CoroutineScope(Dispatchers.Unconfined), Dispatchers.Unconfined) {
            JSONObject("""{"spaces":[{"id":"w","name":"词汇","kind":"words"}],
                "tags":[],"links":[],"folders":[],"items":[
                {"id":"a","title":"温故","workspaceId":"w","tags":[],"body":{"meaning":"复习旧知"}}]}""").apply {
                val items = getJSONArray("items")
                for (i in 2..31) items.put(JSONObject(items.getString(0)).put("id", "w$i").put("title", "词条$i"))
            }
        }
        activity.setContentView(view)
        val refresh = view.descendants.filterIsInstance<androidx.swiperefreshlayout.widget.SwipeRefreshLayout>().single()
        view.load("")
        view.click("词汇")
        assertFalse(view.texts().first { it.text.contains("上一页") }.isEnabled)
        view.click("下一页")
        assertTrue(view.texts().any { it.text.startsWith("2 / 2") })
        assertFalse(view.texts().first { it.text.contains("下一页") }.isEnabled)
        view.click("‹ 上一页")
        assertTrue(view.texts().any { it.text == "温故\n复习旧知" })
        assertTrue(view.texts().any { it.text == "未读" })
        view.click("温故")
        assertTrue(view.texts().any { it.text == "目录  1/31" })
        assertFalse(refresh.isEnabled)
        view.back()
        assertTrue(refresh.isEnabled)
        assertFalse(refresh.isRefreshing)
        assertTrue(view.texts().any { it.text == "已读" })
        CloudSync.clear(activity)
    }

    @Test
    fun wordSharesReadStatusAcrossTwoCategories() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        activity.setTheme(R.style.Theme_QBank)
        val session = CloudSync.Session("https://example.invalid", "local", java.util.UUID.randomUUID().toString(), 0)
        CloudSync.save(activity, session)
        val bar = FbTitleBar(activity)
        val view = WorkspaceStudyView(activity, session, bar, CoroutineScope(Dispatchers.Unconfined), Dispatchers.Unconfined) {
            JSONObject("""{"spaces":[{"id":"w","name":"词汇","kind":"words"}],"tags":[],"links":[],
                "folders":[{"id":"f","name":"主要分类"},{"id":"g","name":"另一个分类"}],
                "items":[{"id":"word","title":"温故","workspaceId":"w","directoryId":"f","tags":[],
                "body":{"meaning":"复习旧知","additionalDirectoryIds":["g"]}}]}""")
        }
        activity.setContentView(view)
        view.load("")
        view.click("词汇")
        fun choose(name: String) {
            bar.click("•••")
            val dialog = ShadowDialog.getLatestDialog().window!!.decorView as ViewGroup
            dialog.click("全部分类".takeIf { dialog.texts().any { t->t.text.startsWith(it) } } ?: "主要分类")
            val picker = ShadowDialog.getLatestDialog() as android.app.AlertDialog
            val pickerRoot = picker.window!!.decorView as ViewGroup
            pickerRoot.descendants.filterIsInstance<EditText>().first().setText(name)
            val results=pickerRoot.descendants.filterIsInstance<android.widget.ListView>().first()
            assertTrue(results.adapter.count==1)
            results.performItemClick(null,0,results.adapter.getItemId(0))
            picker.getButton(android.content.DialogInterface.BUTTON_POSITIVE).performClick()
            dialog.click("完成")
        }
        choose("主要分类")
        view.click("温故")
        view.back()
        choose("另一个分类")
        assertTrue(view.texts().any { it.text == "温故\n分类：主要分类、另一个分类\n复习旧知" })
        assertTrue(view.texts().any { it.text == "已读" })
        CloudSync.clear(activity)
    }

    @Test
    fun filterAndResumeBlanksWithoutChangingMastery() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        activity.setTheme(R.style.Theme_QBank)
        val session = CloudSync.Session("https://example.invalid", "local", java.util.UUID.randomUUID().toString(), 0)
        CloudSync.save(activity, session)
        val bar = FbTitleBar(activity)
        val view = WorkspaceStudyView(activity, session, bar, CoroutineScope(Dispatchers.Unconfined), Dispatchers.Unconfined) {
            JSONObject("""{"spaces":[{"id":"w","name":"知识卡","kind":"cards"}],
                "tags":[],"links":[],"folders":[],"items":[
                {"id":"a","title":"甲","workspaceId":"w","tags":[],"body":{"text":"计算____","answers":["结果"]}},
                {"id":"b","title":"乙","workspaceId":"w","tags":[],"body":{"text":"定义"}}]}""")
        }
        activity.setContentView(view)
        view.load("")
        view.click("知识卡")
        view.click("甲")
        view.click("揭示第")
        assertTrue(view.texts().any { it.text.contains("【结果】") })
        view.click("下一条")
        view.click("‹ 上一条")
        assertTrue(view.texts().any { it.text.contains("【结果】") })
        view.back()
        bar.click("•••")
        val dialog = ShadowDialog.getLatestDialog().window!!.decorView as ViewGroup
        dialog.descendants.filterIsInstance<EditText>().first().setText("计算")
        dialog.click("完成")
        assertFalse(view.texts().any { it.text.startsWith("乙") || it.text.contains("已掌握") })
        view.click("甲")
        assertFalse(view.texts().any { it.text.startsWith("下一条") })
        CloudSync.clear(activity)
        assertFalse(view.checkAccount())
        assertTrue(view.texts().none())
    }
}
