package com.lytree.qbank.data.model

import org.json.JSONArray
import org.json.JSONObject

enum class LessonStepType {
    STEM, CONDITION, OPTION, ANSWER, ANALYSIS, KEY_POINT, FREE;

    companion object {
        fun parse(value: String?): LessonStepType =
            entries.firstOrNull { it.name == value } ?: FREE
    }
}

/** 书签依附于个人播放状态，不进入可跨端发布的 script_json。 */
data class LessonBookmark(
    val stepId: String,
    val label: String = "",
    val updatedAt: Long = 0L
) {
    fun toJson(): JSONObject = JSONObject()
        .put("stepId", stepId)
        .put("label", label)
        .put("updatedAt", updatedAt)

    companion object {
        fun fromJson(json: JSONObject): LessonBookmark = LessonBookmark(
            stepId = json.optString("stepId"),
            label = json.optString("label"),
            updatedAt = json.optLong("updatedAt")
        )
    }
}

data class LessonStep(
    val stepId: String,
    val type: LessonStepType = LessonStepType.FREE,
    val title: String = "",
    val text: String = "",
    val optionKey: String = "",
    val showAnswer: Boolean = false,
    val showMaterial: Boolean = false,
    val isKeyPoint: Boolean = false,
    val hidden: Boolean = false,
    val script: String = ""
) {
    fun toJson(): JSONObject = JSONObject()
        .put("stepId", stepId)
        .put("type", type.name)
        .put("title", title)
        .put("text", text)
        .put("optionKey", optionKey)
        .put("showAnswer", showAnswer)
        .put("showMaterial", showMaterial)
        .put("isKeyPoint", isKeyPoint)
        .put("hidden", hidden)
        .put("script", script)

    companion object {
        fun fromJson(json: JSONObject): LessonStep = LessonStep(
            stepId = json.optString("stepId"),
            type = LessonStepType.parse(json.optString("type")),
            title = json.optString("title"),
            text = json.optString("text"),
            optionKey = json.optString("optionKey"),
            showAnswer = json.optBoolean("showAnswer"),
            showMaterial = json.optBoolean("showMaterial"),
            isKeyPoint = json.optBoolean("isKeyPoint"),
            hidden = json.optBoolean("hidden"),
            script = json.optString("script")
        )
    }
}

data class LessonScript(
    val version: Int = 1,
    val questionId: Long,
    val contentVersion: String,
    val steps: List<LessonStep>,
    val updatedAt: Long = 0L
) {
    fun toJson(): JSONObject = JSONObject()
        .put("version", version)
        .put("questionId", questionId)
        .put("contentVersion", contentVersion)
        .put("updatedAt", updatedAt)
        .put("steps", JSONArray().apply { steps.forEach { put(it.toJson()) } })

    fun toJsonString(): String = toJson().toString()

    fun visibleSteps(): List<LessonStep> = steps.filterNot { it.hidden }

    companion object {
        fun fromJson(json: JSONObject): LessonScript {
            val array = json.optJSONArray("steps") ?: JSONArray()
            val steps = buildList {
                for (i in 0 until array.length()) {
                    array.optJSONObject(i)?.let { add(LessonStep.fromJson(it)) }
                }
            }
            return LessonScript(
                version = json.optInt("version", 1),
                questionId = json.optLong("questionId"),
                contentVersion = json.optString("contentVersion"),
                steps = steps,
                updatedAt = json.optLong("updatedAt")
            )
        }

        fun parse(raw: String): LessonScript = fromJson(JSONObject(raw))
    }
}

data class LessonState(
    val sessionKey: String,
    val questionId: Long,
    val currentStepId: String = "",
    val viewedStepIds: Set<String> = emptySet(),
    val bookmarks: List<LessonBookmark> = emptyList(),
    val scriptMode: String = "visible",
    val updatedAt: Long = 0L
) {
    fun viewedJson(): JSONArray = JSONArray(viewedStepIds.sorted())
    fun bookmarksJson(): JSONArray = JSONArray().apply { bookmarks.forEach { put(it.toJson()) } }
}

data class LessonInk(
    val sessionKey: String,
    val questionId: Long,
    val stepId: String,
    val anchorType: String,
    val contentVersion: String,
    val strokesJson: String,
    val updatedAt: Long
)

object LessonSessions {
    const val ANCHOR_STEM = "stem"
    const val ANCHOR_MATERIAL = "material"
    const val ANCHOR_STEP_CARD = "stepCard"
    val ANCHORS = setOf(ANCHOR_STEM, ANCHOR_MATERIAL, ANCHOR_STEP_CARD)

    /** record:<positive recordId> 或 standalone:<questionId>；不允许 recordId=0。 */
    fun isValid(sessionKey: String, questionId: Long? = null): Boolean {
        if (questionId != null && questionId <= 0) return false
        val record = Regex("^record:([1-9][0-9]*)$").matchEntire(sessionKey)
        if (record != null) return questionId == null || questionId > 0
        val standalone = Regex("^standalone:([1-9][0-9]*)$").matchEntire(sessionKey) ?: return false
        val qid = standalone.groupValues[1].toLongOrNull() ?: return false
        return qid > 0 && (questionId == null || qid == questionId)
    }

    fun record(recordId: Long): String {
        require(recordId > 0) { "recordId must be positive" }
        return "record:$recordId"
    }

    fun standalone(questionId: Long): String {
        require(questionId > 0) { "questionId must be positive" }
        return "standalone:$questionId"
    }
}
