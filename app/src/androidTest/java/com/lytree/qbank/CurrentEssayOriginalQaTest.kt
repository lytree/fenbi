package com.lytree.qbank

import android.content.ContentValues
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.view.View
import android.widget.EditText
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.ai.EssayPrivatePageClient
import com.lytree.qbank.data.ai.PrivateAnswerPagesClient
import com.lytree.qbank.data.ai.PrivatePageOutbox
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.EssayLearningClient
import com.lytree.qbank.ui.essay.EssayPrivatePagesActivity
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.UUID

/** Opt-in synthetic practice on the isolated center. A real DocumentsUI selection and explicit upload; no fabricated receipt. */
@RunWith(AndroidJUnit4::class)
class CurrentEssayOriginalQaTest {
    @Test fun syntheticPracticeUpload() {
        val inst=InstrumentationRegistry.getInstrumentation();val ctx=inst.targetContext
        val args=InstrumentationRegistry.getArguments();val device=UiDevice.getInstance(inst)
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&args.getString("currentEssayOriginalQa")=="true"&&Build.VERSION.SDK_INT>=29)
        val s=CloudSync.load(ctx)?:error("QA session absent")
        require(s.baseUrl=="http://127.0.0.1:19835"&&s.accountId=="f2465bd5-9b94-480e-b4b0-bbfb93198dde"){"not the synthetic QA center"}
        val api=EssayLearningClient(ctx)
        val paper=runBlocking{api.catalog(s)}.papers.single{it.gid=="e2"&&it.name=="归纳概括 · 材料训练"}
        // A fresh one-question synthetic attempt per opt-in run; never changes a prior answer.
        val record=runBlocking{api.start(s,EssayLearningClient.Start(paper.gid,paper.revision,UUID.randomUUID().toString(),"practice",listOf(paper.questions.first().gid)))}.gid
        val snap=runBlocking{api.snapshot(s,record)}
        require(snap.attempt.mode=="practice"&&!snap.attempt.submitted&&snap.attempt.canEdit())
        val q=snap.questions.first();val owner=EssayPrivatePageClient.owner(s.baseUrl,s.accountId!!)
        val out=PrivatePageOutbox(ctx)
        require(out.list(owner,record,q.gid).isEmpty()&&out.pickerTicket(owner,record)==null)
        val before=runBlocking{PrivateAnswerPagesClient(ctx).manifest(record,q.gid)!!}
        require(before.pages.isEmpty()){"existing receipt must not be replaced"}
        val name="fenbi-qa-essay-original-"+System.currentTimeMillis()+".png"
        val bmp=Bitmap.createBitmap(480,320,Bitmap.Config.ARGB_8888)
        val c=Canvas(bmp);c.drawColor(Color.WHITE)
        val paint=Paint(Paint.ANTI_ALIAS_FLAG).apply{color=Color.BLACK;textSize=26f}
        c.drawText("SYNTHETIC QA ORIGINAL",24f,48f,paint);c.drawText("Practice only - no real answer",24f,98f,paint)
        paint.color=Color.BLUE;for(i in 0..3)c.drawLine(24f,150f+i*34f,450f,150f+i*34f,paint)
        val bytes=ByteArrayOutputStream().use{bmp.compress(Bitmap.CompressFormat.PNG,100,it);it.toByteArray()};bmp.recycle()
        val hash=MessageDigest.getInstance("SHA-256").digest(bytes).joinToString(""){ "%02x".format(it) }
        val uri=ctx.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,ContentValues().apply{
            put(MediaStore.MediaColumns.DISPLAY_NAME,name);put(MediaStore.MediaColumns.MIME_TYPE,"image/png")
            put(MediaStore.MediaColumns.RELATIVE_PATH,Environment.DIRECTORY_DOWNLOADS+"/");put(MediaStore.MediaColumns.IS_PENDING,1)
        })?:error("cannot create synthetic document")
        try{
            ctx.contentResolver.openOutputStream(uri,"w")!!.use{it.write(bytes)}
            ctx.contentResolver.update(uri,ContentValues().apply{put(MediaStore.MediaColumns.IS_PENDING,0)},null,null)
            val intent=Intent(ctx,EssayPrivatePagesActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(EssayPrivatePagesActivity.RECORD,record).putExtra(EssayPrivatePagesActivity.QUESTION,q.gid)
                .putExtra(EssayPrivatePagesActivity.OWNER,owner).putExtra(EssayPrivatePagesActivity.POSITION,q.position)
            inst.startActivitySync(intent)
            val a=UiTestSync.awaitActivity(EssayPrivatePagesActivity::class.java,"actual essay original surface")
            fun button(id:Int){UiTestSync.await("button "+id){UiTestSync.main{a.findViewById<View>(id).let{it.isEnabled&&it.isShown}}}
                UiTestSync.main{val v=a.findViewById<View>(id);v.requestRectangleOnScreen(android.graphics.Rect(0,0,v.width,v.height),true);assertTrue(v.performClick())}}
            button(R.id.picker)
            UiTestSync.await("real system picker"){device.currentPackageName!=ctx.packageName}
            fun findFile()=listOf(UiSelector().descriptionContains(name),UiSelector().text(name)).map{device.findObject(it)}.firstOrNull{it.waitForExists(600)}
            var item=findFile()
            if(item==null){
                listOf("Show roots","显示根目录","打开方式","Show roots menu").map{device.findObject(UiSelector().descriptionContains(it))}.firstOrNull{it.exists()}?.click()
                listOf("Downloads","Download","下载内容","下载").map{device.findObject(UiSelector().text(it))}.firstOrNull{it.waitForExists(600)}?.click()
                item=findFile()
            }
            assertNotNull("known synthetic document must actually appear",item)
            assertTrue(item!!.click())
            UiTestSync.await("encrypted pending image"){out.list(owner,record,q.gid).size==1}
            val pending=out.list(owner,record,q.gid).single();assertEquals(hash,pending.hash)
            assertTrue(runBlocking{PrivateAnswerPagesClient(ctx).manifest(record,q.gid)!!.pages.isEmpty()})
            val dir=File(ctx.getExternalFilesDir(null),"essay-current-original").apply{mkdirs()}
            device.takeScreenshot(File(dir,"pending.png"))
            button(R.id.send)
            assertTrue(UiTestSync.visible(UiSelector().text("确认上传"),"explicit upload").click())
            UiTestSync.await("center exact receipt"){runBlocking{
                PrivateAnswerPagesClient(ctx).manifest(record,q.gid)!!.pages.any{it.id==pending.id&&it.sha256==hash}
            }&&out.list(owner,record,q.gid).isEmpty()}
            UiTestSync.await("visible receipt label"){UiTestSync.main{a.findViewById<TextView>(R.id.received).text.toString().contains("1/1")}}
            assertTrue(device.takeScreenshot(File(dir,"received.png")))
            File(dir,"record.txt").writeText(record)
        }finally{
            UiTestSync.finishMatching{it is EssayPrivatePagesActivity}
            runCatching{ctx.contentResolver.delete(uri,null,null)}
        }
    }
}