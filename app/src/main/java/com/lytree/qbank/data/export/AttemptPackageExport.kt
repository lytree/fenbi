package com.lytree.qbank.data.export

import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.SessionHeader
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/**
 * attempt-package/v1 的纯 Kotlin 构建器。
 *
 * 不负责上传、ZIP 图片或 SAF；调用方提供已经按会话题集排好序的行。
 * 未上传过的本地记录使用稳定的本地 submissionId，重复导出同一场记录不会换 ID。
 */
object AttemptPackageExport {
    const val SCHEMA_VERSION = 1
    const val PACKAGE_TYPE = "attempt-package"
    const val SNAPSHOT_BASIS_CURRENT = "current_database"

    data class DraftRow(
        val question: Question,
        val userAnswer: String,
        val answerState: AnswerState? = null,
        val marked: Boolean = false,
        val spentSec: Int = 0,
        val updatedAt: Long = 0L,
    )

    data class Row(
        val position: Int,
        val question: Question,
        val result: AnswerResult? = null,
        val draft: DraftRow? = null,
        val marked: Boolean = false,
        val spentSec: Int = 0,
    )

    data class Bundle(
        val record: ExamRecord,
        val header: SessionHeader?,
        val paperGid: String,
        val rows: List<Row>,
        val submissionId: String = "",
        val producerVersion: String = "1.0.4",
        val markedQuestionGids: List<String> = emptyList(),
        /** false 表示旧记录只有当前题，没有可信的交卷时冻结题干。 */
        val historicalSnapshots: Boolean = false,
    )

    fun stableSubmissionId(record: ExamRecord, header: SessionHeader?): String {
        val session = header?.clientSessionId?.trim().orEmpty()
        if (session.isNotEmpty()) return session.take(160)
        val gid = recordGid(record)
        if (gid.isNotEmpty()) return "record:$gid".take(160)
        return "local-record-${record.id}"
    }

    /** 服务端要求 recordGid 匹配 ID 字符集；本地 UUID 同样满足。 */
    fun recordGid(record: ExamRecord): String = record.gid.ifBlank { "local-record-${record.id}" }

    /** 在 IO 线程装配：补齐稳定 gid，合并正式结果、草稿、题集顺序与每题用时。 */
    fun fromDatabase(db: QBankDb, recordId: Long): Bundle? {
        val record = db.getRecord(recordId) ?: return null
        val header = db.sessionHeader(recordId)
        val items = db.listSessionItems(recordId)
        val drafts = db.loadDraftAnswers(recordId).associateBy { it.questionId }
        val times = db.getQuestionTimes(recordId)
        val resultByQuestion = record.results.associateBy { it.question.id }
        val orderedIds = LinkedHashSet<Long>()
        items.sortedWith(compareBy({ it.position }, { it.id })).forEach { orderedIds.add(it.questionId) }
        resultByQuestion.keys.forEach(orderedIds::add)
        drafts.keys.forEach(orderedIds::add)
        if (orderedIds.isEmpty()) return Bundle(
            record = record, header = header,
            paperGid = if (record.paperId > 0) db.ensureGid("paper", record.paperId) else "",
            rows = emptyList(),
        )

        val questions = db.getQuestionsInOrder(orderedIds.toList()).associateBy { it.id }
        db.ensureGid("record", recordId)
        val rows = orderedIds.mapIndexedNotNull { index, qid ->
            val question = questions[qid] ?: return@mapIndexedNotNull null
            db.ensureGid("question", qid)
            val withGid = question.copy(gid = db.gidOf("question", qid).orEmpty())
            val result = resultByQuestion[qid]?.let {
                it.copy(question = withGid)
            }
            val draftRow = drafts[qid]
            val state = draftRow?.answerJson?.takeIf { it.isNotBlank() }?.let { raw ->
                AnswerState.fromEnvelopeJson(raw, qid) ?: runCatching {
                    val json = JSONObject(raw)
                    AnswerState.fromEnvelopeJson(json.toString(), qid)
                }.getOrNull()
            }
            val draft = draftRow?.let {
                DraftRow(
                    question = withGid,
                    userAnswer = it.userAnswer,
                    answerState = state ?: AnswerState.text(qid, it.userAnswer),
                    marked = it.marked,
                    spentSec = it.spentSec,
                    updatedAt = it.clientUpdatedAt,
                )
            } ?: if (!record.isDone && result == null) {
                DraftRow(question = withGid, userAnswer = "")
            } else {
                null
            }
            Row(
                position = items.firstOrNull { it.questionId == qid }?.position ?: index,
                question = withGid,
                result = result,
                draft = draft,
                marked = record.marked.contains(qid) || draftRow?.marked == true,
                spentSec = times[qid] ?: draftRow?.spentSec ?: 0,
            )
        }
        val markedGids = record.marked.mapNotNull { qid ->
            if (qid in questions.keys) db.ensureGid("question", qid) else null
        }
        return Bundle(
            record = record.copy(gid = db.gidOf("record", recordId).orEmpty()),
            header = header,
            paperGid = if (record.paperId > 0) db.ensureGid("paper", record.paperId) else "",
            rows = rows,
            markedQuestionGids = markedGids,
            historicalSnapshots = false,
        )
    }

    fun buildJson(
        bundle: Bundle,
        exportedAt: Long = System.currentTimeMillis(),
    ): JSONObject {
        require(bundle.rows.isNotEmpty()) { "作答包至少需要一道题" }
        val record = bundle.record
        val header = bundle.header
        val submissionId = bundle.submissionId.ifBlank {
            stableSubmissionId(record, header)
        }
        val answerArray = JSONArray()
        val snapshots = JSONArray()
        val seenQuestions = HashSet<String>()
        val seenPositions = HashSet<Int>()

        bundle.rows.sortedWith(compareBy({ it.position }, { it.question.id })).forEach { row ->
            val q = row.question
            val gid = q.gid.trim()
            require(gid.isNotEmpty()) { "题目 ${q.id} 缺少 questionGid" }
            require(gid.length <= 160 && gid.matches(Regex("^[A-Za-z0-9_.:-]+$"))) {
                "questionGid 不符合契约：$gid"
            }
            require(seenQuestions.add(gid)) { "作答包存在重复 questionGid：$gid" }
            require(row.position in 0..19999 && seenPositions.add(row.position)) {
                "position 重复或越界：${row.position}"
            }
            val result = row.result
            val draft = row.draft
            val userAnswer = result?.userAnswer ?: draft?.userAnswer.orEmpty()
            val answerState = result?.answerState?.toEnvelopeJson()
                ?: draft?.answerState?.toEnvelopeJson()
            answerArray.put(JSONObject().apply {
                put("questionGid", gid)
                put("position", row.position)
                put("userAnswer", userAnswer.take(200000))
                put("marked", row.marked || draft?.marked == true || record.marked.contains(q.id))
                put("spentSec", row.spentSec.coerceAtLeast(0))
                answerState?.let { put("answerState", it) }
                if (result != null) {
                    put("clientResult", JSONObject().apply {
                        put("earned", result.effectiveEarned)
                        put("full", result.full.coerceAtLeast(0.0))
                        put("correct", result.correct)
                        put("partial", result.partial)
                        put("pending", result.pending)
                        put("pendingReview", result.pendingReview)
                        put("reviewStatus", result.reviewStatus ?: "")
                        put("selfEarned", result.selfEarned ?: JSONObject.NULL)
                        put("gradingVersion", result.gradingVersion)
                        if (result.comment.isNotBlank()) put("comment", result.comment)
                    })
                    if (result.gradingSource.isNotBlank()) put("gradingSource", result.gradingSource)
                    if (result.gradedAt > 0) put("gradedAt", result.gradedAt)
                    if (result.answerRev > 0) put("answerRev", result.answerRev)
                }
            })
            val content = questionContent(q)
            snapshots.put(JSONObject().apply {
                put("questionGid", gid)
                put("fingerprint", fingerprint(content))
                put("content", content)
                // 契约允许附加字段；明确当前库题干不是历史冻结快照。
                put("basis", if (bundle.historicalSnapshots) "record_snapshot" else SNAPSHOT_BASIS_CURRENT)
            })
        }

        val settings = parseObject(header?.settingsJson)
        val selection = parseObject(header?.selectionJson)
        val markedGids = JSONArray()
        bundle.markedQuestionGids.filter { it.isNotBlank() }.forEach { markedGids.put(it.take(160)) }

        return JSONObject().apply {
            put("schemaVersion", SCHEMA_VERSION)
            put("packageType", PACKAGE_TYPE)
            put("submissionId", submissionId.take(160))
            put("exportedAt", exportedAt.coerceAtLeast(0))
            put("producer", JSONObject().apply {
                put("client", "android")
                put("version", bundle.producerVersion.take(64))
                put("gradingVersion", record.gradingVersion.ifBlank { "qbank-local-v1" })
            })
            put("snapshotBasis", if (bundle.historicalSnapshots) "record_snapshot" else SNAPSHOT_BASIS_CURRENT)
            put("record", JSONObject().apply {
                put("recordGid", recordGid(record))
                put("clientSessionId", header?.clientSessionId ?: record.clientSessionId)
                put("paperGid", bundle.paperGid)
                put("paperName", record.paperName)
                put("name", record.name)
                put("status", normalizeStatus(record.status))
                put("sessionMode", normalizeSessionMode(header?.sessionMode ?: record.sessionMode, record.mode))
                put("sourceType", normalizeSourceType(header?.sourceType ?: record.sourceType))
                put("sourceKey", header?.sourceKey.orEmpty())
                put("preset", header?.preset ?: record.preset)
                put("scope", record.scope)
                put("startedAt", record.startedAt.coerceAtLeast(0))
                put("submittedAt", record.submittedAt.coerceAtLeast(0))
                put("durationSec", record.durationSec.coerceAtLeast(0))
                put("contentFingerprint", header?.contentFingerprint ?: record.contentFingerprint)
                put("gradingStatus", header?.gradingStatus ?: record.gradingStatus)
                put("gradingVersion", record.gradingVersion)
                put("gradingSource", record.gradingSource)
                if (record.gradedAt > 0) put("gradedAt", record.gradedAt)
                put("marked", markedGids)
                put("settings", settings)
                put("selection", selection)
                put("clientSummary", JSONObject().apply {
                    put("score", record.score.coerceAtLeast(0.0))
                    put("fullScore", record.fullScore.coerceAtLeast(0.0))
                    put("correctRate", record.correctRate.coerceIn(0.0, 1.0))
                    put("answeredCount", record.answeredCount)
                    put("totalCount", record.totalCount)
                    put("pendingCount", record.pendingCount)
                })
            })
            put("answers", answerArray)
            put("questionSnapshots", snapshots)
        }
    }

    fun questionContent(q: Question): JSONObject = JSONObject().apply {
        put("type", q.type.code)
        put("stem", q.stem)
        put("material", q.material)
        put("options", JSONArray().apply { q.options.forEach { put(it.toJson()) } })
        put("answer", q.answer)
        put("analysis", q.analysis)
        put("knowledge", q.knowledge)
        put("subject", q.subject)
        put("score", q.score)
        put("responseSpec", parseJsonValue(q.responseJson))
        put("gradingSpec", parseJsonValue(q.gradingJson))
    }

    fun fingerprint(content: JSONObject): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(content.toString().toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun normalizeStatus(raw: String): String = when (raw) {
        "done", "abandoned" -> raw
        else -> "ongoing"
    }

    private fun normalizeSessionMode(raw: String, fallback: String): String {
        val value = raw.ifBlank { fallback }
        return if (value in setOf("exam", "practice", "recite", "review")) value else "exam"
    }

    private fun normalizeSourceType(raw: String): String =
        if (raw in setOf("paper", "scope", "record_wrong", "favorite", "review_due", "manual")) {
            raw
        } else {
            "paper"
        }

    private fun parseObject(raw: String?): JSONObject {
        if (raw.isNullOrBlank()) return JSONObject()
        return runCatching { JSONObject(raw) }.getOrElse { JSONObject() }
    }

    private fun parseJsonValue(raw: String): Any? {
        if (raw.isBlank()) return JSONObject.NULL
        return runCatching {
            val value = org.json.JSONTokener(raw).nextValue()
            if (value == null) JSONObject.NULL else value
        }.getOrDefault(JSONObject.NULL)
    }
}
