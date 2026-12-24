package com.lytree.qbank.engine

import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * 固定复习阶梯：只由最近一次有效结果推进，不做自适应难度。
 *
 * 与 `tools/contracts/review-vectors.json` 同口径：
 * - 错误/模糊：回到 box 0，1 天后到期；
 * - 部分正确：降一档；
 * - 只有 `review_due` 来源的 correct 才晋级，普通试卷答对不改变既有复习计划；
 * - box 5 的 review_due 答对进入 mastered，不再产生到期日；
 * - 跳过保持原计划，暂停/恢复只改状态，不重置 box。
 */
object ReviewScheduler {
    val intervalsDays = listOf(1, 2, 4, 7, 15, 30)

    const val ACTIVE = "active"
    const val MASTERED = "mastered"
    const val SUSPENDED = "suspended"

    const val SOURCE_REVIEW_DUE = "review_due"

    /** 投影后的复习状态；[dueAt] 为 0 表示不再排期（已掌握/已暂停保留原到期日时除外）。 */
    data class State(
        val box: Int = 0,
        val dueAt: Long = 0L,
        val status: String = ACTIVE,
        val lastOutcome: String = "",
        val lastReviewedAt: Long = 0L,
        val resultRev: Long = 0L,
    )

    /**
     * 应用一条结果。[outcome] 只接受 correct/partial/wrong/skipped；
     * [outcomeOf] 对未答和待评返回 null。重放时若遇到未知结果码，保留原状态，避免丢失已有排期。
     */
    fun apply(
        state: State,
        outcome: String,
        sourceType: String,
        action: String = "result",
        occurredAt: Long = System.currentTimeMillis(),
        zone: ZoneId = ZoneId.systemDefault(),
    ): State? {
        // 未答/待评/缺答案在调用前就被过滤；这里再兜底为“不改状态”，便于重放共享向量。
        if (outcome !in setOf("correct", "partial", "wrong", "skipped")) return state

        var status = state.status
        when (action) {
            "suspend" -> status = SUSPENDED
            "resume", "restore" -> status = ACTIVE
            "master" -> status = MASTERED
        }

        // 暂停/恢复/跳过/斩题都不改 box 与最近学习结果；斩题额外清空到期日。
        if (action == "skip_today" || action == "suspend" || action == "resume" ||
            action == "restore" || action == "master"
        ) {
            return state.copy(
                status = status,
                dueAt = if (action == "master") 0L else state.dueAt,
            )
        }
        if (outcome == "skipped") {
            return state
        }

        if (outcome == "wrong" || action == "manual_fuzzy") {
            return state.copy(
                box = 0,
                dueAt = dueAt(occurredAt, intervalsDays[0], zone),
                status = status,
                lastOutcome = "wrong",
                lastReviewedAt = occurredAt,
            )
        }
        if (outcome == "partial") {
            val box = (state.box - 1).coerceAtLeast(0)
            return state.copy(
                box = box,
                dueAt = dueAt(occurredAt, intervalsDays[box], zone),
                status = status,
                lastOutcome = "partial",
                lastReviewedAt = occurredAt,
            )
        }
        if (outcome == "correct" && sourceType == SOURCE_REVIEW_DUE) {
            if (state.box >= intervalsDays.lastIndex) {
                return state.copy(
                    box = intervalsDays.lastIndex,
                    dueAt = 0L,
                    status = if (state.status == SUSPENDED) SUSPENDED else MASTERED,
                    lastOutcome = "correct",
                    lastReviewedAt = occurredAt,
                )
            }
            val box = state.box + 1
            return state.copy(
                box = box,
                dueAt = dueAt(occurredAt, intervalsDays[box], zone),
                status = status,
                lastOutcome = "correct",
                lastReviewedAt = occurredAt,
            )
        }
        // 普通试卷答对：记录最近结果，但不推进复习阶梯。
        return state.copy(lastOutcome = "correct", lastReviewedAt = occurredAt)
    }

    /** 按设备本地日历加天：跨夏令时也保持同一墙体时间。 */
    fun dueAt(atMillis: Long, days: Int, zone: ZoneId = ZoneId.systemDefault()): Long =
        ZonedDateTime.ofInstant(Instant.ofEpochMilli(atMillis), zone)
            .plusDays(days.toLong())
            .toInstant()
            .toEpochMilli()

    /** 记录实际状态映射到可调度的 outcome；未答/待评/缺答案返回 null。 */
    fun outcomeOf(
        correct: Boolean,
        partial: Boolean,
        pending: Boolean,
        pendingReview: Boolean,
        userAnswer: String,
    ): String? = when {
        pending || pendingReview || userAnswer.isBlank() -> null
        correct -> "correct"
        partial -> "partial"
        else -> "wrong"
    }
}
