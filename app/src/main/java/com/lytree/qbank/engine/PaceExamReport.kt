package com.lytree.qbank.engine

import org.json.JSONArray
import org.json.JSONObject
import java.math.BigDecimal

/** Normalize a latest parent score explicitly; unanswered and missing are different. */
data class PaceLatestAnswer(
    val position: Int,
    val questionGid: String,
    val answered: Boolean?,
    val correct: Boolean? = null,
    val partial: Boolean = false,
    val pending: Boolean = false,
    val pendingReview: Boolean = false,
    val rev: Int? = null,
)
data class PaceReportParent(
    val recordGid: String,
    val deleted: Boolean = false,
    val answers: List<PaceLatestAnswer>,
)
enum class PaceGrade(val wireName: String) {
    CORRECT("correct"), WRONG("wrong"), PARTIAL("partial"), PENDING("pending"),
    UNANSWERED("unanswered"), MISSING("missing"),
}
data class PaceReportRow(
    val position: Int, val number: Int, val questionGid: String, val sectionKey: String,
    val durationMs: Long?, val overTime: Boolean?, val answered: Boolean?, val grade: PaceGrade,
)
/**
 * All category arrays are zero-based positions; row.number is the displayed one-based number.
 * actualMs and remainingMs stay unknown if even one item's duration is unknown.
 * knownMs is only the known contribution; correctRate denominator is answered-and-graded,
 * including partial scores, while partial stays outside the four quadrants.
 */
data class PaceReportSection(
    val key: String, val name: String, val budgetMs: Long, val actualMs: Long?, val knownMs: Long,
    val remainingMs: Long?, val questionCount: Int, val answeredCount: Int, val gradedCount: Int,
    val correctRate: Double?, val correctNormal: List<Int>, val correctOvertime: List<Int>,
    val wrongNormal: List<Int>, val wrongOvertime: List<Int>, val unanswered: List<Int>,
    val pending: List<Int>, val partial: List<Int>, val missingAnswer: List<Int>, val unknownTime: List<Int>,
    val overtime: List<Int>, val rows: List<PaceReportRow>,
)
data class PaceExamReport(
    val recordGid: String, val activeMs: Long?, val navigationMs: Long?, val sections: List<PaceReportSection>,
) {
    /** Deterministic projection also used by shared parity tests. Not a persisted/wire entity. */
    fun toJson(): JSONObject = JSONObject().apply {
        put("recordGid", recordGid)
        put("activeMs", activeMs ?: JSONObject.NULL)
        put("navigationMs", navigationMs ?: JSONObject.NULL)
        put("sections", JSONArray(sections.map { s -> JSONObject().apply {
            put("key", s.key)
            put("name", s.name)
            put("budgetMs", s.budgetMs)
            put("actualMs", s.actualMs ?: JSONObject.NULL)
            put("knownMs", s.knownMs)
            put("remainingMs", s.remainingMs ?: JSONObject.NULL)
            put("questionCount", s.questionCount)
            put("answeredCount", s.answeredCount)
            put("gradedCount", s.gradedCount)
            put("correctRate", s.correctRate ?: JSONObject.NULL)
            put("correctNormal", JSONArray(s.correctNormal))
            put("correctOvertime", JSONArray(s.correctOvertime))
            put("wrongNormal", JSONArray(s.wrongNormal))
            put("wrongOvertime", JSONArray(s.wrongOvertime))
            put("unanswered", JSONArray(s.unanswered))
            put("pending", JSONArray(s.pending))
            put("partial", JSONArray(s.partial))
            put("missingAnswer", JSONArray(s.missingAnswer))
            put("unknownTime", JSONArray(s.unknownTime))
            put("overtime", JSONArray(s.overtime))
            put("rows", JSONArray(s.rows.map { row -> JSONObject().apply {
                put("position", row.position)
                put("number", row.number)
                put("questionGid", row.questionGid)
                put("sectionKey", row.sectionKey)
                put("durationMs", row.durationMs ?: JSONObject.NULL)
                put("overTime", row.overTime ?: JSONObject.NULL)
                put("answered", row.answered ?: JSONObject.NULL)
                put("grade", row.grade.wireName)
            } }))
        } }))
    }
}

/** Read-only M4 report rules. Reclassification always reads the latest parent, never rewrites timing. */
object PaceExamReportRules {
    private const val MAX_MS = 9_007_199_254_740_991L
    private const val MAX_ITEMS = 1000

    fun build(result: JSONObject?, parent: PaceReportParent?): PaceExamReport? {
        if (result == null || result.has("deletedAt") || parent == null || parent.deleted ||
            parent.recordGid != result.opt("recordGid")) return null
        val recordGid = text(result, "recordGid")
        require(number(result, "schemaVersion", 1, 1) == 1L)
        val activeMs = duration(result, "activeMs")
        val navigationMs = duration(result, "navigationMs")
        val profile = result.getJSONObject("profileSnapshot")
        require(number(profile, "schemaVersion", 1, 1) == 1L)
        val sectionArray = profile.getJSONArray("sections")
        require(sectionArray.length() in 1..MAX_ITEMS)
        val sections = linkedMapOf<String, PaceExamSection>()
        repeat(sectionArray.length()) { i ->
            val s = sectionArray.getJSONObject(i)
            val section = PaceExamSection(text(s, "key"), text(s, "name"),
                number(s, "budgetSec", 1, Int.MAX_VALUE.toLong()).toInt())
            require(sections.put(section.key, section) == null)
        }
        val questionArray = result.getJSONArray("questionMap")
        require(questionArray.length() in 1..MAX_ITEMS)
        val map = linkedMapOf<Int, PaceExamQuestion>()
        repeat(questionArray.length()) { i ->
            val q = questionArray.getJSONObject(i)
            val question = PaceExamQuestion(number(q, "position", 0, questionArray.length().toLong() - 1).toInt(),
                text(q, "questionGid"), text(q, "sectionKey"))
            require(question.sectionKey in sections && map.put(question.position, question) == null)
        }
        val items = result.getJSONArray("itemTimes")
        require(items.length() == map.size)
        val times = linkedMapOf<Int, Long?>()
        repeat(items.length()) { i ->
            val item = items.getJSONObject(i)
            val position = number(item, "position", 0, map.size.toLong() - 1).toInt()
            require(!times.containsKey(position) && map.getValue(position).questionGid == text(item, "questionGid"))
            times[position] = duration(item, "durationMs")
        }
        val knownWhole = times.values.fold(navigationMs ?: 0L) { sum, value -> checkedAdd(sum, value ?: 0) }
        val wholeKnown = navigationMs != null && times.values.all { it != null }
        require(if (wholeKnown) activeMs == knownWhole else activeMs == null || activeMs >= knownWhole)
        // Never alias two positions sharing the same questionGid or guess an absent answer.
        val answers = parent.answers.groupBy { it.position to it.questionGid }
        val reportSections = sections.values.map { section ->
            val questions = map.values.filter { it.sectionKey == section.key }.sortedBy { it.position }
            require(questions.isNotEmpty())
            val rows = questions.map { q ->
                val durationMs = times.getValue(q.position)
                val rating = latest(answers[q.position to q.questionGid].orEmpty())
                PaceReportRow(q.position, q.position + 1, q.questionGid, section.key, durationMs,
                    PaceExamTimer.isOverTarget(durationMs, section.budgetSec, questions.size), rating.first, rating.second)
            }
            fun positions(predicate: (PaceReportRow) -> Boolean): List<Int> =
                rows.filter(predicate).map { it.position }
            val budgetMs = section.budgetSec.toLong() * 1000
            val knownMs = rows.fold(0L) { sum, row -> checkedAdd(sum, row.durationMs ?: 0) }
            val actualMs = if (rows.any { it.durationMs == null }) null else knownMs
            val graded = rows.count { it.grade in setOf(PaceGrade.CORRECT, PaceGrade.WRONG, PaceGrade.PARTIAL) }
            val correct = rows.count { it.grade == PaceGrade.CORRECT }
            PaceReportSection(section.key, section.name, budgetMs, actualMs, knownMs, actualMs?.let { budgetMs - it },
                rows.size, rows.count { it.answered == true }, graded, if (graded > 0) correct.toDouble() / graded else null,
                positions { it.grade == PaceGrade.CORRECT && it.overTime == false },
                positions { it.grade == PaceGrade.CORRECT && it.overTime == true },
                positions { it.grade == PaceGrade.WRONG && it.overTime == false },
                positions { it.grade == PaceGrade.WRONG && it.overTime == true },
                positions { it.grade == PaceGrade.UNANSWERED },
                positions { it.grade == PaceGrade.PENDING },
                positions { it.grade == PaceGrade.PARTIAL },
                positions { it.grade == PaceGrade.MISSING },
                positions { it.durationMs == null },
                positions { it.overTime == true }, rows)
        }
        return PaceExamReport(recordGid, activeMs, navigationMs, reportSections)
    }

    private fun latest(answers: List<PaceLatestAnswer>): Pair<Boolean?, PaceGrade> {
        if (answers.isEmpty()) return null to PaceGrade.MISSING
        val rev = answers.maxOf { it.rev?.coerceAtLeast(0) ?: 0 }
        val states = answers.filter { (it.rev?.coerceAtLeast(0) ?: 0) == rev }.map { a ->
            when {
                a.answered == null -> null to PaceGrade.MISSING
                a.answered == false -> false to PaceGrade.UNANSWERED
                a.pending || a.pendingReview -> true to PaceGrade.PENDING
                a.partial -> true to PaceGrade.PARTIAL
                a.correct == true -> true to PaceGrade.CORRECT
                a.correct == false -> true to PaceGrade.WRONG
                else -> true to PaceGrade.MISSING
            }
        }
        return if (states.all { it == states.first() }) states.first() else null to PaceGrade.MISSING
    }

    private fun text(o: JSONObject, key: String): String = (o.get(key) as? String)
        ?.also { require(it.isNotBlank() && it.length <= 160) } ?: error("Invalid field: $key")
    private fun duration(o: JSONObject, key: String): Long? =
        if (o.get(key) == JSONObject.NULL) null else number(o, key, 0, MAX_MS)
    private fun number(o: JSONObject, key: String, minimum: Long, maximum: Long): Long {
        val value = o.get(key) as? Number ?: error("Invalid integer: $key")
        return BigDecimal(value.toString()).longValueExact().also { require(it in minimum..maximum) }
    }
    private fun checkedAdd(a: Long, b: Long): Long {
        require(a in 0..MAX_MS && b in 0..(MAX_MS - a))
        return a + b
    }
}
