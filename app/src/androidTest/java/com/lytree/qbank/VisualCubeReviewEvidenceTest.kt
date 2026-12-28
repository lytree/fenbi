package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Rect
import android.view.View
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import com.lytree.qbank.data.db.DbWrites
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.SessionItemSpec
import com.lytree.qbank.engine.LessonScripts
import com.lytree.qbank.ui.QuestionReviewActivity
import com.lytree.qbank.ui.review.VisualCubeContract
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.CRC32
import kotlin.concurrent.thread

/** Real QuestionReviewActivity with frozen SQLite record and an emulator-local synthetic HTTP capability. */
@RunWith(AndroidJUnit4::class)
class VisualCubeReviewEvidenceTest {
    private val ctx=ApplicationProvider.getApplicationContext<Context>()
    private val inst=InstrumentationRegistry.getInstrumentation()
    private val device=UiDevice.getInstance(inst)
    private val dir=File(ctx.getExternalFilesDir(null),"visual-g4")
    private class FakeCentre:AutoCloseable {
        private val socket=ServerSocket(0,16,InetAddress.getByName("127.0.0.1"))
        val base="http://127.0.0.1:"+socket.localPort
        val capabilities=AtomicInteger();val scenes=AtomicInteger();val writes=AtomicInteger()
        @Volatile var enabled=false
        @Volatile var offline=false
        @Volatile var invalid=false
        @Volatile var path=""
        @Volatile var reply=""
        private val worker=thread(isDaemon=true,name="visual-g4-synthetic-http"){
            while(!socket.isClosed)runCatching{socket.accept().use{handle(it)}}
        }
        private fun handle(s:Socket){
            s.soTimeout=2000
            val input=s.getInputStream().bufferedReader(Charsets.UTF_8)
            val request=input.readLine()?:return
            val headers=mutableListOf<String>()
            while(true){val h=input.readLine()?:break;if(h.isEmpty())break;headers+=h}
            if(!request.startsWith("GET "))writes.incrementAndGet()
            val target=request.split(' ').getOrNull(1)
            if(offline)return
            var status=200
            val body=if(headers.none{it.equals("Authorization: Bearer g4-qa-token",true)}){status=401;"{}"}
            else if(target=="/v1/visual-scene-review/status"){
                capabilities.incrementAndGet()
                if(enabled)"""{"enabled":true,"schemaVersion":1,"kinds":["cube-net"]}""" else """{"enabled":false,"schemaVersion":1,"kinds":[]}"""
            }else if(target==path){
                scenes.incrementAndGet()
                if(invalid)JSONObject(reply).put("snapshotHash","f".repeat(64)).toString()else reply
            }else {status=404;"{}"}
            val bytes=body.toByteArray(Charsets.UTF_8)
            val output=s.getOutputStream()
            output.write(("HTTP/1.1 "+status+" "+if(status==200)"OK\r\n" else "Error\r\n").toByteArray())
            output.write(("Content-Type: application/json\r\nContent-Length: "+bytes.size+"\r\nConnection: close\r\n\r\n").toByteArray())
            output.write(bytes);output.flush()
        }
        override fun close(){socket.close();worker.join(250)}
    }
    @Test fun lockedHistoricalCubeOfflinePlaybackAndBadHashFallback(){
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&InstrumentationRegistry.getArguments().getString("visualG4")=="true")
        val db=QBankDb.get(ctx);val w=db.writableDatabase;val pid=9_996_219_000L;val qid=pid+1;val now=System.currentTimeMillis()
        val gid="synthetic-cube";val pref=ctx.getSharedPreferences("qbank-cloud",Context.MODE_PRIVATE)
        val old=pref.all;val oldOwner=db.syncState("recordSyncOwner");var rid=0L
        FakeCentre().use{centre->
            try{
                w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,?,?,0,'exam','GENERAL')",arrayOf(pid,"G4 合成折纸盒",now))
                w.execSQL("INSERT INTO questions(id,gid,type,stem,options,answer,score) VALUES(?,?,'single',?,'[{\"key\":\"A\",\"text\":\"甲\"},{\"key\":\"B\",\"text\":\"乙\"}]','A',2)",arrayOf(qid,gid,"冻结历史合成折纸盒"))
                w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,0)",arrayOf(pid,qid))
                val q=db.getQuestion(qid)!!
                rid=db.ensureDraftRecord(pid,"exam",now-1000,"G4 合成折纸盒",total=1,items=listOf(SessionItemSpec(qid,pid)),originalQuestions=listOf(q))
                db.finalizeRecord(rid,ExamRecord(paperId=pid,paperName="G4 合成折纸盒",mode="exam",startedAt=now-1000,submittedAt=now,durationSec=1,totalCount=1,answeredCount=1,correctCount=1,score=2.0,fullScore=2.0),listOf(AnswerResult(q,"A",2.0,2.0,true,false)))
                w.execSQL("UPDATE questions SET stem=? WHERE id=?",arrayOf("当前题目已变，不是历史原题",qid))
                DbWrites.flush()
                val before=db.getRecord(rid)!!;assertTrue(before.hasQuestionSnapshot);assertFalse(db.canWriteDraft(rid));assertEquals(q,before.results.single().question)
                val recordGid=before.gid;assertTrue(recordGid.isNotBlank())
                val raw="""{"schemaVersion":1,"sceneId":"sample-cube-net-v1","questionGid":"synthetic-cube","questionRev":1,"sceneRev":1,"kind":"cube-net","assetHashes":[],"faces":[{"id":"F1","x":0,"y":0,"parent":null,"arrowQuarterTurn":0},{"id":"F2","x":1,"y":0,"parent":"F1","arrowQuarterTurn":1},{"id":"F3","x":0,"y":1,"parent":"F1","arrowQuarterTurn":2},{"id":"F4","x":-1,"y":0,"parent":"F1","arrowQuarterTurn":3},{"id":"F5","x":0,"y":-1,"parent":"F1","arrowQuarterTurn":1},{"id":"F6","x":0,"y":2,"parent":"F3","arrowQuarterTurn":0}]}"""
                centre.path="/v1/records/"+recordGid+"/questions/"+gid+"/visual-scene/cube-net"
                centre.reply=JSONObject().put("schemaVersion",1).put("kind","cube-net").put("recordGid",recordGid).put("questionGid",gid)
                    .put("position",0).put("questionRev",1).put("questionFingerprint",LessonScripts.contentFingerprint(q)).put("sceneRevision",1)
                    .put("recordSubmittedAt",now).put("snapshotFrozenAt",now-500).put("snapshotSchemaVersion",1).put("publishedAt",now-1000)
                    .put("snapshotHash",VisualCubeContract.sha(raw)).put("sceneJson",raw).put("answerEditable",false).toString()
                // Direct test-only session inject: do not call save() (would trigger unrelated background sync).
                pref.edit().clear().putString("baseUrl",centre.base).putString("identifier","g4-qa-owner").putString("accountId","g4-qa-owner")
                    .putString("token","g4-qa-token").putLong("expiresAt",now+600_000).commit()
                db.setSyncState("recordSyncOwner",centre.base+"\n"+"g4-qa-owner")
                fun changes()=w.rawQuery("SELECT COUNT(*) FROM change_log WHERE local_id=? AND entity LIKE 'record%'",arrayOf(rid.toString())).use{it.moveToFirst();it.getLong(0)}
                fun inks()=w.rawQuery("SELECT COUNT(*) FROM record_inks WHERE record_id=?",arrayOf(rid.toString())).use{it.moveToFirst();it.getLong(0)}
                val oldChanges=changes();val oldInks=inks()
                inst.startActivitySync(Intent(ctx,QuestionReviewActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(QuestionReviewActivity.EXTRA_RECORD_ID,rid))
                val activity=UiTestSync.awaitActivity(QuestionReviewActivity::class.java,"G4 actual report"){it.intent.getLongExtra(QuestionReviewActivity.EXTRA_RECORD_ID,-1)==rid}
                UiTestSync.await("G4 report ready"){UiTestSync.main{activity.findViewById<View>(R.id.btnCubeReview).hasOnClickListeners()}}
                fun more(){val v=device.wait(Until.findObject(By.desc(ctx.getString(R.string.action_more))),5000);assertNotNull(v);v.click()}
                more();UiTestSync.await("capability disabled"){centre.capabilities.get()>=1};Thread.sleep(300)
                assertNull(device.findObject(By.text("空间复盘")));assertEquals(0,centre.scenes.get())
                more();centre.enabled=true
                fun open(){more();click("空间复盘");assertNotNull(device.wait(Until.findObject(By.descContains("六面折纸盒，折叠")),6000));device.waitForIdle(1000)}
                open();dir.mkdirs()
                fun shot(name:String):Long{
                    val bounds=device.findObject(By.descContains("六面折纸盒，折叠")).visibleBounds
                    val file=File(dir,name+".png");assertTrue(device.takeScreenshot(file));val bmp=android.graphics.BitmapFactory.decodeFile(file.path)
                    val crc=CRC32();for(y in bounds.top until bounds.bottom step 3)for(x in bounds.left until bounds.right step 3){val c=bmp.getPixel(x,y);for(i in 0..3)crc.update(c ushr (8*i))}
                    bmp.recycle();return crc.value
                }
                val original=shot("original");val requests=centre.scenes.get()
                centre.offline=true
                click("折起");val folded=shot("folded-offline");assertNotEquals(original,folded)
                val slider=device.findObject(By.desc("水平视角"));assertNotNull(slider)
                val rect=slider.visibleBounds;assertTrue(device.click(rect.left+(rect.width()*.8).toInt(),rect.centerY()));device.waitForIdle(1000)
                assertNotEquals(folded,shot("rotated-offline"))
                click("复位");assertEquals(original,shot("reset-offline"))
                assertEquals(requests,centre.scenes.get())
                click("关闭");centre.offline=false
                open();assertEquals(original,shot("reopened"));click("关闭")
                centre.invalid=true;more();click("空间复盘")
                UiTestSync.await("bad hash fetched"){centre.scenes.get()>=requests+2}
                Thread.sleep(1000)
                assertNull(device.findObject(By.descContains("六面折纸盒，折叠")))
                assertEquals(0,centre.writes.get())
                UiTestSync.finishMatching{it is QuestionReviewActivity&&it.intent.getLongExtra(QuestionReviewActivity.EXTRA_RECORD_ID,-1)==rid}
                DbWrites.flush();assertEquals(before,db.getRecord(rid));assertEquals(oldChanges,changes());assertEquals(oldInks,inks())
                assertEquals("当前题目已变，不是历史原题",db.getQuestion(qid)?.stem)
            }finally{
                UiTestSync.finishMatching{it is QuestionReviewActivity&&it.intent.getLongExtra(QuestionReviewActivity.EXTRA_RECORD_ID,-1)==rid}
                val restore=pref.edit().clear()
                old.forEach{(k,v)->when(v){is String->restore.putString(k,v);is Long->restore.putLong(k,v);is Int->restore.putInt(k,v);is Boolean->restore.putBoolean(k,v);is Float->restore.putFloat(k,v)}}
                restore.commit();if(oldOwner==null)w.delete("sync_state","key=?",arrayOf("recordSyncOwner"))else db.setSyncState("recordSyncOwner",oldOwner)
                DbWrites.flush();if(rid>0)db.deleteRecord(rid)
                w.execSQL("DELETE FROM paper_questions WHERE paper_id=?",arrayOf(pid));w.execSQL("DELETE FROM papers WHERE id=?",arrayOf(pid));w.execSQL("DELETE FROM questions WHERE id=?",arrayOf(qid))
                QBankDb.closeInstance()
            }
        }
    }
    private fun click(label:String){val obj=device.wait(Until.findObject(By.text(label)),5000);assertNotNull(label,obj);obj.click();device.waitForIdle(800);Thread.sleep(150)}
}