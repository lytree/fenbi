package com.lytree.qbank.ui.calculation

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 基础计算历史记录（docs/18 §5.1）。
 *
 * 与小程序一致：整串 JSON 存在本地，累计题数或记录条数达到 1500 时裁剪——
 * 首次触发先摘掉最旧 3 条的逐题明细，之后每第 10 次保存按题数从旧到新裁。
 */
class CalculationHistoryStore(private val context: Context) {
    private fun studyStore() = com.lytree.qbank.data.db.StudyStore(
        com.lytree.qbank.data.db.QBankDb.get(context).writableDatabase)
    private fun owner() = com.lytree.qbank.data.db.StudyStore.currentOwner(context)

    fun load(): List<BasicSessionRecord> {
        val legacy = loadLegacy().map { it.copy(mode = "旧版历史 · 未认领") }
        val current = studyStore().rows(owner()).mapNotNull {
            runCatching { StudyCalculationCodec.decode(context, it) }.getOrNull()
        }
        return legacy + current
    }

    internal data class LegacyPreview(val entry:LegacyCalculationImport.Entry,val claimed:Boolean)
    internal data class ImportReport(val added:Int,val skipped:Int,val failed:Int)

    internal fun replayRoots()=CalculationReplay.roots(studyStore().rows(owner()))

    private fun installation():String=synchronized(CalculationHistoryStore::class.java) {
        val p=context.getSharedPreferences("study_install",Context.MODE_PRIVATE)
        p.getString("id",null) ?: java.util.UUID.randomUUID().toString().also { check(p.edit().putString("id",it).commit()) }
    }
    internal fun previewLegacy():List<LegacyPreview> {
        val raw=prefs.getString(KEY_RECORDS,null) ?: return emptyList()
        val store=studyStore()
        return LegacyCalculationImport.scan(raw,installation()).map{LegacyPreview(it,it.sourceKey.isNotBlank() && store.legacyClaimOwner(it.sourceKey)!=null)}
    }
    internal fun claimLegacy(expectedOwner:com.lytree.qbank.data.db.StudyStore.Owner,selected:Set<String>,keepImporting:()->Boolean={true}):ImportReport {
        val verified=previewLegacy()
        val store=studyStore()
        var added=0;var skipped=0;var failed=0
        for(preview in verified.filter{it.entry.sourceKey in selected}) {
            if(!keepImporting() || owner()!=expectedOwner){failed++;continue}
            val e=preview.entry
            if(preview.claimed||e.payload==null){skipped++;continue}
            try{if(store.claimLegacy(expectedOwner,e.sourceKey,e.gid,e.payload))added++ else skipped++}catch(_:Exception){failed++}
        }
        com.lytree.qbank.data.cloud.StudySyncCoordinator.request(context)
        return ImportReport(added,skipped,failed)
    }
    internal fun currentOwner()=owner()
    fun statusText(): String {
        val legacy = previewLegacy()
        return com.lytree.qbank.data.cloud.StudySyncCoordinator.display(context) +
            if(legacy.isEmpty()) "" else " · 旧版 ${legacy.count{!it.claimed}} 场待处理，${legacy.count{it.claimed}} 场已认领"
    }

    fun hasLegacy(): Boolean = prefs.getString(KEY_RECORDS,null)?.let { it.isNotBlank() && it!="[]" }?:false

    fun deleteSession(gid: String): Boolean {
        val result = studyStore().requestDelete(owner(), gid, System.currentTimeMillis())
        if (result) com.lytree.qbank.data.cloud.StudySyncCoordinator.request(context)
        return result
    }


    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun loadLegacy(): List<BasicSessionRecord> {
        val raw = prefs.getString(KEY_RECORDS, null) ?: return emptyList()
        return runCatching {
            val array = JSONArray(raw)
            buildList {
                for (i in 0 until array.length()) {
                    parseRecord(array.optJSONObject(i) ?: continue)?.let { add(it) }
                }
            }
        }.getOrDefault(emptyList())
    }

    fun clear() {
        prefs.edit()
            .remove(KEY_RECORDS)
            .putInt(KEY_SAVE_COUNT, 0)
            .putBoolean(KEY_TRIMMED_ONCE, false)
            .apply()
    }

    /** 追加一条记录并按口径裁剪 */
    fun append(record: BasicSessionRecord) {
        val list = loadLegacy().toMutableList()
        list.add(record)

        var saveCount = prefs.getInt(KEY_SAVE_COUNT, 0) + 1
        var trimmedOnce = prefs.getBoolean(KEY_TRIMMED_ONCE, false)

        val totalQuestions = list.sumOf { it.answered }
        if (totalQuestions >= LIMIT || list.size >= LIMIT) {
            if (!trimmedOnce) {
                // 首次触发：最旧 3 条只留汇总
                for (i in 0 until minOf(3, list.size)) {
                    if (list[i].answers.isNotEmpty()) list[i] = list[i].copy(answers = emptyList())
                }
                trimmedOnce = true
            }
        }

        if (saveCount % TRIM_EVERY == 0) {
            var sum = list.sumOf { it.answered }
            while (sum > LIMIT && list.size > 1) {
                sum -= list.first().answered
                list.removeAt(0)
            }
        }

        while (list.size > LIMIT) list.removeAt(0)

        val array = JSONArray()
        list.forEach { array.put(writeRecord(it)) }
        prefs.edit()
            .putString(KEY_RECORDS, array.toString())
            .putInt(KEY_SAVE_COUNT, saveCount)
            .putBoolean(KEY_TRIMMED_ONCE, trimmedOnce)
            .apply()
    }

    // ---------------------------------------------------------------- JSON

    private fun writeRecord(record: BasicSessionRecord): JSONObject = JSONObject().apply {
        put("date", record.finishedAt)
        put("accuracy", record.accuracy)
        put("tishu", record.answered)
        put("duishu", record.correct)
        put("timeTaken", record.timeSeconds)
        put("tixing", record.title)
        put("evaluation", record.evaluation.name)
        put("tihao", record.kind.name)
        put("mode", record.mode)
        put("questions", JSONArray().apply {
            record.answers.forEach { answer ->
                put(JSONObject().apply {
                    put("question", answer.question.display)
                    put("userAnswer", answer.userAnswer)
                    put("correctAnswer", CalculationJudge.format(
                        answer.question.correctValue,
                        answer.question.decimals
                    ))
                    put("isCorrect", answer.isCorrect)
                    put("tihao", answer.question.kind.name)
                    put("questionTime", answer.durationMs)
                    put("correctValue", answer.question.correctValue)
                    put("decimals", answer.question.decimals)
                    put("percentInput", answer.question.percentInput)
                })
            }
        })
    }

    private fun parseRecord(json: JSONObject): BasicSessionRecord? = runCatching {
        val kind = enumValueOf<CalculationKind>(
            json.optString("tihao", CalculationKind.TWO_DIGIT_ADD_SUB.name)
        )
        val answers = mutableListOf<BasicAnswerRecord>()
        val questions = json.optJSONArray("questions") ?: JSONArray()
        for (i in 0 until questions.length()) {
            val item = questions.optJSONObject(i) ?: continue
            val answerKind = enumValueOf<CalculationKind>(
                item.optString("tihao", kind.name)
            )
            val question = BasicQuestion(
                id = "$i",
                kind = answerKind,
                display = item.optString("question"),
                title = "",
                correctValue = item.optDouble("correctValue", 0.0),
                decimals = item.optInt("decimals", 2),
                percentInput = item.optBoolean("percentInput", false),
                tolerance = CalcTolerance.Exact,
                targets = null
            )
            answers.add(
                BasicAnswerRecord(
                    question = question,
                    userAnswer = item.optString("userAnswer"),
                    isCorrect = item.optBoolean("isCorrect", false),
                    durationMs = item.optLong("questionTime", 0L),
                    skipped = item.has("userAnswer") && (item.isNull("userAnswer") || item.optString("userAnswer").isBlank()),
                    durationKnown = item.opt("questionTime") is Number,
                    correctKnown = item.opt("isCorrect") is Boolean,
                    correctDisplay = item.optString("correctAnswer").ifBlank { "未知" },
                    targetMs = if(item.isNull("targetMs"))null else item.optLong("targetMs")
                )
            )
        }

        BasicSessionRecord(
            finishedAt = json.optString("date"),
            kind = kind,
            title = json.optString("tixing"),
            answered = json.optInt("tishu", answers.size),
            correct = json.optInt("duishu", answers.count { it.isCorrect }),
            accuracy = json.optInt("accuracy", 0),
            timeSeconds = json.optLong("timeTaken", 0L),
            evaluation = runCatching {
                enumValueOf<Evaluation>(json.optString("evaluation", Evaluation.KEEP_GOING.name))
            }.getOrDefault(Evaluation.KEEP_GOING),
            mode = json.optString("mode"),
            answers = answers
        )
    }.getOrNull()

    companion object {
        private const val PREFS_NAME = "calc_history"
        private const val KEY_RECORDS = "quiz_histories"
        private const val KEY_SAVE_COUNT = "save_count"
        private const val KEY_TRIMMED_ONCE = "trimmed_once"
        private const val LIMIT = 1500
        private const val TRIM_EVERY = 10

        fun nowText(): String =
            SimpleDateFormat("yyyy-M-d H:m:s", Locale.getDefault()).format(Date())
    }
}
