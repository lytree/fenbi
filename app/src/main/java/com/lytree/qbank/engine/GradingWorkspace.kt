package com.lytree.qbank.engine

import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.GradingSpec
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ReviewStatus

/** 报告成绩口径：客观分、已确认主观分与待评数量分开，避免把暂计当最终分。 */
data class ScoreBreakdown(
    val objectiveEarned: Double,
    val objectiveFull: Double,
    val subjectiveConfirmedEarned: Double,
    val subjectiveConfirmedFull: Double,
    val pendingReviewCount: Int,
    val pendingKeyCount: Int,
    val totalCount: Int,
    val answeredCount: Int,
    val pendingSubjectiveFull: Double
) {
    /** 未确认主观题按 0 暂计；仅用于报告明确标注的“暂计总分”。 */
    val provisionalTotal: Double get() = objectiveEarned + subjectiveConfirmedEarned
    val confirmedFull: Double get() = objectiveFull + subjectiveConfirmedFull
    val allFull: Double get() = objectiveFull + subjectiveConfirmedFull + pendingSubjectiveFull

    companion object {
        fun from(record: ExamRecord): ScoreBreakdown {
            var objectiveEarned = 0.0
            var objectiveFull = 0.0
            var subjectiveEarned = 0.0
            var subjectiveFull = 0.0
            var pendingFull = 0.0
            var pending = 0
            // 待复核题的满分单列，避免把未确认的建议分或空值计入已评主观题。
            record.results.forEach { r ->
                val subjective = r.question.type == QuestionType.SUBJECTIVE
                if (!subjective) {
                    objectiveEarned += r.earned
                    objectiveFull += r.full
                } else if (r.reviewStatus == ReviewStatus.CONFIRMED.code && r.selfEarned != null) {
                    subjectiveEarned += r.selfEarned
                    subjectiveFull += r.full
                } else if (r.pendingReview) {
                    pending++
                    pendingFull += r.full
                }
            }
            return ScoreBreakdown(
                objectiveEarned = objectiveEarned,
                objectiveFull = objectiveFull,
                subjectiveConfirmedEarned = subjectiveEarned,
                subjectiveConfirmedFull = subjectiveFull,
                pendingReviewCount = pending,
                pendingKeyCount = record.pendingCount,
                totalCount = record.totalCount,
                answeredCount = record.answeredCount,
                pendingSubjectiveFull = pendingFull
            )
        }
    }
}

/** 人工评分台的一道题及其量表；分数以字符串输入保存，空串与 0 严格区分。 */
data class GradingDraft(
    val questionId: Long,
    val maxScore: Double,
    val rubric: List<com.lytree.qbank.data.model.RubricDimension>,
    val scoreText: String = "",
    val dimensionTexts: Map<String, String> = emptyMap()
) {
    val isRubric: Boolean get() = rubric.isNotEmpty()

    fun validationError(): String? {
        if (maxScore <= 0.0) return "本题满分必须大于 0"
        if (isRubric) {
            val maxTotal = rubric.sumOf { it.maxScore }
            if (kotlin.math.abs(maxTotal - maxScore) > 1e-6) {
                return "量表满分合计 ${fmt(maxTotal)} 与题目满分 ${fmt(maxScore)} 不一致"
            }
            rubric.forEach { d ->
                val raw = dimensionTexts[d.id]?.trim().orEmpty()
                if (raw.isEmpty()) return "请填写「${d.text.ifBlank { d.id }}」的得分"
                val value = raw.toDoubleOrNull() ?: return "「${d.text.ifBlank { d.id }}」不是有效数字"
                if (!value.isFinite() || value < 0.0 || value > d.maxScore + 1e-9) {
                    return "「${d.text.ifBlank { d.id }}」得分必须在 0 到 ${fmt(d.maxScore)} 之间"
                }
            }
            return null
        }
        val raw = scoreText.trim()
        // 空白表示还没评分，显式输入 0 才能确认零分。
        if (raw.isEmpty()) return "请输入得分；0 分需明确填写 0"
        val value = raw.toDoubleOrNull() ?: return "得分不是有效数字"
        if (!value.isFinite() || value < 0.0 || value > maxScore + 1e-9) {
            return "得分必须在 0 到 ${fmt(maxScore)} 之间"
        }
        return null
    }

    /** 校验通过后给 DB 的值；量表模式只传维度分，由 DB 汇总。 */
    fun score(): Double? = scoreText.trim().toDoubleOrNull()
    fun rubricScores(): Map<String, Double>? =
        if (!isRubric) null else rubric.associate { it.id to (dimensionTexts[it.id]?.trim()?.toDouble() ?: 0.0) }

    fun total(): Double = if (isRubric) rubric.sumOf { dimensionTexts[it.id]?.trim()?.toDoubleOrNull() ?: 0.0 }
    else scoreText.trim().toDoubleOrNull() ?: 0.0

    companion object {
        fun from(result: AnswerResult): GradingDraft {
            val rubric = GradingSpec.fromJson(result.question.gradingJson)?.rubric.orEmpty()
            val confirmed = result.reviewStatus == ReviewStatus.CONFIRMED.code && result.selfEarned != null
            val savedDimensions = buildMap {
                val raw = result.rubricScoresJson
                if (!raw.isNullOrBlank()) {
                    runCatching {
                        val json = org.json.JSONObject(raw)
                        rubric.forEach { d ->
                            if (json.has(d.id)) put(d.id, fmt(json.optDouble(d.id)))
                        }
                    }
                }
            }
            return GradingDraft(
                questionId = result.question.id,
                maxScore = result.full,
                rubric = emptyList(), // 新评分统一填写整题分；历史逐点建议另行展示。
                scoreText = if (confirmed) fmt(result.selfEarned!!) else "",
                dimensionTexts = savedDimensions
            )
        }

        fun fmt(value: Double): String =
            if (value % 1.0 == 0.0) value.toInt().toString() else String.format(java.util.Locale.US, "%.2f", value)
    }
}

object GradingWorkspace {
    /** 只列已作答且有评分必要的主观题；已确认题也允许返回修改。 */
    fun gradable(record: ExamRecord): List<AnswerResult> = record.results.filter {
        it.question.type == QuestionType.SUBJECTIVE && (it.userAnswer.isNotBlank() || it.serverRev > 0 && (it.pendingReview || it.reviewStatus == ReviewStatus.CONFIRMED.code && it.selfEarned != null)) && it.full.isFinite() && it.full > 0
    }

    fun needsReview(result: AnswerResult): Boolean = result.question.type == QuestionType.SUBJECTIVE && (result.userAnswer.isNotBlank() || result.serverRev > 0 && result.pendingReview) && result.full.isFinite() && result.full > 0 && result.reviewStatus != ReviewStatus.CONFIRMED.code && (result.pendingReview || result.pending)

    fun pendingOnly(record: ExamRecord): List<AnswerResult> = gradable(record).filter(::needsReview)

    fun indexOf(records: List<AnswerResult>, questionId: Long): Int =
        records.indexOfFirst { it.question.id == questionId }
}
