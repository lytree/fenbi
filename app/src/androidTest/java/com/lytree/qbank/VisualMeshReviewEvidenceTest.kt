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
class VisualMeshReviewEvidenceTest {
    private val ctx=ApplicationProvider.getApplicationContext<Context>()
    private val inst=InstrumentationRegistry.getInstrumentation()
    private val device=UiDevice.getInstance(inst)
    private val dir=File(ctx.getExternalFilesDir(null),"visual-mesh")
    private class FakeCentre:AutoCloseable {
        private val socket=ServerSocket(0,16,InetAddress.getByName("127.0.0.1"))
        val base="http://127.0.0.1:"+socket.localPort
        val capabilities=AtomicInteger();val scenes=AtomicInteger();val writes=AtomicInteger()
        @Volatile var enabled=false
        @Volatile var offline=false
        @Volatile var invalid=false
        @Volatile var path=""
        @Volatile var reply=""
        private val worker=thread(isDaemon=true,name="visual-mesh-synthetic-http"){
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
            val body=if(headers.none{it.equals("Authorization: Bearer mesh-qa-token",true)}){status=401;"{}"}
            else if(target=="/v1/visual-scene-review/status"){
                capabilities.incrementAndGet()
                if(enabled)"""{"enabled":true,"schemaVersion":1,"kinds":["static-mesh"]}""" else """{"enabled":false,"schemaVersion":1,"kinds":[]}"""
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
    @Test fun lockedHistoricalMeshOfflinePlaybackAndBadHashFallback()=verifyMesh(false)
    @Test fun certifiedConvexSolidOfflineAndOriginalRecordUnchanged()=verifyMesh(true)
    @Test fun certifiedConcavePrismOfflineAndOriginalRecordUnchanged()=verifyMesh(true,true)
    @Test fun certifiedNonorthogonalPrismOfflineAndOriginalRecordUnchanged()=verifyMesh(true,true,true)
    @Test fun nonorthogonalNearContactFallsBackToWireframe()=verifyMesh(false,true,true,true)
    private fun verifyMesh(solid:Boolean,concave:Boolean=false,nonorthogonal:Boolean=false,unsafe:Boolean=false){
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&InstrumentationRegistry.getArguments().getString("visualMesh")=="true")
        val db=QBankDb.get(ctx);val w=db.writableDatabase;val pid=9_996_220_000L;val qid=pid+1;val now=System.currentTimeMillis()
        val gid="synthetic-mesh";val pref=ctx.getSharedPreferences("qbank-cloud",Context.MODE_PRIVATE)
        val old=pref.all;val oldOwner=db.syncState("recordSyncOwner");var rid=0L
        FakeCentre().use{centre->
            try{
                w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,?,?,0,'exam','GENERAL')",arrayOf(pid,"Mesh 合成折网格",now))
                w.execSQL("INSERT INTO questions(id,gid,type,stem,options,answer,score) VALUES(?,?,'single',?,'[{\"key\":\"A\",\"text\":\"甲\"},{\"key\":\"B\",\"text\":\"乙\"}]','A',2)",arrayOf(qid,gid,"冻结历史合成折网格"))
                w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,0)",arrayOf(pid,qid))
                val q=db.getQuestion(qid)!!
                rid=db.ensureDraftRecord(pid,"exam",now-1000,"Mesh 合成折网格",total=1,items=listOf(SessionItemSpec(qid,pid)),originalQuestions=listOf(q))
                db.finalizeRecord(rid,ExamRecord(paperId=pid,paperName="Mesh 合成折网格",mode="exam",startedAt=now-1000,submittedAt=now,durationSec=1,totalCount=1,answeredCount=1,correctCount=1,score=2.0,fullScore=2.0),listOf(AnswerResult(q,"A",2.0,2.0,true,false)))
                w.execSQL("UPDATE questions SET stem=? WHERE id=?",arrayOf("当前题目已变，不是历史原题",qid))
                DbWrites.flush()
                val before=db.getRecord(rid)!!;assertTrue(before.hasQuestionSnapshot);assertFalse(db.canWriteDraft(rid));assertEquals(q,before.results.single().question)
                val recordGid=before.gid;assertTrue(recordGid.isNotBlank())
                val mesh=if(concave){
                    val orthogonalRing=listOf(0.0 to 0.0,4.0 to 0.0,4.0 to 4.0,3.0 to 4.0,3.0 to 1.0,1.0 to 1.0,1.0 to 4.0,0.0 to 4.0)
                    val ring=when{unsafe->orthogonalRing.toMutableList().apply{this[3]=1.00000001 to 3.5};nonorthogonal->orthogonalRing.map{(x,y)->x+.75*y to y+.5*x};else->orthogonalRing}
                    val cap=listOf(listOf(0,1,4),listOf(1,2,3),listOf(1,3,4),listOf(0,4,5),listOf(0,5,7),listOf(5,6,7))
                    val vertices=ring.map{listOf(it.first,it.second,0)}+ring.map{listOf(it.first,it.second,2)}
                    val triangles=cap.map{listOf(it[0],it[2],it[1])}+cap.map{f->f.map{it+8}}+ring.indices.flatMap{i->val j=(i+1)%8;listOf(listOf(i,j,j+8),listOf(i,j+8,i+8))}
                    JSONObject().put("vertices",org.json.JSONArray(vertices.map{org.json.JSONArray(it)})).put("triangles",org.json.JSONArray(triangles.map{org.json.JSONArray(it)})).toString()
                }else if(solid)"""{"vertices":[[-2,-1,-0.5],[2,-1,-0.5],[2,1,-0.5],[-2,1,-0.5],[-2,-1,0.5],[2,-1,0.5],[2,1,0.5],[-2,1,0.5]],"triangles":[[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[3,7,6],[3,6,2],[0,4,7],[0,7,3],[1,2,6],[1,6,5]]}"""
                else """{"vertices":[[0,0,0],[2,0,0],[0,1,0],[0,0,1]],"triangles":[[0,1,2],[0,2,3]]}"""
                val hash=VisualCubeContract.sha(mesh)
                val raw=JSONObject().put("schemaVersion",1).put("sceneId","sample-mesh").put("questionGid",gid).put("questionRev",1).put("sceneRev",1)
                    .put("kind","static-mesh").put("assetHashes",org.json.JSONArray()).put("meshJson",mesh).put("meshHash",hash)
                    .put("humanReview",JSONObject().put("meshHash",hash).put("reviewedAt",now-2000).put("note","checked")).toString()
                centre.path="/v1/records/"+recordGid+"/questions/"+gid+"/visual-scene/static-mesh"
                centre.reply=JSONObject().put("schemaVersion",1).put("kind","static-mesh").put("recordGid",recordGid).put("questionGid",gid)
                    .put("position",0).put("questionRev",1).put("questionFingerprint",LessonScripts.contentFingerprint(q)).put("sceneRevision",1)
                    .put("recordSubmittedAt",now).put("snapshotFrozenAt",now-500).put("snapshotSchemaVersion",1).put("publishedAt",now-1000)
                    .put("snapshotHash",VisualCubeContract.sha(raw)).put("sceneJson",raw).put("answerEditable",false).toString()
                // Direct test-only session inject: do not call save() (would trigger unrelated background sync).
                pref.edit().clear().putString("baseUrl",centre.base).putString("identifier","mesh-qa-owner").putString("accountId","mesh-qa-owner")
                    .putString("token","mesh-qa-token").putLong("expiresAt",now+600_000).commit()
                db.setSyncState("recordSyncOwner",centre.base+"\n"+"mesh-qa-owner")
                fun changes()=w.rawQuery("SELECT COUNT(*) FROM change_log WHERE local_id=? AND entity LIKE 'record%'",arrayOf(rid.toString())).use{it.moveToFirst();it.getLong(0)}
                fun inks()=w.rawQuery("SELECT COUNT(*) FROM record_inks WHERE record_id=?",arrayOf(rid.toString())).use{it.moveToFirst();it.getLong(0)}
                val oldChanges=changes();val oldInks=inks()
                inst.startActivitySync(Intent(ctx,QuestionReviewActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(QuestionReviewActivity.EXTRA_RECORD_ID,rid))
                val activity=UiTestSync.awaitActivity(QuestionReviewActivity::class.java,"Mesh actual report"){it.intent.getLongExtra(QuestionReviewActivity.EXTRA_RECORD_ID,-1)==rid}
                UiTestSync.await("Mesh report ready"){UiTestSync.main{activity.findViewById<View>(R.id.btnMeshReview).hasOnClickListeners()}}
                fun more(){val v=device.wait(Until.findObject(By.desc(ctx.getString(R.string.action_more))),5000);assertNotNull(v);v.click()}
                more();UiTestSync.await("capability disabled"){centre.capabilities.get()>=1};Thread.sleep(300)
                assertNull(device.findObject(By.text("空间网格复盘")));assertEquals(0,centre.scenes.get())
                more();centre.enabled=true
                fun open(){more();click("空间网格复盘");assertNotNull(device.wait(Until.findObject(By.desc("历史网格线框")),6000));device.waitForIdle(1000)}
                open();dir.mkdirs()
                fun shot(name:String,desc:String="历史网格线框"):Long{
                    val bounds=device.findObject(By.desc(desc)).visibleBounds
                    val file=File(dir,name+".png");assertTrue(device.takeScreenshot(file));val bmp=android.graphics.BitmapFactory.decodeFile(file.path)
                    val crc=CRC32();for(y in bounds.top until bounds.bottom step 3)for(x in bounds.left until bounds.right step 3){val c=bmp.getPixel(x,y);for(i in 0..3)crc.update(c ushr (8*i))}
                    bmp.recycle();return crc.value
                }
                val original=shot(if(unsafe)"unsafe-near-contact-wire" else if(nonorthogonal)"nonorthogonal-original" else "original");val requests=centre.scenes.get()
                centre.offline=true
                click("主视图");val folded=shot("front-offline");assertNotEquals(original,folded)
                click("俯视图");assertNotEquals(folded,shot("top-offline"));click("左视图");shot("side-offline");click("旋转")
                val slider=device.findObject(By.desc("水平视角"));assertNotNull(slider)
                val rect=slider.visibleBounds;assertTrue(device.click(rect.left+(rect.width()*.8).toInt(),rect.centerY()));device.waitForIdle(1000)
                assertNotEquals(original,shot("rotated-offline"))
                click("复位");assertEquals(original,shot(if(solid)"convex-wire-reset" else "reset-offline"))
                if(solid){
                    click("实体消隐")
                    val desc=when{nonorthogonal->"历史非正交凹直柱实体";concave->"历史凹正交柱实体";else->"历史网格实体"}
                    val prefix=when{nonorthogonal->"nonorthogonal";concave->"concave";else->"convex"}
                    assertNotNull(device.wait(Until.findObject(By.desc(desc)),5000))
                    val opaque=shot(prefix+"-solid-offline",desc);assertNotEquals(original,opaque)
                    click("主视图");val front=shot(prefix+"-solid-front",desc);assertNotEquals(opaque,front)
                    click("俯视图");val top=shot(prefix+"-solid-top",desc);assertNotEquals(front,top)
                    click("左视图");assertNotEquals(top,shot(prefix+"-solid-side",desc))
                    click("复位");assertEquals(opaque,shot(prefix+"-solid-reset",desc))
                    click("切换线框");assertEquals(original,shot(prefix+"-wire-return"))
                }else assertNull(device.findObject(By.text("实体消隐")))
                assertEquals(requests,centre.scenes.get())
                click("关闭");centre.offline=false
                open();assertEquals(original,shot("reopened"));click("关闭")
                centre.invalid=true;more();click("空间网格复盘")
                UiTestSync.await("bad hash fetched"){centre.scenes.get()>=requests+2}
                Thread.sleep(1000)
                assertNull(device.findObject(By.desc("历史网格线框")))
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