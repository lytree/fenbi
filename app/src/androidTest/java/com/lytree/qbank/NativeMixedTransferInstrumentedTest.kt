package com.lytree.qbank

import android.content.Intent
import android.view.View
import android.widget.EditText
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.ui.record.PrivateMixedTransferActivity
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/** Real Android UI against explicitly isolated synthetic mixed centers. */
@RunWith(AndroidJUnit4::class)
class NativeMixedTransferInstrumentedTest{
    private val ins=InstrumentationRegistry.getInstrumentation()
    private val ctx=ins.targetContext
    private val args=InstrumentationRegistry.getArguments()
    private val device=UiDevice.getInstance(ins)
    private fun session(role:String,port:Int):CloudSync.Session{
        val base=args.getString(role+"Base")!!;require(base=="http://127.0.0.1:"+port)
        return CloudSync.Session(base,args.getString(role+"Identifier")!!,args.getString(role+"Token")!!,Long.MAX_VALUE,args.getString(role+"Account")!!)
    }
    private fun button(a:PrivateMixedTransferActivity,id:Int){
        UiTestSync.await("实际按钮 "+id){UiTestSync.main{val v=a.findViewById<View>(id);v.isEnabled&&v.isShown}}
        UiTestSync.main{val v=a.findViewById<View>(id);v.requestRectangleOnScreen(android.graphics.Rect(0,0,v.width,v.height),true);assertTrue(v.performClick())}
    }
    private fun dialog(label:String){
        fun find(v:View):TextView?{
            if(v is TextView&&v.text.toString()==label&&v.isClickable&&v.isEnabled&&v.isShown)return v
            if(v is android.view.ViewGroup)for(i in 0 until v.childCount)find(v.getChildAt(i))?.let{return it}
            return null
        }
        UiTestSync.await("真实确认弹窗 "+label){UiTestSync.main{android.view.inspector.WindowInspector.getGlobalWindowViews().any{find(it)!=null}}}
        UiTestSync.main{assertTrue(android.view.inspector.WindowInspector.getGlobalWindowViews().firstNotNullOf{find(it)}.performClick())}
    }
    private fun status(a:PrivateMixedTransferActivity,text:String)=UiTestSync.await("签名界面："+text,45000){
        UiTestSync.main{a.findViewById<TextView>(R.id.status).text.toString().contains(text)}
    }
    private fun detail(s:CloudSync.Session,gid:String):JSONObject?{
        val c=(URL(s.baseUrl+"/v1/records/"+gid+"?snapshotOnly=true").openConnection() as HttpURLConnection).apply{
            requestMethod="GET";setRequestProperty("Authorization","Bearer "+s.token);connectTimeout=8000;readTimeout=8000;instanceFollowRedirects=false
        }
        return try{if(c.responseCode==404)null else{assertEquals(200,c.responseCode);JSONObject(c.inputStream.bufferedReader().use{it.readText()})}}finally{c.disconnect()}
    }
    private fun selectSavedZip(name:String,downloadFallback:Boolean){
        fun exact()=device.findObject(UiSelector().text(name))
        // DownloadsProvider's Recents may expose the zero-byte SAF placeholder but omit the
        // valid MediaStore Download/Fenbi file. Navigate the real external storage root.
        if(!exact().waitForExists(1500)){
            val roots=listOf("Show roots","显示根目录","打开方式").map{device.findObject(UiSelector().descriptionContains(it))}
                .firstOrNull{it.waitForExists(1500)}?:error("系统文件根目录不可用")
            assertTrue(roots.click())
            val storage=listOf(android.os.Build.MODEL,"Internal storage","内部共享存储空间","内部存储")
                .map{device.findObject(UiSelector().text(it))}.firstOrNull{it.waitForExists(2000)}
            if(storage!=null){
                assertTrue(storage.click())
                assertTrue(UiTestSync.visible(UiSelector().text("Download"),"实际 Download 文件夹").click())
                if(downloadFallback)assertTrue(UiTestSync.visible(UiSelector().text("Fenbi"),"实际 Fenbi 下载文件夹").click())
            }else{
                val downloads=listOf("Downloads","Download","下载内容","下载").map{device.findObject(UiSelector().text(it))}
                    .firstOrNull{it.waitForExists(1500)}?:error("系统下载目录不存在")
                assertTrue(downloads.click())
                if(downloadFallback&&!exact().waitForExists(1000))assertTrue(UiTestSync.visible(UiSelector().text("Fenbi"),"实际 Fenbi 下载文件夹").click())
            }
        }
        assertTrue("选择真实合成签名ZIP",exact().waitForExists(10000));assertTrue(exact().click())
    }
    private fun activity(gid:String?,mixed:Boolean=true)=ins.startActivitySync(PrivateMixedTransferActivity.intent(ctx,gid,mixed).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as PrivateMixedTransferActivity
    @Test fun signedWholeRecordNativeExportAndImport()=signedTransfer(true)
    @Test fun signedSubjectiveV3NativeExportAndImport()=signedTransfer(false)
    private fun signedTransfer(mixed:Boolean){
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&args.getString(if(mixed)"mixedTransferQa" else "subjectiveTransferQa")=="true")
        val src=session("source",if(mixed)38631 else 38638);val dst=session("target",if(mixed)38632 else 38639);val gid=args.getString("recordGid")!!
        require(gid.matches(Regex("[A-Za-z0-9._:-]{1,160}")))
        try{
            check(PrivateMixedTransferActivity.enabled(ctx,mixed))
            val before=detail(src,gid)!!;assertNull(detail(dst,gid))
            CloudSync.save(ctx,src)
            val out=activity(gid,mixed);status(out,"中心能力已核对")
            UiTestSync.main{out.findViewById<EditText>(R.id.targetCenter).setText("qa-mixed-target");out.findViewById<EditText>(R.id.targetAccount).setText(dst.accountId)}
            button(out,R.id.export);dialog("取消");assertNull(detail(dst,gid))
            button(out,R.id.export);dialog("确认签出")
            UiTestSync.await("系统ZIP保存选择器",45000){device.currentPackageName!=ctx.packageName}
            val save=listOf("Save","保存").map{device.findObject(UiSelector().text(it))}.firstOrNull{it.waitForExists(5000)}
            assertNotNull("系统文件保存按钮",save);assertTrue(save!!.click())
            // Existing filename can prompt replacement, but the test fixture should be fresh.
            val replacement=listOf("Replace","替换").map{device.findObject(UiSelector().text(it))}.firstOrNull{it.waitForExists(1200)}
            replacement?.click()
            UiTestSync.await("系统保存成功或权限不足",45000){UiTestSync.main{val text=out.findViewById<TextView>(R.id.status).text.toString();text.contains("签名包已保存")||text.contains("Permission Denial")}}
            val hadPermission=UiTestSync.main{out.findViewById<TextView>(R.id.status).text.toString().contains("签名包已保存")}
            if(!hadPermission){
                button(out,R.id.saveDownload);dialog("取消")
                assertTrue(UiTestSync.main{out.findViewById<View>(R.id.saveDownload).isShown})
                button(out,R.id.saveDownload);dialog("确认保存到下载")
            }
            status(out,"签名包已保存")
            val savedStatus=UiTestSync.main{out.findViewById<TextView>(R.id.status).text.toString()}
            val savedName=if(savedStatus.contains("下载/Fenbi："))savedStatus.substringAfter("下载/Fenbi：") else if(mixed)"fenbi-private-mixed-record-transfer-v4.zip" else "fenbi-private-record-transfer-v3.zip"
            assertTrue(savedName.endsWith(".zip"));println("NATIVE_EXPORT_FILENAME="+savedName)
            UiTestSync.finishMatching{it is PrivateMixedTransferActivity}
            CloudSync.save(ctx,dst)
            val target=activity(null,mixed);status(target,"中心能力已核对")
            button(target,R.id.pick);UiTestSync.await("系统ZIP文件选择器"){device.currentPackageName!=ctx.packageName}
            selectSavedZip(savedName,savedStatus.contains("下载/Fenbi："))
            status(target,"预检成功")
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"native-mixed-preview.png"))
            button(target,R.id.commit);dialog("取消");assertNull(detail(dst,gid))
            button(target,R.id.commit);dialog("确认导入完整记录")
            status(target,"整份记录已确认")
            val after=detail(dst,gid)!!
            for(key in listOf("gid","paperGid","score","fullScore","gradingStatus"))assertEquals(before.get(key),after.get(key))
            val ba=before.getJSONArray("answers");val aa=after.getJSONArray("answers");assertEquals(ba.length(),aa.length())
            for(i in 0 until ba.length())for(key in listOf("questionGid","userAnswer","earned","full","pendingReview","snapshotFingerprint","snapshotSourceQuestionRev","privatePageCount"))
                assertEquals(ba.getJSONObject(i).get(key),aa.getJSONObject(i).get(key))
            println((if(mixed)"NATIVE_MIXED_TRANSFER=" else "NATIVE_SUBJECTIVE_TRANSFER=")+gid+" "+after.getDouble("score")+"/"+after.getDouble("fullScore"))
        }finally{
            UiTestSync.finishMatching{it is PrivateMixedTransferActivity}
            CloudSync.clear(ctx)
        }
    }

    @Test fun reopenExactImportedPackageReadOnly()=reopen(true)
    @Test fun reopenExactSubjectivePackageReadOnly()=reopen(false)
    private fun reopen(mixed:Boolean){
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&args.getString(if(mixed)"mixedTransferQa" else "subjectiveTransferQa")=="true")
        val dst=session("target",if(mixed)38632 else 38639);val gid=args.getString("recordGid")!!
        require(gid.matches(Regex("[A-Za-z0-9._:-]{1,160}")))
        val before=detail(dst,gid)!!
        try{
            CloudSync.save(ctx,dst)
            val target=activity(null,mixed);status(target,"中心能力已核对")
            button(target,R.id.pick)
            UiTestSync.await("系统ZIP文件选择器"){device.currentPackageName!=ctx.packageName}
            val name=args.getString("savedName")?:if(mixed)"fenbi-private-mixed-record-transfer-v4.zip" else "fenbi-private-record-transfer-v3.zip"
            selectSavedZip(name,name.matches(Regex(".*-[0-9]+\\.zip")))
            status(target,"精确相同记录已在目标中心")
            UiTestSync.awaitActivity(PrivateMixedTransferActivity::class.java,"已导入预检界面重新获得焦点")
            UiTestSync.await("预检内容已显示"){UiTestSync.main{target.findViewById<TextView>(R.id.description).text.toString().contains("整包 SHA256")&&!target.findViewById<View>(R.id.commit).isEnabled}}
            ins.waitForIdleSync();android.os.SystemClock.sleep(300)
            device.takeScreenshot(File(ctx.getExternalFilesDir(null),"native-mixed-already-preview.png"))
            val text=UiTestSync.main{target.findViewById<TextView>(R.id.description).text.toString()}
            val hash=Regex("整包 SHA256：([0-9a-f]{64})").find(text)?.groupValues?.get(1)
            assertNotNull("实际导入包SHA",hash)
            android.util.Log.i("FenbiMixedNativeQA","NATIVE_IMPORTED_SHA="+hash)
            val after=detail(dst,gid)!!
            assertEquals(before.get("rev"),after.get("rev"));assertEquals(before.getJSONArray("answers").toString(),after.getJSONArray("answers").toString())
        }finally{UiTestSync.finishMatching{it is PrivateMixedTransferActivity};CloudSync.clear(ctx)}
    }
}