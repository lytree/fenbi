package com.lytree.qbank
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import androidx.core.content.FileProvider
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.ai.PrivateAnswerPagesClient
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.paper.PrivatePaperPracticeActivity
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
@RunWith(AndroidJUnit4::class)
class NativePrivatePaperUiTest {
    @Test fun createActualPaperPracticeStageUploadAndFreeze(){
        val context=ApplicationProvider.getApplicationContext<Context>()
        val inst=InstrumentationRegistry.getInstrumentation();val args=InstrumentationRegistry.getArguments()
        assumeTrue(context.packageName.endsWith(".bankqa")&&args.getString("nativePrivateQa")=="true")
        val base=args.getString("base")!!;require(base=="http://127.0.0.1:38621")
        assertNull(CloudSync.savedIdentity(context));val db=QBankDb.get(context)
        val image=File(context.cacheDir,"exports/native-private-synthetic.png").apply{parentFile?.mkdirs()}
        try {
            val session=runBlocking{CloudSync.login(context,base,args.getString("identifier")!!,args.getString("password")!!)}
            val pid=runBlocking{
                val catalog=CloudSync.pullCatalog(session);val p=catalog.flatMap{it.papers}.first{it.gid=="qa-paper"}
                db.applyCatalog(catalog)
                val repository=com.lytree.qbank.data.offline.PaperDownloads.bindSession(context,session)
                requireNotNull(repository.enqueuePaper(p.gid))
                kotlinx.coroutines.withTimeout(60_000){repository.awaitIdle(listOf(p.gid))}
                require(db.findDownloadTask(p.gid)?.state==com.lytree.qbank.data.offline.DownloadTask.STATE_DOWNLOADED){"真实下载未完成"}
                requireNotNull(db.paperIdByGid(p.gid))
            }
            val bitmap=Bitmap.createBitmap(300,200,Bitmap.Config.ARGB_8888).apply{eraseColor(Color.WHITE);setPixel(50,50,Color.BLACK)}
            image.outputStream().use{bitmap.compress(Bitmap.CompressFormat.PNG,100,it)};bitmap.recycle()
            val uri=FileProvider.getUriForFile(context,context.packageName+".fileprovider",image)
            val main=inst.startActivitySync(Intent(context,com.lytree.qbank.ui.MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as com.lytree.qbank.ui.MainActivity
            UiTestSync.awaitActivity(com.lytree.qbank.ui.MainActivity::class.java,"题库首页")
            UiTestSync.main{main.findViewById<com.google.android.material.bottomnavigation.BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_papers;main.supportFragmentManager.executePendingTransactions()}
            val name=db.getPaper(pid)!!.name
            if(!UiDevice.getInstance(inst).findObject(UiSelector().text(name)).exists())UiTestSync.visible(UiSelector().description("展开套卷"),"展开真实套卷").click()
            UiTestSync.visible(UiSelector().text(name),"真实主观题试卷").longClick()
            UiTestSync.visible(UiSelector().text("纸质答卷练习（不限时）"),"明确纸质练习菜单").click()
            val a=UiTestSync.awaitActivity(PrivatePaperPracticeActivity::class.java,"真实专用纸质练习")
            UiTestSync.visible(UiSelector().textContains("中心已接收 0/0"),"中心确认 ongoing+题面")
            val record=db.findOngoingSessionForLaunch(pid,"private-paper","practice","paper_practice")!!.first
            val gid=db.gidOf("record",record)!!;assertTrue(gid.isNotBlank())
            if(runBlocking{com.lytree.qbank.data.ai.PrivatePaperPracticeClient(context).capability(session)}.snapshotVersion==2) {
                val frozenEvidence=db.privateFrozenEvidence(record,db.sessionQuestions(record).single().id)!!
                assertTrue(frozenEvidence.download.revision>0 && frozenEvidence.canonical.length==64)
            }
            UiTestSync.main{a.stageSelectedUri(uri,2)}
            UiTestSync.visible(UiSelector().textContains("本机加密待发"),"加密待发原稿")
            val q=db.sessionQuestions(record).single()
            assertTrue(runBlocking{PrivateAnswerPagesClient(context).manifest(gid,q.gid)!!.pages.isEmpty()})
            UiTestSync.visible(UiSelector().text("确认上传本机待发原稿"),"显式上传").click()
            UiTestSync.visible(UiSelector().text("取消"),"取消授权").click()
            assertTrue(runBlocking{PrivateAnswerPagesClient(context).manifest(gid,q.gid)!!.pages.isEmpty()})
            UiTestSync.visible(UiSelector().text("确认上传本机待发原稿"),"重新明确上传").click()
            UiTestSync.visible(UiSelector().text("确认上传"),"明确上传确认").click()
            UiTestSync.visible(UiSelector().textContains("中心已接收 1/2"),"原稿已接收且缺页")
            val m=runBlocking{PrivateAnswerPagesClient(context).manifest(gid,q.gid)!!}
            assertEquals(1,m.pages.size);assertEquals(listOf(2),m.missing)
            val sha=java.security.MessageDigest.getInstance("SHA-256").digest(image.readBytes()).joinToString(""){"%02x".format(it.toInt() and 255)}
            assertEquals(sha,m.pages.single().sha256)
            UiTestSync.visible(UiSelector().text("确认交卷并冻结原稿"),"交卷缺页预检").click()
            UiTestSync.visible(UiSelector().text("核对并交卷"),"明确交卷缺页预检").click()
            UiTestSync.visible(UiSelector().textContains("存在缺页"),"缺页阻止交卷")
            assertTrue(db.recordById(record)!!.isOngoing)
            UiTestSync.main{a.stageSelectedUri(uri,2)}
            UiTestSync.visible(UiSelector().textContains("本机加密待发"),"第二页待发")
            UiTestSync.visible(UiSelector().text("确认上传本机待发原稿"),"第二页明确上传").click()
            UiTestSync.visible(UiSelector().text("确认上传"),"第二页确认上传").click()
            UiTestSync.visible(UiSelector().textContains("中心已接收 2/2"),"收齐两页")
            UiDevice.getInstance(inst).takeScreenshot(File(context.getExternalFilesDir(null),"native-private-received.png"))
            UiTestSync.visible(UiSelector().text("确认交卷并冻结原稿"),"交卷").click()
            UiTestSync.visible(UiSelector().text("核对并交卷"),"明确交卷").click()
            UiTestSync.await("冻结收件确认",45000){runBlocking{PrivateAnswerPagesClient(context).manifest(gid,q.gid)?.frozenAnswerRev?:0}>0}
            val frozen=runBlocking{PrivateAnswerPagesClient(context).manifest(gid,q.gid)!!}
            assertTrue(frozen.frozenAt>0 && frozen.frozenAnswerRev>0);assertEquals(2,frozen.pages.size);assertTrue(frozen.pages.all{it.sha256==sha});assertEquals(listOf(1,2),frozen.pages.map{it.order})
            val answer=db.getRecord(record)!!.results.single()
            assertTrue(answer.pendingReview);assertEquals(0.0,answer.earned,0.0);assertEquals("",answer.userAnswer)
            println("ANDROID_PRIVATE_RECORD="+gid)
        } finally {
            UiTestSync.finishMatching {it is PrivatePaperPracticeActivity || it is com.lytree.qbank.ui.MainActivity || it is com.lytree.qbank.ui.ReportActivity}
            image.delete();CloudSync.clear(context)
        }
    }
}
