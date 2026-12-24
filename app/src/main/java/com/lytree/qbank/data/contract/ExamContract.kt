package com.lytree.qbank.data.contract

import org.json.JSONObject

/**
 * 与 tools/contracts/enums.json 对齐的本地会话契约。
 *
 * 解析器只校验、不重建 JSON：未知字段（包括嵌套扩展）留在原 [JSONObject] 中，
 * 调用方原样 toString 即可保留，避免同步往返时丢掉新版本/实验字段。
 */
object ExamContract {
    const val SCHEMA_VERSION = 1
    const val SYNC_CONTRACT_VERSION = 2

    /** 没有成绩记录可挂载时，手动复习状态使用的保留 recordGid。 */
    const val MANUAL_RECORD_GID = "manual"

    val PAPER_PROFILES = linkedSetOf(
        "GENERAL", "XINGCE", "SHENLUN", "CHINESE", "MATH", "ENGLISH", "CUSTOM",
    )
    val PAPER_KINDS = linkedSetOf("real", "mock", "section", "exercise", "other")
    val SESSION_MODES = linkedSetOf("exam", "practice", "recite", "review")
    val SOURCE_TYPES = linkedSetOf("paper", "scope", "record_wrong", "favorite", "review_due", "manual")
    val PRESETS = linkedSetOf(
        "paper_exam", "paper_practice", "recite", "wrong_redo",
        "favorite_redo", "review_due", "custom_scope",
    )
    val RECORD_STATUSES = linkedSetOf("ongoing", "done", "abandoned")
    val GRADING_STATUSES = linkedSetOf("not_required", "pending_review", "complete")
    val REVIEW_EVENT_TYPES = linkedSetOf("result", "withdrawn", "manual_override")
    val REVIEW_OUTCOMES = linkedSetOf("correct", "partial", "wrong", "skipped")
    val ORDERS = linkedSetOf("paper", "random")
    val FEEDBACK_MODES = linkedSetOf("immediate", "after_confirm", "after_submit", "none")

    fun normalizePaperKind(raw: String?): String {
        val value = raw?.trim()?.lowercase().orEmpty()
        if (value.isEmpty()) return "other"
        return value.takeIf { it in PAPER_KINDS }
            ?: throw ContractValidationException("sourceKind", "invalid paper kind: $raw")
    }

    /** 校验并返回原对象；不复制、不删除未知字段。 */
    fun parseSession(payload: JSONObject): JSONObject {
        requireInt(payload, "schemaVersion")
        if (payload.getInt("schemaVersion") != SCHEMA_VERSION) {
            throw ContractValidationException("schemaVersion", "must be $SCHEMA_VERSION")
        }
        requireNonBlankString(payload, "clientSessionId")
        requireEnum(payload, "sessionMode", SESSION_MODES)
        requireEnum(payload, "sourceType", SOURCE_TYPES)
        requireEnum(payload, "status", RECORD_STATUSES)
        optionalEnum(payload, "preset", PRESETS)
        optionalEnum(payload, "gradingStatus", GRADING_STATUSES)
        optionalNonNegativeInt(payload, "lastPosition")
        optionalNonNegativeLong(payload, "lastSavedAt")
        optionalNonNegativeLong(payload, "startedAt")
        optionalNonNegativeLong(payload, "submittedAt")

        val settings = payload.opt("settings")
        if (settings !is JSONObject) throw ContractValidationException("settings", "must be an object")
        if (!settings.has("timingEnabled") || settings.opt("timingEnabled") !is Boolean) {
            throw ContractValidationException("settings.timingEnabled", "must be boolean")
        }
        val duration = settings.opt("durationMin")
        if (duration !is Number || duration.toDouble() < 0.0) {
            throw ContractValidationException("settings.durationMin", "must be non-negative number")
        }
        requireEnum(settings, "order", ORDERS, "settings.order")
        requireEnum(settings, "feedback", FEEDBACK_MODES, "settings.feedback")
        return payload
    }

    fun parseReviewEvent(payload: JSONObject): JSONObject {
        requireNonBlankString(payload, "eventId")
        requireEnum(payload, "eventType", REVIEW_EVENT_TYPES)
        requireEnum(payload, "outcome", REVIEW_OUTCOMES)
        optionalNonNegativeLong(payload, "occurredAt", required = true)
        val expected = reviewDedupeKey(
            eventType = payload.getString("eventType"),
            recordGid = payload.optString("recordGid"),
            questionGid = payload.optString("questionGid"),
            answerRev = payload.optInt("recordAnswerRev", -1),
            actionId = payload.optString("actionId").takeIf { it.isNotBlank() },
        )
        if (payload.optString("dedupeKey") != expected) {
            throw ContractValidationException("dedupeKey", "must be $expected")
        }
        return payload
    }

    fun reviewDedupeKey(
        eventType: String,
        recordGid: String,
        questionGid: String,
        answerRev: Int = 0,
        actionId: String? = null,
    ): String {
        if (recordGid.isBlank()) throw ContractValidationException("recordGid", "is required")
        if (questionGid.isBlank()) throw ContractValidationException("questionGid", "is required")
        return when (eventType) {
            "withdrawn" -> "withdraw:$recordGid:$questionGid"
            "manual_override" -> {
                if (actionId.isNullOrBlank()) {
                    throw ContractValidationException("actionId", "is required for manual_override")
                }
                "manual:$recordGid:$questionGid:$actionId"
            }
            "result" -> {
                if (answerRev < 1) {
                    throw ContractValidationException("recordAnswerRev", "must be positive")
                }
                "result:$recordGid:$questionGid:$answerRev"
            }
            else -> throw ContractValidationException("eventType", "invalid eventType: $eventType")
        }
    }

    private fun requireNonBlankString(o: JSONObject, field: String) {
        if (!o.has(field) || o.isNull(field) || o.opt(field) !is String || o.getString(field).isBlank()) {
            throw ContractValidationException(field, "must be a non-empty string")
        }
    }

    private fun requireInt(o: JSONObject, field: String) {
        val value = o.opt(field)
        if (value !is Number || value.toDouble() % 1.0 != 0.0) {
            throw ContractValidationException(field, "must be an integer")
        }
    }

    private fun requireEnum(o: JSONObject, field: String, allowed: Set<String>, path: String = field) {
        requireNonBlankString(o, field)
        if (o.getString(field) !in allowed) {
            throw ContractValidationException(path, "invalid value: ${o.getString(field)}")
        }
    }

    private fun optionalEnum(o: JSONObject, field: String, allowed: Set<String>) {
        if (o.has(field) && !o.isNull(field)) requireEnum(o, field, allowed)
    }

    private fun optionalNonNegativeInt(o: JSONObject, field: String) {
        if (!o.has(field) || o.isNull(field)) return
        val value = o.opt(field)
        if (value !is Number || value.toDouble() % 1.0 != 0.0 || value.toLong() < 0L) {
            throw ContractValidationException(field, "must be a non-negative integer")
        }
    }

    private fun optionalNonNegativeLong(o: JSONObject, field: String, required: Boolean = false) {
        if (!o.has(field) || o.isNull(field)) {
            if (required) throw ContractValidationException(field, "is required")
            return
        }
        val value = o.opt(field)
        if (value !is Number || value.toLong() < 0L) {
            throw ContractValidationException(field, "must be a non-negative integer")
        }
    }
}

class ContractValidationException(val field: String, message: String) :
    IllegalArgumentException("$field: $message")
