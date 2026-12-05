package com.lytree.qbank.engine

import com.lytree.qbank.data.model.PaperStructure
import android.content.Context
import com.lytree.qbank.data.model.Question
import kotlin.random.Random

/**
 * 练习题目顺序。随机以“大类 + 连续材料组”为单位，避免同一则材料的小题被拆散；
 * 生成的 ID 序列随草稿保存，续做时必须与当前题目集合完全匹配才恢复。
 */
object ExamOrder {
    private const val PREFS = "exam_order"
    private const val KEY_PREFIX = "order_"

    fun load(context: Context, paperId: Long, scope: String, source: List<Question>): List<Question>? {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_PREFIX + paperId + "_" + scope, null)
        return restore(source, raw)
    }

    fun save(context: Context, paperId: Long, scope: String, questions: List<Question>) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY_PREFIX + paperId + "_" + scope, encode(questions)).apply()
    }

    fun clear(context: Context, paperId: Long, scope: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .remove(KEY_PREFIX + paperId + "_" + scope).apply()
    }

    fun groupedRandom(source: List<Question>, random: Random = Random.Default): List<Question> {
        if (source.size < 2) return source.toList()
        val structure = PaperStructure(source)
        return structure.sections.shuffled(random).flatMap { section ->
            section.groups.shuffled(random).flatMap { group -> group.questions }
        }
    }

    fun encode(questions: List<Question>): String =
        questions.joinToString(",") { it.id.toString() }

    fun restore(source: List<Question>, saved: String?): List<Question>? {
        if (saved.isNullOrBlank()) return null
        val ids = saved.split(',').mapNotNull { it.trim().toLongOrNull() }
        if (ids.size != source.size || ids.toSet().size != ids.size) return null
        val byId = source.associateBy { it.id }
        if (ids.any { it !in byId }) return null
        return ids.map { byId.getValue(it) }
    }

    private const val POSITION_PREFS = "exam_position"
    private const val POSITION_VERSION = 1

    /** 最后阅读位置绑定草稿记录，只存题目 id，不存可能变化的列表下标。 */
    fun savePosition(context: Context, paperId: Long, scope: String, recordId: Long, questionId: Long) {
        if (paperId <= 0 || recordId <= 0 || questionId <= 0) return
        context.getSharedPreferences(POSITION_PREFS, Context.MODE_PRIVATE).edit()
            .putInt("version", POSITION_VERSION)
            .putLong(positionKey(paperId, scope, recordId), questionId)
            .apply()
    }

    fun restorePosition(
        context: Context, paperId: Long, scope: String, recordId: Long,
        validQuestionIds: Set<Long>
    ): Long? {
        if (paperId <= 0 || recordId <= 0) return null
        val prefs = context.getSharedPreferences(POSITION_PREFS, Context.MODE_PRIVATE)
        if (prefs.getInt("version", 0) != POSITION_VERSION) return null
        val id = prefs.getLong(positionKey(paperId, scope, recordId), 0L)
        return id.takeIf { it > 0 && it in validQuestionIds }
    }

    fun clearPosition(context: Context, paperId: Long, scope: String, recordId: Long) {
        if (paperId <= 0 || recordId <= 0) return
        context.getSharedPreferences(POSITION_PREFS, Context.MODE_PRIVATE).edit()
            .remove(positionKey(paperId, scope, recordId)).apply()
    }

    private fun positionKey(paperId: Long, scope: String, recordId: Long) =
        "p${paperId}_s${scope.length}_${scope.hashCode()}_r$recordId"
}
