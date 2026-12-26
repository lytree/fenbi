package com.lytree.qbank.data.cloud

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Frozen wire format for the M0/M1 calc_session vertical slice. No local account information in payload. */
object StudyContract {
    const val SCOPE = "study-v1"
    const val ENTITY = "calc_session"
    const val VERSION = 1
    const val RULE_VERSION = "calc-v1"

    fun supports(status: JSONObject): Boolean {
        val f = status.optJSONObject("studyFeatures") ?: return false
        val versions = f.optJSONArray("schemaVersions") ?: return false
        val entities = f.optJSONArray("entities") ?: return false
        return f.optString("scope") == SCOPE &&
            (0 until versions.length()).any { versions.opt(it) is Number && versions.optInt(it) == VERSION } &&
            (0 until entities.length()).any { entities.optString(it) == ENTITY }
    }

    fun isGid(value: String): Boolean =
        runCatching { UUID.fromString(value).let { it != UUID(0,0) && it.toString().equals(value, ignoreCase = true) } }.getOrDefault(false)

    private fun integer(value: Any?, minimum: Long = 0, maximum: Long = 9007199254740991L): Boolean =
        value is Number && value.toDouble().isFinite() && value.toDouble() == value.toLong().toDouble() &&
            value.toLong() in minimum..maximum

    private fun text(value: Any?, max: Int = 100) = value is String && value.isNotBlank() && value.length <= max
    private fun finite(value: Any?) = value is Number && value.toDouble().isFinite()
    private fun nullableId(obj: JSONObject, name: String) =
        !obj.has(name) || obj.isNull(name) || (obj.opt(name) is String && isGid(obj.getString(name)))

    fun validPayload(payload: JSONObject): Boolean = runCatching {
        if (payload.toString().toByteArray(Charsets.UTF_8).size > 1024*1024) return false
        if (!integer(payload.opt("schemaVersion"), VERSION.toLong(), VERSION.toLong())) return false
        if (payload.has("deletedAt")) return payload.length() == 2 && integer(payload.opt("deletedAt"), 1, 253402300799999L)
        if (!integer(payload.opt("finishedAt"), 1, 253402300799999L) || !text(payload.opt("kind")) ||
            !text(payload.opt("mode")) || !text(payload.opt("ruleVersion")) || !nullableId(payload, "sourceGid")) return false
        val items = payload.getJSONArray("items")
        if (items.length() !in 1..1000) return false
        val ids = HashSet<String>()
        for (i in 0 until items.length()) {
            val item = items.getJSONObject(i)
            if (!isGid(item.optString("itemId")) || !ids.add(item.getString("itemId").lowercase()) ||
                !text(item.opt("prompt"),16000) || !item.has("input") || !item.has("correct") ||
                !item.has("durationMs") || !item.has("targetMs") || !nullableId(item, "originItemId")) return false
            if (!item.isNull("input") && (item.opt("input") !is String || item.getString("input").length > 16000)) return false
            if (!item.isNull("correct") && item.opt("correct") !is Boolean) return false
            for (key in listOf("durationMs", "targetMs")) if (!item.isNull(key) && !integer(item.opt(key))) return false
            val params = item.getJSONObject("parameters")
            if (!finite(params.opt("correctValue")) || !integer(params.opt("decimals"), 0, 15) ||
                params.opt("percentInput") !is Boolean) return false
            if (listOf("title","correctAnswer").any { params.has(it) && params.opt(it) !is String }) return false
            val tolerance = params.getJSONObject("tolerance")
            when (tolerance.optString("kind")) {
                "exact" -> Unit
                "percent" -> if (!finite(tolerance.opt("ratio")) || tolerance.getDouble("ratio") < 0) return false
                else -> return false
            }
            if (!params.has("targets")) return false
            if (!params.isNull("targets")) {
                val targets = params.getJSONObject("targets")
                if (listOf("pass", "good", "excellent").any { !finite(targets.opt(it)) || targets.getDouble(it) < 0 }) return false
            }
        }
        true
    }.getOrDefault(false)

    /** Semantic comparison to tolerate JSON property order and equivalent numeric serialization. */
    fun equivalent(a: Any?, b: Any?): Boolean = when {
        a is JSONObject && b is JSONObject -> a.keys().asSequence().toSet() == b.keys().asSequence().toSet() &&
            a.keys().asSequence().all { equivalent(a.opt(it), b.opt(it)) }
        a is JSONArray && b is JSONArray -> a.length() == b.length() &&
            (0 until a.length()).all { equivalent(a.opt(it), b.opt(it)) }
        a is Number && b is Number -> a.toDouble() == b.toDouble()
        else -> a == b
    }
}
