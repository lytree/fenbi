package com.lytree.qbank.engine

import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.NumberSpec
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.data.model.ResponseInputMode
import com.lytree.qbank.data.model.Question

/** 多空标准答案的简单文本格式：空之间 `||`，同一空可接受答案之间 `|`。 */
internal object BlankAnswerCodec {
    fun splitStandard(raw: String): List<List<String>> {
        if (raw.isBlank()) return emptyList()
        val blankSeparator = if (raw.contains("||")) "||" else null
        val blanks = if (blankSeparator != null) {
            raw.split(blankSeparator)
        } else {
            // 旧数据按换行或分号分空。把单个 | 留给下一层，否则备选答案会被误算成额外的空。
            raw.split(Regex("\\R|；|;"))
        }
        return blanks.map { blank ->
            val value = blank.trim()
            if (value.isEmpty()) emptyList() else value.split('|').map { it.trim() }.filter { it.isNotEmpty() }
        }
    }

    fun splitLegacyUser(raw: String): List<String> =
        raw.split("||").map { it.trim() }.ifEmpty { listOf(raw.trim()) }
}

internal object NumberAnswerParser {
    data class Parsed(val value: Double, val unit: String)

    private val FRACTION = Regex("""^([+-]?\d+(?:\.\d+)?)\s*/\s*([+-]?\d+(?:\.\d+)?)$""")
    private val NUMBER = Regex("""^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$""")

    fun parse(raw: String): Parsed? {
        val normalized = normalizeWidth(raw).trim()
        if (normalized.isBlank()) return null
        if (normalized.contains(Regex("""(?i)nan|infinity|∞"""))) return null

        val fraction = FRACTION.matchEntire(normalized)
        if (fraction != null) {
            val numerator = fraction.groupValues[1].toDoubleOrNull() ?: return null
            val denominator = fraction.groupValues[2].toDoubleOrNull() ?: return null
            if (denominator == 0.0) return null
            return Parsed(numerator / denominator, "")
        }

        // 数字与末尾单位之间允许空格；不猜测“米/m”之外的任何换算。
        val match = Regex("""^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(.*)$""").matchEntire(normalized)
            ?: return null
        val numberText = match.groupValues[1]
        if (!NUMBER.matches(numberText)) return null
        val value = numberText.toDoubleOrNull() ?: return null
        if (!value.isFinite()) return null
        val unit = match.groupValues[2].trim()
        // 单位不能吞掉第二段数字（如 1..2 被正则拆成 1. + .2），也不接受句读标点。
        if (unit.length > 12 || unit.any { it.isDigit() || it in ".,，。;；" }) return null
        return Parsed(value, unit)
    }

    fun normalizeWidth(raw: String): String = buildString {
        raw.trim().forEach { ch ->
            when (ch.code) {
                0x3000 -> append(' ')
                in 0xFF01..0xFF5E -> append((ch.code - 0xFEE0).toChar())
                else -> append(ch)
            }
        }
    }

    fun unitMatches(actual: String, spec: NumberSpec): Boolean {
        val expected = normalizeUnit(spec.unit)
        if (expected.isBlank()) return actual.isBlank() || !spec.unitRequired
        // 可选单位允许省略；必填单位缺单位即不匹配；错误单位两种模式都拒绝。
        if (normalizeUnit(actual).isBlank()) return !spec.unitRequired
        val canonicalAliases = spec.unitAliases.entries.associate { (alias, target) ->
            normalizeUnit(alias) to normalizeUnit(target)
        }
        val normalizedActual = normalizeUnit(actual)
        val mapped = canonicalAliases[normalizedActual] ?: normalizedActual
        return mapped == expected || mapped == normalizeUnit(spec.unit)
    }

    private fun normalizeUnit(raw: String): String =
        normalizeWidth(raw).trim().lowercase().replace(" ", "")
}

internal object ResponsePayloads {
    fun blanks(state: AnswerState?): List<String>? = when (val payload = state?.payload) {
        is List<*> -> payload.map { it?.toString().orEmpty() }
        else -> null
    }

    fun match(state: AnswerState?): Map<String, String>? = when (val payload = state?.payload) {
        is Map<*, *> -> payload.entries.mapNotNull { (k, v) ->
            val left = k?.toString()?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val right = v?.toString()?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            left to right
        }.toMap()
        else -> null
    }

    fun order(state: AnswerState?): List<String>? = when (val payload = state?.payload) {
        is List<*> -> payload.map { it?.toString().orEmpty() }.filter { it.isNotBlank() }
        else -> null
    }

    /** 旧记录没有 envelope 时，从判分摘要恢复；重复 right/重复片段不进入编辑器。 */
    fun matchFromSummary(summary: String): Map<String, String> {
        if (summary.isBlank()) return emptyMap()
        if (summary.trimStart().startsWith("{")) {
            return try {
                val arr = org.json.JSONObject(summary).optJSONArray("pairs") ?: return emptyMap()
                (0 until arr.length()).mapNotNull { i ->
                    val p = arr.optJSONObject(i) ?: return@mapNotNull null
                    val l = p.optString("leftId", p.optString("left")).trim()
                    val r = p.optString("rightId", p.optString("right")).trim()
                    if (l.isBlank() || r.isBlank()) null else l to r
                }.fold(linkedMapOf<String, String>()) { acc, pair ->
                    if (!acc.containsKey(pair.first) && !acc.containsValue(pair.second)) acc[pair.first] = pair.second
                    acc
                }
            } catch (_: Exception) {
                emptyMap()
            }
        }
        return summary.split(Regex("\\R|;|；|,")).mapNotNull { entry ->
            val parts = entry.split('=', '→', ':', '：')
            if (parts.size < 2 || parts[0].isBlank() || parts[1].isBlank()) null
            else parts[0].trim() to parts[1].trim()
        }.fold(linkedMapOf()) { acc, (l, r) ->
            if (!acc.containsKey(l) && !acc.containsValue(r)) acc[l] = r
            acc
        }
    }

    fun orderFromSummary(summary: String): List<String> {
        if (summary.isBlank()) return emptyList()
        val ids = if (summary.trimStart().startsWith("[")) {
            try {
                val arr = org.json.JSONArray(summary)
                (0 until arr.length()).map { arr.optString(it).trim() }
            } catch (_: Exception) {
                emptyList()
            }
        } else {
            summary.split(Regex("\\|\\||\\||,|，|;|；|\\s+")).map { it.trim() }
        }
        return ids.filter { it.isNotEmpty() }.distinct()
    }
}
