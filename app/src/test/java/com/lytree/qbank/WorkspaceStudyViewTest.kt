package com.lytree.qbank

import android.app.Activity
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import androidx.core.view.descendants
import com.lytree.qbank.data.ReciteOffline
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.ui.FbTitleBar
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
