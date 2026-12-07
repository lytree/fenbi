package com.lytree.qbank.engine

/**
 * 普通试卷的 0.5.x 基线口径。
 *
 * 新版的练习、背题、批量和紧凑模式只能由明确入口或同一场会话的模板启用；
 * 旧版全局 `exam_prefs` 不得把下一场普通试卷静默变成练习。
 */
object ExamBaselinePolicy {
    val DEFAULT_PAPER_PRESET = SessionPreset.PAPER_EXAM

    /** 旧全局偏好中的练习/批量/紧凑开关均不参与普通卷冷启动。 */
    const val RESTORE_LEGACY_EXPERIMENT_PREFS = false

    fun launchPreset(requested: String?, storedPreset: String? = null): SessionPreset {
        val raw = requested?.takeIf { it.isNotBlank() }
            ?: storedPreset?.takeIf { it.isNotBlank() }
        return raw?.let(SessionPreset::parse) ?: DEFAULT_PAPER_PRESET
    }

    /** 新草稿恢复时使用记录中最后一次已落库的累计用时，而不是 started_at 墙钟差。 */
    fun restoredElapsedSec(recordDurationSec: Int): Int = recordDurationSec.coerceAtLeast(0)

    /** 限时卷累计用时：历史基数 + 本次倒计时实际减少的秒数，不能再减整卷总时长。 */
    fun timedElapsedSec(
        elapsedBaseSec: Int,
        durationMin: Int,
        timerStartRemainingSec: Int,
        lastRemainingSec: Int,
    ): Int {
        if (durationMin <= 0) return elapsedBaseSec.coerceAtLeast(0)
        val consumed = if (timerStartRemainingSec < 0 || lastRemainingSec < 0) {
            0
        } else {
            timerStartRemainingSec - lastRemainingSec
        }
        return (elapsedBaseSec + consumed.coerceAtLeast(0))
            .coerceIn(0, durationMin * 60)
    }

    fun restoredPosition(savedIndex: Int?, questionCount: Int, firstUnanswered: Int): Int {
        if (savedIndex != null && savedIndex in 0 until questionCount) return savedIndex
        return firstUnanswered.coerceIn(0, (questionCount - 1).coerceAtLeast(0))
    }

    /**
     * 恢复计时以已落库累计值为基线；进行中的会话只补本次前后台之间的短增量。
     * 不用首次开考墙钟差，避免把退出 App 后的间隔算成做题时间。
     */
    fun restoredTimerStart(recordDurationSec: Int, durationMin: Int): Int {
        val elapsed = restoredElapsedSec(recordDurationSec)
        val limit = durationMin.coerceAtLeast(0) * 60
        return if (limit > 0) elapsed.coerceIn(0, limit) else elapsed
    }

    fun remainingSec(durationMin: Int, elapsedSec: Int): Int? {
        if (durationMin <= 0) return null
        return (durationMin * 60 - elapsedSec.coerceAtLeast(0)).coerceAtLeast(0)
    }

    /** 缺标准答案不等于 0 分或答错：与 Judge.pending / Judge.summarize 的排除口径一致。 */
    fun missingAnswersMessage(unanswered: Int, missing: Int): String = buildString {
        if (unanswered > 0) append("你还有 $unanswered 道题目未作答。\n\n")
        append("本卷有 $missing 题缺少标准答案。交卷后这些题不会按答错或 0 分定案，")
        append("将保留“待补答案/核对”状态；补录标准答案后可按原作答重新判分。\n\n")
        append("你可以先补答案，也可以继续交卷。")
    }
}
