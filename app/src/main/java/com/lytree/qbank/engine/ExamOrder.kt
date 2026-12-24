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

    /**
     * 按客户端会话 id 存取题序：随机顺序、范围和续做都绑定同一场会话，
     * 不再用 `paperId + scope` 让同卷的多次重练互相串题序。
     */
    fun loadSession(context: Context, sessionKey: String, source: List<Question>): List<Question>? {
        if (sessionKey.isBlank()) return null
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_PREFIX + "session_" + sessionKey, null)
        return restore(source, raw)
    }

    fun saveSession(context: Context, sessionKey: String, questions: List<Question>) {
        if (sessionKey.isBlank()) return
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY_PREFIX + "session_" + sessionKey, encode(questions)).apply()
    }

    fun clearSession(context: Context, sessionKey: String) {
        if (sessionKey.isBlank()) return
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .remove(KEY_PREFIX + "session_" + sessionKey).apply()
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

    /** 会话级最后位置：同卷不同会话（整卷 / 重练 / 错题）各存各的。 */
    fun saveSessionPosition(
        context: Context, sessionKey: String, recordId: Long, questionId: Long,
    ) {
        if (sessionKey.isBlank() || recordId <= 0 || questionId <= 0) return
        context.getSharedPreferences(POSITION_PREFS, Context.MODE_PRIVATE).edit()
            .putInt("version", POSITION_VERSION)
            .putLong(sessionPositionKey(sessionKey, recordId), questionId)
            .apply()
    }

    fun restoreSessionPosition(
        context: Context, sessionKey: String, recordId: Long, validQuestionIds: Set<Long>,
    ): Long? {
        if (sessionKey.isBlank() || recordId <= 0) return null
        val prefs = context.getSharedPreferences(POSITION_PREFS, Context.MODE_PRIVATE)
        if (prefs.getInt("version", 0) != POSITION_VERSION) return null
        val id = prefs.getLong(sessionPositionKey(sessionKey, recordId), 0L)
        return id.takeIf { it > 0 && it in validQuestionIds }
    }

    fun clearSessionPosition(context: Context, sessionKey: String, recordId: Long) {
        if (sessionKey.isBlank() || recordId <= 0) return
        context.getSharedPreferences(POSITION_PREFS, Context.MODE_PRIVATE).edit()
            .remove(sessionPositionKey(sessionKey, recordId)).apply()
    }

    private fun sessionPositionKey(sessionKey: String, recordId: Long) =
        "sess_${sessionKey.length}_${sessionKey.hashCode()}_r$recordId"

    private fun positionKey(paperId: Long, scope: String, recordId: Long) =
        "p${paperId}_s${scope.length}_${scope.hashCode()}_r$recordId"
}
