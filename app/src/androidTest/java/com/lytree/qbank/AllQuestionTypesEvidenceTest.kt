package com.lytree.qbank

import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import com.lytree.qbank.data.db.DbWrites
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseItem
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.QuestionReviewActivity
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Only an isolated .bankqa package with explicit opt-in may create visual fixtures. */
@RunWith(AndroidJUnit4::class)
class AllQuestionTypesEvidenceTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(inst)
    private val base = 9_996_215_000L
    private val dir = File(ctx.getExternalFilesDir(null), "all-types-qa")
    private val options = """[{"key":"A","text":"甲"},{"key":"B","text":"乙"},{"key":"C","text":"丙"},{"key":"D","text":"丁"}]"""
    private data class Sample(val type: QuestionType, val answer: String, val user: String, val options: String? = null, val response: String = "", val material: String = "")

    @Test fun captureEveryDefinedQuestionTypeInExamAndReview() {
        assumeTrue(ctx.packageName.endsWith(".bankqa") && InstrumentationRegistry.getArguments().getString("allTypes") == "true")
        val match = ResponseSpec(kind="match", expectedCount=2,
            lefts=listOf(ResponseItem("l1","左甲"),ResponseItem("l2","左乙")),
            rights=listOf(ResponseItem("r1","右一"),ResponseItem("r2","右二"),ResponseItem("r3","右三")))
        val order = ResponseSpec(kind="order", expectedCount=3, fragments=listOf(ResponseItem("f1","步骤甲"), ResponseItem("f2","步骤乙"),ResponseItem("f3","步骤丙")))
        val samples = listOf(
            Sample(QuestionType.SINGLE,"B","A",options),
            Sample(QuestionType.MULTI,"A,B","A",options),
            Sample(QuestionType.UNCERTAIN,"A,C","C",options),
            Sample(QuestionType.TRUE_FALSE,"A","B","""[{"key":"A","text":"正确"},{"key":"B","text":"错误"}]"""),
            Sample(QuestionType.FILL,"甲||乙","甲||丙",response="""{"version":1,"kind":"blanks","expectedCount":2}"""),
            Sample(QuestionType.SUBJECTIVE,"参考：先说明条件，再给出结论。","个人示例：说明条件。",response="""{"version":1,"kind":"text","inputModes":["text"],"maxChars":100}""",material="合成共享材料：某项目以便捷服务为目标。"),
            Sample(QuestionType.MATCH,"""{"pairs":[{"leftId":"l1","rightId":"r1"},{"leftId":"l2","rightId":"r2"}]}""","""{"pairs":[{"leftId":"l1","rightId":"r2"}]}""",response=match.toJson().toString()),
            Sample(QuestionType.ORDER,"""["f1","f2","f3"]""","""["f2","f1","f3"]""",response=order.toJson().toString())
        )
        assertEquals(QuestionType.entries.toSet(), samples.map { it.type }.toSet())
        val db = QBankDb.get(ctx)
        val prefs = ctx.getSharedPreferences("exam_prefs", Context.MODE_PRIVATE)
        val previous = listOf("multi_browse","review_multi_browse","auto_next","tablet_split_seen").associateWith { prefs.all[it] }
        dir.mkdirs()
        try {
            prefs.edit().putBoolean("multi_browse",false).putBoolean("review_multi_browse",false).putBoolean("auto_next",false).putBoolean("tablet_split_seen",true).commit()
            samples.forEachIndexed { i, sample ->
                val pid=base+i; val qid=base+100+i; val label="合成题型 · ${sample.type.label}"
                val now=System.currentTimeMillis()
                val w=db.writableDatabase
                w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,?,?,0,'exam','GENERAL')",arrayOf(pid,label,now))
                w.execSQL("INSERT INTO questions(id,type,stem,material,options,answer,analysis,score,response_json) VALUES(?,?,?,?,?,?,?,?,?)", arrayOf(qid,sample.type.code,label+"：请按题型完成示例。",sample.material,sample.options,sample.answer,"合成解析：展示本题的答案与解题说明。",2,sample.response))
                w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,0)",arrayOf(pid,qid))
                inst.startActivitySync(Intent(ctx,ExamActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(ExamActivity.EXTRA_PAPER_ID,pid).putExtra(ExamActivity.EXTRA_NEW_SESSION,true))
                val exam=UiTestSync.awaitActivity(ExamActivity::class.java,"${sample.type.code} exam") { it.intent.getLongExtra(ExamActivity.EXTRA_PAPER_ID,-1)==pid }
                UiTestSync.await("exam loaded ${sample.type.code}") { UiTestSync.main { exam.findViewById<androidx.viewpager2.widget.ViewPager2>(R.id.pager).adapter?.itemCount ?: 0 } > 0 }
                shot("${sample.type.code}-exam")
                UiTestSync.finishMatching { it is ExamActivity && it.intent.getLongExtra(ExamActivity.EXTRA_PAPER_ID,-1)==pid }
                DbWrites.flush()
                val q=db.getQuestion(qid)!!
                assertEquals(sample.type,q.type)
                val result=AnswerResult(question=q,userAnswer=sample.user,earned=0.0,full=2.0,correct=false,partial=false)
                val rid=db.insertRecord(ExamRecord(paperId=pid,paperName=label,mode="exam",startedAt=now-60000,submittedAt=now,durationSec=60,totalCount=1,answeredCount=1,correctCount=0,score=0.0,fullScore=2.0),listOf(result))
                inst.startActivitySync(Intent(ctx,QuestionReviewActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(QuestionReviewActivity.EXTRA_RECORD_ID,rid))
                val rev=UiTestSync.awaitActivity(QuestionReviewActivity::class.java,"${sample.type.code} review") { it.intent.getLongExtra(QuestionReviewActivity.EXTRA_RECORD_ID,-1)==rid }
                UiTestSync.await("review loaded ${sample.type.code}") { UiTestSync.main { rev.findViewById<androidx.viewpager2.widget.ViewPager2>(R.id.pager).adapter?.itemCount ?: 0 } > 0 }
                shot("${sample.type.code}-review")
                UiTestSync.finishMatching { it is QuestionReviewActivity && it.intent.getLongExtra(QuestionReviewActivity.EXTRA_RECORD_ID,-1)==rid }
                DbWrites.flush()
            }
        } finally {
            UiTestSync.finishMatching { it is ExamActivity || it is QuestionReviewActivity }
            DbWrites.flush()
            val w=db.writableDatabase
            samples.indices.forEach { i ->
                val pid=base+i; val qid=base+100+i
                val ids=w.rawQuery("SELECT id FROM records WHERE paper_id=?",arrayOf(pid.toString())).use { c->generateSequence { if(c.moveToNext()) c.getLong(0) else null }.toList() }
                ids.forEach { db.deleteRecord(it) }
                w.execSQL("DELETE FROM exam_progress WHERE paper_id=?",arrayOf(pid))
                w.execSQL("DELETE FROM paper_questions WHERE paper_id=?",arrayOf(pid))
                w.execSQL("DELETE FROM papers WHERE id=?",arrayOf(pid))
                w.execSQL("DELETE FROM questions WHERE id=?",arrayOf(qid))
            }
            val editor=prefs.edit();previous.forEach { (k,v)-> if(v is Boolean) editor.putBoolean(k,v) else editor.remove(k) };editor.commit()
            QBankDb.closeInstance()
        }
        assertEquals(16,dir.listFiles()?.count { it.extension=="png" && samples.any { s->it.name.startsWith(s.type.code+"-") } })
    }
    private fun shot(name:String){ device.waitForIdle(1000);Thread.sleep(500);assertTrue("capture $name",device.takeScreenshot(File(dir,"$name.png"))) }
}