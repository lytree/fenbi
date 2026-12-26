package com.lytree.qbank.ui.calculation

import android.content.Context
import com.lytree.qbank.data.cloud.StudyContract
import com.lytree.qbank.data.db.StudyStore
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import kotlin.math.roundToLong

/** Both new Android sessions and remote Web sessions display their frozen answers; legacy data is never claimed automatically. */
object StudyCalculationCodec {
    private fun kindKey(kind: CalculationKind) = kind.name.lowercase(Locale.ROOT).replace('_','-')
    private fun parseKind(value: String) = runCatching {
        enumValueOf<CalculationKind>(value.uppercase(Locale.ROOT).replace('-','_'))
    }.getOrDefault(CalculationKind.CUSTOM_STANDARD)

    fun encode(gid: String, finishedAt: Long, kind: CalculationKind, title: String, mode: String,
               answers: List<BasicAnswerRecord>): JSONObject =
        JSONObject().put("schemaVersion",1).put("finishedAt",finishedAt).put("kind",kindKey(kind))
            .put("mode",mode).put("ruleVersion",StudyContract.RULE_VERSION).put("sourceGid",JSONObject.NULL)
            .put("items",JSONArray().apply {
                answers.forEachIndexed { i, a ->
                    val q=a.question
                    val tolerance=when(val t=q.tolerance) {
                        CalcTolerance.Exact -> JSONObject().put("kind","exact")
                        is CalcTolerance.Percent -> JSONObject().put("kind","percent").put("ratio",t.ratio)
                    }
                    val targets=q.targets?.let { JSONObject().put("pass",it.pass).put("good",it.good).put("excellent",it.excellent) }
                    val params=JSONObject().put("kind",kindKey(q.kind)).put("title",q.title.ifBlank { title })
                        .put("correctValue",q.correctValue).put("decimals",q.decimals).put("percentInput",q.percentInput)
                        .put("correctAnswer",a.correctDisplay ?: CalculationJudge.correctText(q)).put("tolerance",tolerance)
                        .put("targets",targets ?: JSONObject.NULL)
                    put(JSONObject().put("itemId",UUID.nameUUIDFromBytes("$gid:$i".toByteArray(Charsets.UTF_8)).toString())
                        .put("prompt",q.display).put("parameters",params)
                        .put("input",if(a.skipped) JSONObject.NULL else a.userAnswer)
                        .put("correct",if(a.skipped || !a.correctKnown) JSONObject.NULL else a.isCorrect)
                        .put("durationMs",if(a.durationKnown) a.durationMs.coerceAtLeast(0) else JSONObject.NULL).put("targetMs",q.targets?.pass?.times(1000)?.roundToLong() ?: JSONObject.NULL)
                        .put("originItemId",JSONObject.NULL))
                }
            })

    fun decode(context: Context, row: StudyStore.Row): BasicSessionRecord {
        val payload=row.payload
        require(StudyContract.validPayload(payload) && !row.deleted && !payload.has("deletedAt"))
        val kind=parseKind(payload.getString("kind"))
        val items=payload.getJSONArray("items")
        val answers=buildList {
            for(i in 0 until items.length()) {
                val item=items.getJSONObject(i)
                val p=item.getJSONObject("parameters")
                val answerKind=parseKind(p.optString("kind",payload.getString("kind")))
                val targets=p.optJSONObject("targets")?.let { TimeTargets(it.getDouble("pass"),it.getDouble("good"),it.getDouble("excellent")) }
                val t=p.getJSONObject("tolerance")
                val q=BasicQuestion(item.getString("itemId"),answerKind,item.getString("prompt"),p.optString("title"),
                    p.getDouble("correctValue"),p.getInt("decimals"),p.getBoolean("percentInput"),
                    if(t.optString("kind")=="percent") CalcTolerance.Percent(t.getDouble("ratio")) else CalcTolerance.Exact,targets)
                add(BasicAnswerRecord(q,if(item.isNull("input")) context.getString(com.lytree.qbank.R.string.calc_unanswered)
                    else item.getString("input"),item.optBoolean("correct"),item.optLong("durationMs",0L),item.isNull("input"),
                    !item.isNull("durationMs"),!item.isNull("correct"),
                    p.optString("correctAnswer").takeIf { p.has("correctAnswer") }))
            }
        }
        val title=answers.firstOrNull()?.question?.title.orEmpty().ifBlank { context.getString(kind.titleRes) }
        val answered=answers.count { !it.skipped }
        val graded=answers.count { !it.skipped && it.correctKnown }
        val correct=answers.count { !it.skipped && it.correctKnown && it.isCorrect }
        val totalMs=answers.filter { it.durationKnown }.sumOf { it.durationMs }
        val total=totalMs/1000
        val durationKnown=answers.all { it.durationKnown }
        val targets=answers.firstOrNull()?.question?.targets
        val gradeAvailable=durationKnown && answered==answers.size && graded==answered && targets!=null
        val evaluation=when {
            !gradeAvailable || answered==0 || correct<answered || targets==null -> Evaluation.KEEP_GOING
            totalMs<=targets.excellent*1000*answered -> Evaluation.EXCELLENT
            totalMs<=targets.good*1000*answered -> Evaluation.GOOD
            totalMs<=targets.pass*1000*answered -> Evaluation.PASS
            else -> Evaluation.KEEP_GOING
        }
        val mode=when(row.state) {
            "synced" -> "已同步"
            "local-only" -> "仅本机"
            "conflict","rejected" -> "同步待处理"
            else -> "待同步"
        }
        return BasicSessionRecord(SimpleDateFormat("yyyy-M-d H:m:s",Locale.getDefault()).format(Date(payload.getLong("finishedAt"))),
            kind,title,answered,correct,if(graded==0) 0 else Math.round(correct*100.0/graded).toInt(),
            total,evaluation,mode,answers,row.gid,row.state,graded>0,durationKnown,gradeAvailable)
    }
}
