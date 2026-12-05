package com.lytree.qbank.data.model

import org.json.JSONArray
import org.json.JSONObject

/**
 * 一道题的结构化作答。
 *
 * [payload] 只允许 String / List<String> / Map<String,String> / 数字等 JSON 可表达值：
 * - 选择题、普通文本：String；
 * - 多空：List<String>，下标即稳定 blank index；
 * - 配对：Map<leftId, rightId>；
 * - 排序：List<fragmentId>；
 * - 长文与手写：text 仍为 String，handwritingStrokeIds 只保存关联 id，笔画本体在笔迹表。
 *
 * [summary] 是给旧判分、旧报告和答题卡使用的可读摘要，不反向解析复杂 payload。
 */
data class AnswerState(
    val questionId: Long,
    val kind: String = KIND_TEXT,
    val payload: Any? = null,
    val summary: String = "",
    val updatedAt: Long = 0L,
    val clientVersion: Int = CLIENT_VERSION
) {
    val isBlank: Boolean
        get() = when (val value = payload) {
            null -> summary.isBlank()
            is String -> value.isBlank()
            is Collection<*> -> value.isEmpty() || value.all { it?.toString().isNullOrBlank() }
            is Map<*, *> -> value.isEmpty()
            else -> summary.isBlank()
        }

    fun toEnvelopeJson(): JSONObject = JSONObject().apply {
        put("version", ENVELOPE_VERSION)
        put("questionId", questionId)
        put("kind", kind)
        put("payload", payload?.let { toJsonValue(it) } ?: JSONObject.NULL)
        put("summary", summary)
        put("updatedAt", updatedAt)
        put("clientVersion", clientVersion)
    }

    companion object {
        const val ENVELOPE_VERSION = 1
        const val CLIENT_VERSION = 1

        const val KIND_SINGLE = "single"
        const val KIND_MULTI = "multi"
        const val KIND_JUDGE = "judge"
        const val KIND_TEXT = "text"
        const val KIND_BLANKS = "blanks"
        const val KIND_NUMBER = "number"
        const val KIND_MATCH = "match"
        const val KIND_ORDER = "order"
        const val KIND_SUBJECTIVE = "subjective"

        fun text(questionId: Long, value: String, kind: String = KIND_TEXT, updatedAt: Long = 0L): AnswerState =
            AnswerState(
                questionId = questionId,
                kind = kind,
                payload = value,
                summary = value,
                updatedAt = updatedAt
            )

        fun blanks(questionId: Long, values: List<String>, updatedAt: Long = 0L): AnswerState =
            AnswerState(
                questionId = questionId,
                kind = KIND_BLANKS,
                payload = values,
                summary = values.joinToString("|"),
                updatedAt = updatedAt
            )

        fun match(questionId: Long, pairs: Map<String, String>, updatedAt: Long = 0L): AnswerState =
            AnswerState(
                questionId = questionId,
                kind = KIND_MATCH,
                payload = pairs,
                summary = pairs.entries.sortedBy { it.key }.joinToString(",") { "${it.key}=${it.value}" },
                updatedAt = updatedAt
            )

        fun order(questionId: Long, fragmentIds: List<String>, updatedAt: Long = 0L): AnswerState =
            AnswerState(
                questionId = questionId,
                kind = KIND_ORDER,
                payload = fragmentIds,
                summary = fragmentIds.joinToString(","),
                updatedAt = updatedAt
            )

        fun fromEnvelopeJson(raw: String, expectedQuestionId: Long? = null): AnswerState? = runCatching {
            val o = JSONObject(raw)
            if (o.optInt("version", -1) != ENVELOPE_VERSION) return@runCatching null
            val id = o.optLong("questionId", 0L)
            if (id <= 0L || (expectedQuestionId != null && id != expectedQuestionId)) return@runCatching null
            val payload = fromJsonValue(o.opt("payload"))
            val kind = o.optString("kind", KIND_TEXT).ifBlank { KIND_TEXT }
            if (!isValidPayload(kind, payload)) return@runCatching null
            val summary = o.optString("summary", "")
            AnswerState(
                questionId = id,
                kind = o.optString("kind", KIND_TEXT).ifBlank { KIND_TEXT },
                payload = payload,
                summary = summary,
                updatedAt = o.optLong("updatedAt", 0L).coerceAtLeast(0L),
                clientVersion = o.optInt("clientVersion", CLIENT_VERSION)
            )
        }.getOrNull()

        fun toJsonValue(value: Any): Any = when (value) {
            is String, is Boolean, is Int, is Long, is Double -> value
            is Float -> value.toDouble()
            is JSONObject, is JSONArray, JSONObject.NULL -> value
            is Map<*, *> -> JSONObject().apply {
                value.entries.sortedBy { it.key?.toString().orEmpty() }.forEach { entry ->
                    val key = entry.key?.toString() ?: return@forEach
                    put(key, entry.value?.let { toJsonValue(it) } ?: JSONObject.NULL)
                }
            }
            is Collection<*> -> JSONArray().apply {
                value.forEach { put(it?.let { item -> toJsonValue(item) } ?: JSONObject.NULL) }
            }
            else -> value.toString()
        }

        /** 与具体题目无关的结构合法性；空数组长度是否匹配由调用方结合 responseSpec 校验。 */
        fun isValidPayload(kind: String, payload: Any?): Boolean {
            if (payload == null) return true
            return when (kind) {
                KIND_MATCH -> {
                    if (payload !is Map<*, *>) return false
                    val leftIds = HashSet<String>()
                    val rightIds = HashSet<String>()
                    payload.entries.all { (left, right) ->
                        val leftId = left?.toString().orEmpty()
                        val rightId = right?.toString().orEmpty()
                        leftId.isNotBlank() && rightId.isNotBlank() &&
                            leftIds.add(leftId) && rightIds.add(rightId)
                    }
                }
                KIND_ORDER, KIND_BLANKS -> {
                    if (payload !is List<*>) return false
                    if (payload.any { it != null && it !is String && it !is Number && it !is Boolean }) return false
                    val values = payload.map { it?.toString().orEmpty() }
                    // 多空里的空字符串表示该空未答，是合法占位；排序序列不允许空 id 或重复 id。
                    if (kind == KIND_ORDER && values.any { it.isBlank() }) return false
                    if (kind == KIND_ORDER && values.toSet().size != values.size) return false
                    true
                }
                KIND_SINGLE, KIND_MULTI, KIND_JUDGE, KIND_TEXT,
                KIND_NUMBER, KIND_SUBJECTIVE -> payload is String
                else -> false
            }
        }

        fun fromJsonValue(value: Any?): Any? = when (value) {
            JSONObject.NULL, null -> null
            is JSONObject -> buildMap<String, Any?> {
                value.keys().forEach { key -> put(key, fromJsonValue(value.opt(key))) }
            }
            is JSONArray -> buildList<Any?> {
                for (i in 0 until value.length()) add(fromJsonValue(value.opt(i)))
            }
            is String, is Boolean, is Int, is Long, is Double -> value
            else -> value.toString()
        }
    }
}

/** 一次草稿读取结果；坏条目只隔离，不影响其它题。 */
data class AnswerDecodeResult(
    val states: Map<Long, AnswerState>,
    val legacySummaries: Map<Long, String>,
    val recoverableIssues: List<String> = emptyList()
) {
    val summaries: Map<Long, String>
        get() = legacySummaries + states.mapValues { (_, state) -> state.summary }
}

/** 草稿整卷编码：一条版本化 JSON 记录与旧 US 摘要分开存放。 */
data class ProgressAnswerEnvelope(
    val version: Int = VERSION,
    val states: Map<Long, AnswerState> = emptyMap(),
    val issues: List<String> = emptyList()
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("version", version)
        val arr = JSONArray()
        states.entries.sortedBy { it.key }.forEach { (id, state) ->
            arr.put(state.copy(questionId = id).toEnvelopeJson())
        }
        put("answers", arr)
    }

    companion object {
        const val VERSION = 1
        const val PREFIX = "QBANK_ANSWERS_V1\n"

        fun decode(raw: String): AnswerDecodeResult? {
            if (!raw.startsWith(PREFIX)) return null
            val issues = ArrayList<String>()
            val states = HashMap<Long, AnswerState>()
            runCatching { JSONObject(raw.removePrefix(PREFIX)) }
                .onFailure { return AnswerDecodeResult(emptyMap(), emptyMap(), listOf("草稿 envelope 顶层损坏：${it.message}")) }
                .getOrNull()?.let { o ->
                    if (o.optInt("version", -1) != VERSION) {
                        return AnswerDecodeResult(emptyMap(), emptyMap(), listOf("不支持的草稿 envelope 版本"))
                    }
                    val arr = o.optJSONArray("answers")
                    if (arr == null) {
                        return AnswerDecodeResult(emptyMap(), emptyMap(), listOf("草稿 envelope 缺少 answers 数组"))
                    }
                    for (i in 0 until arr.length()) {
                        val item = arr.optString(i)
                        val state = AnswerState.fromEnvelopeJson(item)
                        if (state == null) {
                            issues.add("第 $i 条答案损坏或 questionId 无效，已隔离")
                            continue
                        }
                        if (states.containsKey(state.questionId)) {
                            issues.add("题目 ${state.questionId} 出现重复条目，保留更新较新的一条")
                            val old = states.getValue(state.questionId)
                            if (state.updatedAt >= old.updatedAt) states[state.questionId] = state
                        } else {
                            states[state.questionId] = state
                        }
                    }
                }
            return AnswerDecodeResult(states, emptyMap(), issues)
        }
    }
}

/** 按题 id + 更新时间合并；同时间时后提交者胜，兼容没有时间戳的旧答案。 */
fun mergeAnswerStates(
    old: Map<Long, AnswerState>,
    incoming: Map<Long, AnswerState>
): Map<Long, AnswerState> {
    val merged = HashMap(old)
    incoming.forEach { (id, candidate) ->
        val current = merged[id]
        if (current == null || candidate.updatedAt >= current.updatedAt) {
            merged[id] = candidate.copy(questionId = id)
        }
    }
    return merged
}
