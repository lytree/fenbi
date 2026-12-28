package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.ai.AiSuggestion
import com.lytree.qbank.data.ai.PrivateAnswerPagesClient
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.RecordSyncCoordinator
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.GradingActivity
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class SharedPrivateGradingUiTest {
    @Test fun receivedSameFrozenPhotoAndConfirmedGradeFromWeb() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val inst = InstrumentationRegistry.getInstrumentation()
        val args = InstrumentationRegistry.getArguments()
        assumeTrue(context.packageName.endsWith(".bankqa") && args.getString("privateCenterQa") == "true")
        val base = args.getString("base")!!
        val gid = args.getString("record")!!
        require(base == "http://127.0.0.1:38620" && gid.startsWith("web-web-"))
        assertNull(CloudSync.savedIdentity(context))
        val db = QBankDb.get(context)
        var rid = 0L
        try {
            val session = runBlocking { CloudSync.login(context,base,args.getString("identifier")!!,args.getString("password")!!) }
            val report = runBlocking { RecordSyncCoordinator.sync(context,session) }
            assertTrue(report.errors.toString(),report.errors.isEmpty())
            rid = db.localIdOf("record",gid) ?: error("答卷未同步至 Android")
            val result = db.getRecord(rid) ?: error("记录不存在")
            assertEquals(18.0,result.score,0.0)
            val answer = result.results.single()
            assertEquals("",answer.userAnswer)
            assertEquals(18.0,answer.selfEarned!!,0.0)
            assertFalse(answer.pendingReview)
            assertEquals("confirmed",answer.reviewStatus)
            val ai = AiSuggestion.fromStoredJson(answer.aiSuggestionJson!!)
            assertEquals(16.0,ai.suggestedScore,0.0)
            assertEquals("deep",ai.holistic!!.mode.code)
            val client = PrivateAnswerPagesClient(context)
            runBlocking {
                val manifest = client.manifest(gid,answer.question.gid)!!
                assertTrue(manifest.frozenAt > 0 && manifest.frozenAnswerRev > 0)
                assertEquals(1,manifest.expected)
                assertTrue(manifest.missing.isEmpty())
                val bitmap = client.page(manifest,manifest.pages.single())
                assertTrue(bitmap.width>0 && bitmap.height>0)
                bitmap.recycle()
            }
            inst.startActivitySync(GradingActivity.intent(context,rid).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            val activity = UiTestSync.awaitActivity(GradingActivity::class.java,"同一中心评分回看")
            UiTestSync.await("已确认18和深度建议16") {
                UiTestSync.main {
                    activity.findViewById<TextView>(R.id.tvStatus).text.toString().contains("18/20") &&
                    activity.findViewById<TextView>(R.id.tvAiSuggestion).text.toString().contains("16/20")
                }
            }
            val dir = File(context.getExternalFilesDir(null),"private-center-qa").apply {mkdirs()}
            UiDevice.getInstance(inst).takeScreenshot(File(dir,"confirmed.png"))
            UiTestSync.main { activity.findViewById<android.view.View>(R.id.btnViewPrivatePages).performClick() }
            UiTestSync.visible(UiSelector().textContains("第 1 页"),"冻结页目录").click()
            UiTestSync.visible(UiSelector().description("历史答卷第 1 页"),"历史原稿图片")
            UiDevice.getInstance(inst).takeScreenshot(File(dir,"original.png"))
            assertEquals(18.0,db.getRecord(rid)!!.score,0.0)
        } finally {
            UiTestSync.finishMatching { it is GradingActivity && it.intent.getLongExtra(GradingActivity.EXTRA_RECORD_ID,-1)==rid }
            CloudSync.clear(context)
        }
    }
}
