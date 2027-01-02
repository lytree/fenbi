package com.lytree.qbank.ui.exam

import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import org.json.JSONObject
import java.math.BigDecimal

/** Explicit, valid frozen numeric fields only. This is not an evaluation of the recorded response. */
object NumericRuleReview {
    private val modes=mapOf("abs" to "仅绝对容差", "rel" to "仅相对容差", "abs_or_rel" to "绝对或相对容差", "abs_and_rel" to "绝对与相对容差均满足")
    fun describe(q: Question, verifiedSnapshot: Boolean): String? {
        if (!verifiedSnapshot || q.type != QuestionType.FILL) return null
        val spec=runCatching { JSONObject(q.responseJson) }.getOrNull() ?: return null
        if (spec.opt("kind") != "number") return null
        val source=if (spec.has("number")) spec.optJSONObject("number") ?: return null else spec
        val parts=mutableListOf<String>()
        for ((key,label) in listOf("toleranceAbs" to "绝对容差", "toleranceRel" to "相对容差（比例）")) {
            if (!source.has(key)) continue
            val value=(source.opt(key) as? Number)?.toDouble() ?: return null
            if (!value.isFinite() || value < 0) return null
            parts += "$label ${BigDecimal.valueOf(value).stripTrailingZeros().toPlainString()}"
        }
        if (source.has("toleranceMode")) {
            val mode=source.opt("toleranceMode") as? String ?: return null
            parts += "容差模式：${modes[mode] ?: return null}"
        }
        if (source.has("unit")) {
            val unit=source.opt("unit") as? String ?: return null
            if (unit.length > 80) return null
            parts += if (unit.isNotBlank()) "标准单位 ${unit.trim()}" else "未设置标准单位"
        }
        if (source.has("unitRequired")) {
            val required=source.opt("unitRequired") as? Boolean ?: return null
            if (required && (source.opt("unit") as? String).isNullOrBlank()) return null
            parts += if (required) "单位必填" else "单位可省略"
        }
        if (source.has("unitAliases")) {
            val aliases=source.optJSONObject("unitAliases") ?: return null
            if (aliases.length() > 20) return null
            val pairs=mutableListOf<String>()
            for (alias in aliases.keys()) {
                val value=aliases.opt(alias) as? String ?: return null
                if (alias.isBlank() || alias.length > 80 || value.isBlank() || value.length > 80) return null
                pairs += "$alias=$value"
            }
            if (pairs.isNotEmpty()) parts += "单位别名 ${pairs.joinToString("、")}"
        }
        return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ","交卷时数值判分配置（已声明项）：")
    }
}