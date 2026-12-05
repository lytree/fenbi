package com.lytree.qbank.engine

import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord

/** 报告题格/解析范围筛选；返回原卷下标，不复制或重排历史成绩。 */
object ReportQuestionFilter {
    const val ALL = 0
    const val WRONG = 1
    const val PENDING = 2
    const val FAVORITE = 3
    const val MARKED = 4

    fun indices(
        record: ExamRecord,
        filter: Int,
        favoriteIds: Set<Long>
    ): List<Int> = record.results.indices.filter { i ->
        val r = record.results[i]
        matches(r, record.marked, favoriteIds, filter)
    }

    fun matches(
        r: AnswerResult,
        marked: Set<Long>,
        favoriteIds: Set<Long>,
        filter: Int
    ): Boolean = when (filter) {
        WRONG -> !r.pending && !r.pendingReview && r.userAnswer.isNotBlank() && !r.correct
        PENDING -> r.pendingReview
        FAVORITE -> r.question.id in favoriteIds
        MARKED -> r.question.id in marked
        else -> true
    }
}
