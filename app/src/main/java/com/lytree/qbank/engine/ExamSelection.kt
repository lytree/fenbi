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
     * 在固化题集前筛选题目。随机只打乱题目顺序，材料组内部顺序由 [ExamOrder] 保持。
     * 这里不能按材料拆分，否则同一材料的小题可能被截断到不同场次。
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
