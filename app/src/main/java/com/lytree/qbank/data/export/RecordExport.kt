package com.lytree.qbank.data.export

import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.SessionHeader
import com.lytree.qbank.data.model.SessionItem
import com.lytree.qbank.engine.ScoreBreakdown
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * 单条作答记录的导出（docs/21 第 10 节、spec 10.3）。
 *
 * 导出只描述**交卷时**的这场会话：模板/来源/设置、题目顺序、逐题结果、暂计与最终分、
 * 待评与缺答案状态。不导出 API Key、设备令牌、鉴权头，也不按当前原卷重新判分。
 *
 * 输出是纯函数，界面负责把结果写到文件并走系统分享；测试直接用同一入口回读。
 */
object RecordExport {

    const val FORMAT = "qbank-record-export"
    const val FORMAT_VERSION = "1"

    /** 一条记录及它的会话头 / 题集快照；旧记录后两者可能为 null / 空。 */
    data class Bundle(
        val record: ExamRecord,
        val header: SessionHeader?,
        val items: List<SessionItem>,
    )

    /** 一道题在导出里的位置与结果；[position] 优先取会话快照，旧记录退回结果顺序。 */
    data class Row(val position: Int, val result: AnswerResult)

    /**
     * 按会话题集排序逐题结果。
     *
     * `session_items` 是开考时固化的顺序，历史记录即使原卷改序也应按它导出；
     * 没有快照的旧记录保持 `getRecord` 的原有顺序。快照里找不到结果的题跳过（题目已被删），
     * 有结果但不在快照里的题追加到末尾，避免丢答案。
     */
    fun rows(bundle: Bundle): List<Row> {
        val byQuestion = bundle.record.results.associateBy { it.question.id }
        val used = HashSet<Long>()
        val out = ArrayList<Row>(bundle.record.results.size)
        bundle.items.sortedWith(compareBy({ it.position }, { it.id })).forEach { item ->
            val result = byQuestion[item.questionId] ?: return@forEach
            used.add(item.questionId)
            out.add(Row(item.position, result))
        }
        bundle.record.results.forEachIndexed { index, result ->
            if (used.add(result.question.id)) out.add(Row(bundle.items.size + index, result))
        }
        return out
    }

    fun buildJson(bundle: Bundle, exportedAt: Long = System.currentTimeMillis()): JSONObject {
        val record = bundle.record
        val header = bundle.header
        val breakdown = ScoreBreakdown.from(record)
        val rows = rows(bundle)

        val questions = JSONArray()
        rows.forEach { row ->
            questions.put(questionJson(row, record))
        }

        return JSONObject().apply {
            put("format", FORMAT)
            put("formatVersion", FORMAT_VERSION)
            put("exportedAt", exportedAt)
            put("record", JSONObject().apply {
                put("id", record.id)
                put("name", record.name)
                put("paperName", record.paperName)
                put("status", record.status)
                put("mode", record.mode)
                put("sessionMode", header?.sessionMode ?: record.sessionMode)
                put("sourceType", header?.sourceType ?: record.sourceType)
                put("sourceKey", header?.sourceKey ?: "")
                put("preset", header?.preset ?: record.preset)
                put("gradingStatus", header?.gradingStatus ?: record.gradingStatus)
                put("clientSessionId", header?.clientSessionId ?: "")
                put("scope", record.scope)
                put("startedAt", record.startedAt)
                put("submittedAt", record.submittedAt)
                put("durationSec", record.durationSec)
                put("totalCount", record.totalCount)
                put("answeredCount", record.answeredCount)
                put("correctCount", record.correctCount)
                put("partialCount", record.partialCount)
                put("score", record.score)
                // 暂计 = 客观分 + 已确认主观分；待评主观题按 0 暂计，报告里必须与最终分分开。
                put("provisionalScore", breakdown.provisionalTotal)
                put("finalScore", if (breakdown.pendingReviewCount == 0 && record.pendingCount == 0) {
                    record.score
                } else {
                    JSONObject.NULL
                })
                put("fullScore", record.fullScore)
                put("confirmedFull", breakdown.confirmedFull)
                put("allFull", breakdown.allFull)
                put("pendingReviewCount", breakdown.pendingReviewCount)
                put("pendingKeyCount", breakdown.pendingKeyCount)
                put("settings", jsonOrEmpty(header?.settingsJson))
                put("selection", jsonOrEmpty(header?.selectionJson))
                put("contentFingerprint", header?.contentFingerprint ?: "")
                put("lastPosition", header?.lastPosition ?: 0)
                put("paperKindSnapshot", header?.paperKindSnapshot ?: "")
                put("profileSnapshot", header?.profileSnapshot ?: "")
            })
            put("questions", questions)
        }
    }

    private fun questionJson(row: Row, record: ExamRecord): JSONObject {
        val result = row.result
        val q = result.question
        return JSONObject().apply {
            put("position", row.position)
            put("questionId", q.id)
            put("questionGid", q.gid)
            put("type", q.type.code)
            put("subject", q.subject)
            put("stem", q.stem)
            put("userAnswer", result.userAnswer)
            put("status", result.status)
            put("correct", result.correct)
            put("partial", result.partial)
            put("pending", result.pending)
            put("pendingReview", result.pendingReview)
            put("reviewStatus", result.reviewStatus ?: "")
            put("earned", result.effectiveEarned)
            put("selfEarned", result.selfEarned ?: JSONObject.NULL)
            put("full", result.full)
            put("marked", record.marked.contains(q.id))
            put("answerState", result.answerState?.toEnvelopeJson() ?: JSONObject.NULL)
        }
    }

    fun buildCsv(bundle: Bundle, exportedAt: Long = System.currentTimeMillis()): String {
        val record = bundle.record
        val header = bundle.header
        val breakdown = ScoreBreakdown.from(record)
        val score = record.score
        val finalScore = if (breakdown.pendingReviewCount == 0 && record.pendingCount == 0) {
            fmt(score)
        } else {
            ""
        }
        val settings = header?.settingsJson ?: "{}"
        val selection = header?.selectionJson ?: "{}"
        val sb = StringBuilder()
        sb.append(CSV_HEADER).append("\r\n")
        rows(bundle).forEach { row ->
            val r = row.result
            val q = r.question
            sb.append(
                listOf(
                    record.name,
                    record.paperName,
                    record.status,
                    record.mode,
                    header?.sessionMode ?: record.sessionMode,
                    header?.sourceType ?: record.sourceType,
                    header?.preset ?: record.preset,
                    header?.gradingStatus ?: record.gradingStatus,
                    header?.paperKindSnapshot ?: "",
                    header?.profileSnapshot ?: "",
                    header?.clientSessionId ?: "",
                    record.startedAt.toString(),
                    record.submittedAt.toString(),
                    record.durationSec.toString(),
                    fmt(score),
                    fmt(breakdown.provisionalTotal),
                    finalScore,
                    fmt(record.fullScore),
                    settings,
                    selection,
                    header?.contentFingerprint ?: "",
                    row.position.toString(),
                    q.gid,
                    q.type.code,
                    q.subject,
                    r.userAnswer,
                    r.status,
                    r.correct.toString(),
                    r.partial.toString(),
                    r.pending.toString(),
                    r.pendingReview.toString(),
                    r.reviewStatus ?: "",
                    fmt(r.effectiveEarned),
                    r.selfEarned?.let { fmt(it) } ?: "",
                    fmt(r.full),
                    if (record.marked.contains(q.id)) "1" else "0",
                ).joinToString(",") { csvCell(it) }
            ).append("\r\n")
        }
        return sb.toString()
    }

    /** 文件名只保留字母数字与中文，避免分享时被路径分隔符截断。 */
    fun fileBaseName(record: ExamRecord, exportedAt: Long): String {
        val title = (record.paperName.ifBlank { record.name }).ifBlank { "记录" }
        val safe = title.replace(Regex("""[\\/:*?"<>|\s]+"""), "_").trim('_')
        return "记录_${safe.ifBlank { "导出" }}_${record.id}_$exportedAt"
    }

    private fun jsonOrEmpty(raw: String?): Any {
        val text = raw?.trim().orEmpty()
        if (text.isEmpty()) return JSONObject()
        return runCatching { JSONObject(text) }.getOrElse { org.json.JSONTokener(text).nextValue() }
    }

    private fun fmt(value: Double): String =
        if (value % 1.0 == 0.0) value.toLong().toString()
        else String.format(Locale.US, "%.2f", value)

    /** RFC 4180：含逗号、引号、换行时用双引号包住，内部引号翻倍。 */
    fun csvCell(value: String): String {
        val needsQuote = value.any { it == ',' || it == '"' || it == '\r' || it == '\n' }
        return if (needsQuote) "\"" + value.replace("\"", "\"\"") + "\"" else value
    }

    private const val CSV_HEADER =
        "recordName,paperName,recordStatus,mode,sessionMode,sourceType,preset,gradingStatus," +
            "paperKindSnapshot,profileSnapshot,clientSessionId,startedAt,submittedAt,durationSec," +
            "score,provisionalScore,finalScore," +
            "fullScore,settingsJson,selectionJson,contentFingerprint,position,questionGid,questionType," +
            "subject,userAnswer,answerStatus,correct,partial,pending,pendingReview,reviewStatus," +
            "earned,selfEarned,full,marked"
}
