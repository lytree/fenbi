package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Rect
import java.util.zip.CRC32
import kotlin.math.min
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.util.Base64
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
import com.lytree.qbank.ui.QuestionReviewActivity
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.io.File

/** Explicit opt-in on separately named test package; actual frozen SQLite record and review UI. */
@RunWith(AndroidJUnit4::class)
class OriginalImageReviewEvidenceTest {
    private val ctx=ApplicationProvider.getApplicationContext<Context>()
    private val inst=InstrumentationRegistry.getInstrumentation()
    private val device=UiDevice.getInstance(inst)
    private val dir=File(ctx.getExternalFilesDir(null),"visual-g1")
    private fun picture(a:Int,b:Int):String{
        val bmp=Bitmap.createBitmap(320,180,Bitmap.Config.ARGB_8888)
        val c=Canvas(bmp);val p=Paint();p.color=a;c.drawRect(0f,0f,160f,180f,p);p.color=b;c.drawRect(160f,0f,320f,180f,p)
        val out=ByteArrayOutputStream();bmp.compress(Bitmap.CompressFormat.PNG,100,out);bmp.recycle()
        return "data:image/png;base64,"+Base64.encodeToString(out.toByteArray(),Base64.NO_WRAP)
    }
    @Test fun frozenQuestionReviewChangesOnlyMemory() {
        assumeTrue(ctx.packageName.endsWith(".bankqa")&&InstrumentationRegistry.getArguments().getString("visualG1")=="true")
        val db=QBankDb.get(ctx);val pid=9_996_217_000L;val qid=pid+1;val now=System.currentTimeMillis()
        val stem="合成图推题\n![图一]("+picture(Color.RED,Color.BLUE)+")\n![图二]("+picture(Color.GREEN,Color.YELLOW)+")"
        val w=db.writableDatabase
        var rid=0L
        try{
            w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,?,?,0,'exam','GENERAL')",arrayOf(pid,"G1 合成原图",now))
            w.execSQL("INSERT INTO questions(id,type,stem,options,answer,score) VALUES(?,'single',?,'[{\"key\":\"A\",\"text\":\"甲\"},{\"key\":\"B\",\"text\":\"乙\"}]','A',2)",arrayOf(qid,stem))
            w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,0)",arrayOf(pid,qid))
            val q=db.getQuestion(qid)!!
            rid=db.ensureDraftRecord(pid,"exam",now-1000,"G1 合成原图",total=1,items=listOf(SessionItemSpec(qid,pid)),originalQuestions=listOf(q))
            db.finalizeRecord(rid,ExamRecord(paperId=pid,paperName="G1 合成原图",mode="exam",startedAt=now-1000,submittedAt=now,durationSec=1,totalCount=1,answeredCount=1,correctCount=1,score=2.0,fullScore=2.0),listOf(AnswerResult(q,"A",2.0,2.0,true,false)))
            // Current question intentionally different: actual review must retain the historical image.
            w.execSQL("UPDATE questions SET stem=? WHERE id=?",arrayOf("不是历史原图",qid))
            val before=db.getRecord(rid)!!
            fun changeCount()=w.rawQuery("SELECT COUNT(*) FROM change_log WHERE local_id=? AND entity LIKE 'record%'",arrayOf(rid.toString())).use{it.moveToFirst();it.getLong(0)}
            fun inkCount()=w.rawQuery("SELECT COUNT(*) FROM record_inks WHERE record_id=?",arrayOf(rid.toString())).use{it.moveToFirst();it.getLong(0)}
            val beforeChanges=changeCount();val beforeInk=inkCount()
            assertEquals(stem,before.results.single().question.stem)
            assertEquals(2.0,before.score,0.0)
            assertFalse(db.canWriteDraft(rid))
            inst.startActivitySync(Intent(ctx,QuestionReviewActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(QuestionReviewActivity.EXTRA_RECORD_ID,rid))
            val activity=UiTestSync.awaitActivity(QuestionReviewActivity::class.java,"G1 real report"){it.intent.getLongExtra(QuestionReviewActivity.EXTRA_RECORD_ID,-1)==rid}
            UiTestSync.await("G1 report ready"){UiTestSync.main{activity.findViewById<android.view.View>(R.id.btnVisualReview).hasOnClickListeners()}}
            fun open(){
                val more=device.wait(Until.findObject(By.desc(ctx.getString(R.string.action_more))),5000)
                assertNotNull("actual review menu",more);more.click()
                click("原图复盘")
                assertNotNull("review canvas",device.wait(Until.findObject(By.desc("原图操作区域")),5000))
                device.waitForIdle(1000);Thread.sleep(400)
            }
            dir.mkdirs()
            fun rect()=device.findObject(By.desc("原图操作区域")).visibleBounds
            open();val original=measure(shot("original"),rect())
            assertTrue("original has both blocks",original.red>100&&original.blue>100)
            click("旋转90°");click("左右翻转");val rotated=measure(shot("rotated"),rect())
            assertNotEquals(original.hash,rotated.hash);assertTrue(rotated.red>100&&rotated.blue>100)
            click("框选裁剪")
            // The rotated image is 180:320, not the entire view. Choose a rectangle wholly inside its blue upper half.
            val r=rect();val bh=min(r.height().toFloat(),r.width()*320f/180f);val bw=bh*180f/320f
            val left=r.centerX()-bw/2;val top=r.centerY()-bh/2
            assertTrue(device.swipe((left+bw*.15f).toInt(),(top+bh*.10f).toInt(),(left+bw*.8f).toInt(),(top+bh*.39f).toInt(),15))
            val cropped=measure(shot("cropped"),rect())
            assertTrue("crop must remove the red half: red=${cropped.red} blue=${cropped.blue}",cropped.red==0&&cropped.blue>100)
            click("自由标记");assertTrue(device.swipe(r.centerX()-40,r.centerY()-20,r.centerX()+40,r.centerY()+20,12))
            val marked=measure(shot("cropped-marked"),rect());assertNotEquals(cropped.hash,marked.hash)
            click("撤销");assertEquals(cropped.hash,measure(shot("undo"),rect()).hash)
            click("重做");assertEquals(marked.hash,measure(shot("redo"),rect()).hash)
            click("直线");assertTrue(device.swipe(r.centerX()-60,r.centerY()+35,r.centerX()+60,r.centerY()-35,12))
            val line=measure(shot("line"),rect());assertNotEquals(marked.hash,line.hash)
            val overlay=device.wait(Until.findObject(By.desc("叠加")),5000);assertNotNull(overlay);overlay.click();click("图 2");Thread.sleep(400)
            val over=measure(shot("overlay"),rect());assertNotEquals(line.hash,over.hash)
            click("移右");assertNotEquals(over.hash,measure(shot("overlay-moved"),rect()).hash)
            click("复位");assertEquals(original.hash,measure(shot("reset"),rect()).hash)
            click("关闭")
            open();assertEquals(original.hash,measure(shot("reopened"),rect()).hash)
            click("关闭")
            UiTestSync.finishMatching{it is QuestionReviewActivity&&it.intent.getLongExtra(QuestionReviewActivity.EXTRA_RECORD_ID,-1)==rid}
            DbWrites.flush()
            assertEquals(before,db.getRecord(rid))
            assertEquals(beforeChanges,changeCount());assertEquals(beforeInk,inkCount())
            assertEquals("不是历史原图",db.getQuestion(qid)?.stem)
        }finally{
            UiTestSync.finishMatching{it is QuestionReviewActivity&&it.intent.getLongExtra(QuestionReviewActivity.EXTRA_RECORD_ID,-1)==rid}
            DbWrites.flush()
            if(rid>0)db.deleteRecord(rid)
            w.execSQL("DELETE FROM paper_questions WHERE paper_id=?",arrayOf(pid));w.execSQL("DELETE FROM papers WHERE id=?",arrayOf(pid));w.execSQL("DELETE FROM questions WHERE id=?",arrayOf(qid))
            QBankDb.closeInstance()
        }
    }
    private fun click(label:String){
        val obj=device.wait(Until.findObject(By.text(label)),5000)
        assertNotNull(label,obj);obj.click();device.waitForIdle(1000)
    }
    private data class Measure(val hash:Long,val red:Int,val blue:Int)
    private fun measure(file:File,rect:Rect):Measure{
        val bmp=BitmapFactory.decodeFile(file.absolutePath)!!;val crc=CRC32();var red=0;var blue=0
        for(y in rect.top.coerceAtLeast(0) until min(rect.bottom,bmp.height) step 3)for(x in rect.left.coerceAtLeast(0) until min(rect.right,bmp.width) step 3){
            val p=bmp.getPixel(x,y);val r=Color.red(p);val g=Color.green(p);val b=Color.blue(p)
            crc.update(r);crc.update(g);crc.update(b)
            if(r>220&&g<30&&b<30)red++
            if(b>220&&r<30&&g<30)blue++
        }
        bmp.recycle();return Measure(crc.value,red,blue)
    }
    private fun shot(name:String):File{
        device.waitForIdle(1000);Thread.sleep(200)
        val path=File(dir,"$name.png");assertTrue(device.takeScreenshot(path));assertTrue(path.length()>1000);return path
    }
}
