package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.widget.EditText
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import com.lytree.qbank.data.ai.AiSuggestion
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.engine.Judge
import com.lytree.qbank.ui.GradingActivity
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class HolisticGradingUiTest {
    @Test fun noReferenceWholeScorePreviewAndManualConfirmation() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val inst = InstrumentationRegistry.getInstrumentation()
        assumeTrue(ctx.packageName.endsWith(".bankqa") && InstrumentationRegistry.getArguments().getString("holistic") == "true")
        val pid = 9_996_282_011L
        val qid = pid + 1
        val db = QBankDb.get(ctx)
        val w = db.writableDatabase
        val now = System.currentTimeMillis()
        var rid = 0L
        try {
            w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,?,?,0,'exam','GENERAL')",
                arrayOf(pid,"合成主观题整体批改 QA",now))
            w.execSQL("INSERT INTO questions(id,type,stem,answer,score) VALUES(?,'subjective','说明改进公共服务的方向。','',20)", arrayOf(qid))
            w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,0)",arrayOf(pid,qid))
            val question = db.getQuestion(qid)!!
            val judged = Judge.judge(question, "提升公共服务效率。")
            assertTrue(judged.pendingReview)
            assertFalse(judged.pending)
            rid = db.insertRecord(ExamRecord(paperId=pid,paperName="合成主观题整体批改 QA",mode="exam",
                startedAt=now-60_000,submittedAt=now,durationSec=60,totalCount=1,answeredCount=1,
                correctCount=0,score=0.0,fullScore=20.0,status=QBankDb.STATUS_DONE),listOf(judged))
            val pending = db.getRecord(rid)!!.results.single()
            val raw = JSONObject().put("schemaVersion",3).put("kind","holistic").put("reportMode","simple")
                .put("suggestedScore",16).put("fullScore",20).put("reason","合成模型建议：方向明确")
                .put("model","mock-local").put("advisoryOnly",true).put("requestedAt",now).put("respondedAt",now)
                .put("answerFingerprint",AiSuggestion.answerFingerprint(pending.userAnswer)).toString()
            assertTrue(db.saveAiSuggestion(rid,qid,raw,now,pending.answerRev))
            assertEquals(0.0,db.getRecord(rid)!!.score,0.0)
            inst.startActivitySync(GradingActivity.intent(ctx,rid).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            val recordId = rid
            val activity = UiTestSync.awaitActivity(GradingActivity::class.java,"holistic grading") {
                it.intent.getLongExtra(GradingActivity.EXTRA_RECORD_ID,-1)==recordId
            }
            UiTestSync.await("whole suggestion visible") {
                UiTestSync.main { activity.findViewById<TextView>(R.id.tvAiSuggestion).text.toString().contains("16/20") }
            }
            assertTrue(UiTestSync.main { activity.findViewById<TextView>(R.id.tvAiSuggestion).text.toString().contains("简洁") })
            assertTrue(UiTestSync.main { activity.findViewById<TextView>(R.id.tvReference).text.toString().contains("未提供参考答案") })
            val evidence = File(ctx.getExternalFilesDir(null),"holistic-ui").apply { mkdirs() }
            UiDevice.getInstance(inst).takeScreenshot(File(evidence,"suggestion.png"))
            UiTestSync.main { activity.findViewById<android.view.View>(R.id.btnApplyAi).performClick() }
            assertEquals("16",UiTestSync.main { activity.findViewById<EditText>(R.id.editScore).text.toString() })
            assertEquals(0.0,db.getRecord(rid)!!.score,0.0)
            UiTestSync.main {
                activity.findViewById<EditText>(R.id.editScore).setText("18")
                activity.findViewById<android.view.View>(R.id.btnSaveNext).performClick()
            }
            UiTestSync.await("manual confirmation recorded") {
                db.getRecord(recordId)?.results?.singleOrNull()?.selfEarned == 18.0
            }
            val confirmed = db.getRecord(rid)!!
            assertEquals(18.0,confirmed.score,0.0)
            assertEquals(raw,confirmed.results.single().aiSuggestionJson)
            assertFalse(confirmed.results.single().pendingReview)
            assertNotNull(db.getRecord(rid))
        } finally {
            UiTestSync.finishMatching { it is GradingActivity && it.intent.getLongExtra(GradingActivity.EXTRA_RECORD_ID,-1)==rid }
            if (rid > 0) db.deleteRecord(rid)
            w.execSQL("DELETE FROM paper_questions WHERE paper_id=?",arrayOf(pid))
            w.execSQL("DELETE FROM papers WHERE id=?",arrayOf(pid))
            w.execSQL("DELETE FROM questions WHERE id=?",arrayOf(qid))
        }
    }
}
