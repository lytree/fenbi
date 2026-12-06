package com.lytree.qbank.engine

import org.json.JSONObject

/** 会话模式，与 `tools/contracts/enums.json` 的 `sessionMode` 对齐。 */
enum class SessionMode(val code: String, val label: String) {
    EXAM("exam", "整卷考试"),
    PRACTICE("practice", "即时练习"),
    RECITE("recite", "背题"),
    REVIEW("review", "到期复习");

    companion object {
        fun parse(raw: String?): SessionMode =
            entries.firstOrNull { it.code == raw?.trim()?.lowercase() } ?: EXAM
    }
}

/** 会话题目来源，与会话契约 `sourceType` 对齐。 */
enum class SessionSourceType(val code: String, val label: String) {
    PAPER("paper", "整卷"),
    SCOPE("scope", "范围"),
    RECORD_WRONG("record_wrong", "错题重练"),
    FAVORITE("favorite", "收藏重练"),
    REVIEW_DUE("review_due", "到期复习"),
    MANUAL("manual", "自选");

    companion object {
        fun parse(raw: String?): SessionSourceType =
            entries.firstOrNull { it.code == raw?.trim()?.lowercase() } ?: PAPER
    }
}

/**
 * 六种主要开考模板。模板只决定默认模式、计时和反馈，题目内容仍由调用方按来源解析。
 *
 * [code] 与会话契约的 `preset` 枚举一致；[defaultMode] / [defaultSource] 是“没填设置时”的兜底。
 */
enum class SessionPreset(
    val code: String,
    val label: String,
    val defaultMode: SessionMode,
    val defaultSource: SessionSourceType,
) {
    PAPER_EXAM("paper_exam", "整卷考试", SessionMode.EXAM, SessionSourceType.PAPER),
    PAPER_PRACTICE("paper_practice", "即时练习", SessionMode.PRACTICE, SessionSourceType.PAPER),
    RECITE("recite", "背题", SessionMode.RECITE, SessionSourceType.SCOPE),
    WRONG_REDO("wrong_redo", "错题重练", SessionMode.PRACTICE, SessionSourceType.RECORD_WRONG),
    FAVORITE_REDO("favorite_redo", "收藏重练", SessionMode.PRACTICE, SessionSourceType.FAVORITE),
    REVIEW_DUE("review_due", "到期复习", SessionMode.REVIEW, SessionSourceType.REVIEW_DUE),
    CUSTOM_SCOPE("custom_scope", "自选范围", SessionMode.PRACTICE, SessionSourceType.MANUAL);

    companion object {
        fun parse(raw: String?): SessionPreset =
            entries.firstOrNull { it.code == raw?.trim()?.lowercase() } ?: PAPER_EXAM
    }
}

/**
 * 可覆盖的设置。null 表示这一层没有意见，交给下一优先级。
 *
 * 优先级：本次会话显式选择 > 用户/入口偏好 > 试卷 launchDefaults > 模板内置安全默认。
 */
data class SessionPreferences(
    val timingEnabled: Boolean? = null,
    val durationMin: Int? = null,
    val order: String? = null,
    val feedback: String? = null,
    val showAnalysis: String? = null,
    val calculator: Boolean? = null,
    val materialLayout: String? = null,
    val randomSeed: Long? = null,
)

/** 解析后的不可变会话设置；UI 只读它，不再各自判断模式字符串。 */
data class SessionSettings(
    val preset: SessionPreset,
    val mode: SessionMode,
    val sourceType: SessionSourceType,
    val sourceKey: String,
    val scopeKey: String,
    val timingEnabled: Boolean,
    val durationMin: Int,
    val order: String,
    val feedback: String,
    val showAnalysis: String,
    val calculator: Boolean,
    val materialLayout: String,
    val createsRecord: Boolean,
    val writesScore: Boolean,
    val writesReview: Boolean,
    val confirmEachQuestion: Boolean,
    val autoAdvance: Boolean,
    val canRevealBeforeSubmit: Boolean,
    val canRevealAfterConfirm: Boolean,
    val randomSeed: Long,
    val clientSessionId: String = "",
) {
    /** 当前题是否能展示答案解析。 */
    fun canReveal(confirmed: Boolean): Boolean = when {
        mode == SessionMode.RECITE -> true
        mode == SessionMode.EXAM -> false
        !confirmed -> canRevealBeforeSubmit
        else -> canRevealAfterConfirm
    }

    /** 交卷/退出时是否应写入成绩与错题/复习投影。 */
    fun writesResults(): Boolean = writesScore || writesReview

    fun toJson(): String = JSONObject().apply {
        put("preset", preset.code)
        put("sessionMode", mode.code)
        put("sourceType", sourceType.code)
        put("timingEnabled", timingEnabled)
        put("durationMin", durationMin)
        put("order", order)
        put("feedback", feedback)
        put("showAnalysis", showAnalysis)
        put("calculator", calculator)
        put("materialLayout", materialLayout)
        put("confirmEachQuestion", confirmEachQuestion)
        put("randomSeed", randomSeed)
    }.toString()
}

/** 解析入口：页面只需提交“我点了哪个模板 + 当前卷/来源 + 可覆盖项”。 */
object SessionPolicy {

    fun resolve(request: SessionRequest): SessionSettings {
        val preset = request.preset
        val mode = request.explicitMode ?: preset.defaultMode
        val sourceType = request.sourceType ?: preset.defaultSource
        val defaults = builtIn(preset)
        val timing = request.explicit.timingEnabled
            ?: request.preference.timingEnabled
            ?: request.paperDefaults.timingEnabled
            ?: defaults.timingEnabled
        val duration = request.explicit.durationMin
            ?: request.preference.durationMin
            ?: request.paperDefaults.durationMin
            ?: defaults.durationMin
        val order = normalizeOrder(
            request.explicit.order
                ?: request.preference.order
                ?: request.paperDefaults.order
                ?: defaults.order
        )
        val feedback = request.explicit.feedback
            ?: request.preference.feedback
            ?: request.paperDefaults.feedback
            ?: defaults.feedback
        val analysis = request.explicit.showAnalysis
            ?: request.preference.showAnalysis
            ?: request.paperDefaults.showAnalysis
            ?: defaults.showAnalysis
        val calculator = request.explicit.calculator
            ?: request.preference.calculator
            ?: request.paperDefaults.calculator
            ?: defaults.calculator
        val materialLayout = request.explicit.materialLayout
            ?: request.preference.materialLayout
            ?: request.paperDefaults.materialLayout
            ?: defaults.materialLayout
        val seed = request.explicit.randomSeed
            ?: request.preference.randomSeed
            ?: request.paperDefaults.randomSeed
            ?: request.randomSeed
            ?: 0L

        return when (mode) {
            SessionMode.EXAM -> settings(
                request, preset, mode, sourceType, defaults,
                timingEnabled = timing,
                // 考试可以关计时（不限时），但不能在交卷前看答案或解析。
                durationMin = if (timing) duration.coerceAtLeast(0) else 0,
                order = order,
                feedback = "after_submit",
                showAnalysis = "after_submit",
                calculator = calculator,
                materialLayout = materialLayout,
                confirmEachQuestion = false,
                autoAdvance = false,
                canRevealBeforeSubmit = false,
                canRevealAfterConfirm = false,
                randomSeed = seed,
            )
            SessionMode.RECITE -> settings(
                request, preset, mode, sourceType, defaults,
                timingEnabled = false,
                durationMin = 0,
                order = order,
                feedback = "immediate",
                showAnalysis = "immediate",
                calculator = calculator,
                materialLayout = materialLayout,
                confirmEachQuestion = false,
                autoAdvance = false,
                canRevealBeforeSubmit = true,
                canRevealAfterConfirm = true,
                randomSeed = seed,
            )
            SessionMode.REVIEW, SessionMode.PRACTICE -> settings(
                request, preset, mode, sourceType, defaults,
                timingEnabled = timing,
                durationMin = if (timing) duration.coerceAtLeast(0) else 0,
                order = order,
                feedback = normalizeFeedback(feedback),
                showAnalysis = normalizeFeedback(analysis),
                calculator = calculator,
                materialLayout = materialLayout,
                confirmEachQuestion = true,
                autoAdvance = false,
                canRevealBeforeSubmit = false,
                canRevealAfterConfirm = true,
                randomSeed = seed,
            )
        }
    }

    /** 试卷 `configJson.launchDefaults` 的可选默认值；坏 JSON 或旧模板按空处理。 */
    fun paperDefaults(configJson: String?): SessionPreferences {
        if (configJson.isNullOrBlank()) return SessionPreferences()
        return try {
            val root = JSONObject(configJson)
            val o = root.optJSONObject("launchDefaults") ?: return SessionPreferences()
            SessionPreferences(
                timingEnabled = o.optBoolean("timingEnabled").takeIf { o.has("timingEnabled") },
                durationMin = o.optInt("durationMin").takeIf { o.has("durationMin") }
                    ?.coerceAtLeast(0),
                order = o.optString("order").takeIf { it.isNotBlank() },
                feedback = o.optString("feedback").takeIf { it.isNotBlank() },
                showAnalysis = o.optString("showAnalysis").takeIf { it.isNotBlank() },
                calculator = o.optBoolean("calculator").takeIf { o.has("calculator") },
                materialLayout = o.optString("materialLayout").takeIf { it.isNotBlank() },
                randomSeed = o.optLong("randomSeed").takeIf { o.has("randomSeed") },
            )
        } catch (_: Exception) {
            SessionPreferences()
        }
    }

    private fun settings(
        request: SessionRequest,
        preset: SessionPreset,
        mode: SessionMode,
        sourceType: SessionSourceType,
        defaults: SessionSettings,
        timingEnabled: Boolean,
        durationMin: Int,
        order: String,
        feedback: String,
        showAnalysis: String,
        calculator: Boolean,
        materialLayout: String,
        confirmEachQuestion: Boolean,
        autoAdvance: Boolean,
        canRevealBeforeSubmit: Boolean,
        canRevealAfterConfirm: Boolean,
        randomSeed: Long,
    ): SessionSettings {
        val recite = mode == SessionMode.RECITE
        return SessionSettings(
            preset = preset,
            mode = mode,
            sourceType = sourceType,
            sourceKey = request.sourceKey,
            scopeKey = request.scopeKey,
            timingEnabled = timingEnabled,
            durationMin = durationMin,
            order = order,
            feedback = feedback,
            showAnalysis = showAnalysis,
            calculator = calculator,
            materialLayout = materialLayout,
            createsRecord = !recite,
            writesScore = !recite,
            writesReview = !recite,
            confirmEachQuestion = confirmEachQuestion,
            autoAdvance = autoAdvance,
            canRevealBeforeSubmit = canRevealBeforeSubmit,
            canRevealAfterConfirm = canRevealAfterConfirm,
            randomSeed = randomSeed,
            clientSessionId = request.clientSessionId,
        )
    }

    private fun builtIn(preset: SessionPreset): SessionSettings {
        val base = SessionSettings(
            preset = preset,
            mode = preset.defaultMode,
            sourceType = preset.defaultSource,
            sourceKey = "",
            scopeKey = "",
            timingEnabled = true,
            durationMin = 0,
            order = "paper",
            feedback = "after_confirm",
            showAnalysis = "after_confirm",
            calculator = false,
            materialLayout = "auto",
            createsRecord = true,
            writesScore = true,
            writesReview = true,
            confirmEachQuestion = true,
            autoAdvance = false,
            canRevealBeforeSubmit = false,
            canRevealAfterConfirm = true,
            randomSeed = 0L,
        )
        return when (preset) {
            SessionPreset.PAPER_EXAM -> base.copy(
                mode = SessionMode.EXAM,
                feedback = "after_submit",
                showAnalysis = "after_submit",
                confirmEachQuestion = false,
                canRevealAfterConfirm = false,
            )
            SessionPreset.PAPER_PRACTICE -> base
            SessionPreset.RECITE -> base.copy(
                mode = SessionMode.RECITE,
                timingEnabled = false,
                durationMin = 0,
                feedback = "immediate",
                showAnalysis = "immediate",
                createsRecord = false,
                writesScore = false,
                writesReview = false,
                confirmEachQuestion = false,
                canRevealBeforeSubmit = true,
            )
            SessionPreset.WRONG_REDO, SessionPreset.FAVORITE_REDO -> base.copy(
                mode = SessionMode.PRACTICE,
                timingEnabled = false,
                durationMin = 0,
            )
            SessionPreset.REVIEW_DUE -> base.copy(
                mode = SessionMode.REVIEW,
                timingEnabled = false,
                durationMin = 0,
            )
            SessionPreset.CUSTOM_SCOPE -> base
        }
    }

    private fun normalizeOrder(raw: String?): String =
        if (raw?.trim()?.lowercase() == "random") "random" else "paper"

    private fun normalizeFeedback(raw: String?): String = when (raw?.trim()?.lowercase()) {
        "immediate", "after_confirm", "after_submit", "none" -> raw.trim().lowercase()
        else -> "after_confirm"
    }
}

/** 一次开考请求；页面只填它知道的，不知道的留 null。 */
data class SessionRequest(
    val preset: SessionPreset,
    val paperKind: String = "other",
    val profile: String = "GENERAL",
    val scopeKey: String = "",
    val sourceKey: String = "",
    val sourceType: SessionSourceType? = null,
    val explicitMode: SessionMode? = null,
    val explicit: SessionPreferences = SessionPreferences(),
    val preference: SessionPreferences = SessionPreferences(),
    val paperDefaults: SessionPreferences = SessionPreferences(),
    val randomSeed: Long? = null,
    val clientSessionId: String = "",
)
