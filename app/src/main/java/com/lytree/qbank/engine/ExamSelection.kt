package com.lytree.qbank.engine

import com.lytree.qbank.data.model.Question
import kotlin.random.Random

/** 新会话的抽题配置；[count] <= 0 表示全部。 */
data class ExamSelectionOptions(
    val randomOrder: Boolean = false,
    val count: Int = 0,
    val unansweredOnly: Boolean = false,
)

object ExamSelection {
    /**
     * 先去掉已答题，再由 [ExamOrder] 对剩余题目分组随机，避免已答题占用抽题名额。
     * 数量上限按小题计算，最后一组材料可能只保留前几题。
     */
    fun select(
        source: List<Question>,
        answeredIds: Set<Long>,
        options: ExamSelectionOptions,
        random: Random = Random.Default,
    ): List<Question> {
        val filtered = if (options.unansweredOnly) {
            source.filter { it.id !in answeredIds }
        } else {
            source
        }
        val ordered = if (options.randomOrder) ExamOrder.groupedRandom(filtered, random) else filtered
        return if (options.count > 0) ordered.take(options.count) else ordered
    }
}
