package com.lytree.qbank.ui.study

import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.db.StudyOverview
import com.lytree.qbank.data.model.ExamRecord
import java.time.LocalDate
import java.time.ZoneId

/**
 * 学习中心额外的只读聚合。
 *
 * 这些查询不改变记录/判分状态；待评只看已交卷记录，不能把未完成会话或主观题
 * 自动算作错题。复用 [QBankDb.recordById] 所在的记录映射，避免另维护一套字段。
 */
internal data class StudyRecordFilter(
    val paperId: Long = 0L,
    /** 只看 started_at >= since 的记录；0 表示不限时间。 */
    val since: Long = 0L,
    /** 只看 started_at < until 的记录（按天取某一天时用来卡住当天 24 点）；0 表示不限。 */
    val until: Long = 0L,
) {
    val active: Boolean get() = paperId > 0 || since > 0 || until > 0
}

/** 一天的学习汇总：学习记录页按天展示，今天由学习中心首页自己展示。 */
internal data class StudyDaySummary(
    val date: LocalDate,
    /** 当天开始的练习场次（含未交卷） */
    val sessions: Int = 0,
    /** 其中已交卷的场次 */
    val doneSessions: Int = 0,
    /** 当天作答过的题数（草稿也会计入） */
    val answered: Int = 0,
    /** 已判分题数：正确率分母，不含待评 */
    val graded: Int = 0,
    val correct: Int = 0,
    /** 当天各场记录里的用时合计 */
    val durationSec: Int = 0,
) {
    /** 正确率百分比；没有已判分作答时返回 -1，界面据此隐藏这一项 */
    val accuracy: Int get() = if (graded > 0) correct * 100 / graded else -1
}

internal object StudyCenterQueries {

    fun countPendingGrading(db: QBankDb): Int {
        val sql = """
            SELECT COUNT(DISTINCT r.id) FROM active_records r
            WHERE IFNULL(r.status, '') = 'done'
              AND IFNULL(r.submitted_at, 0) > 0
              AND (
                  IFNULL(r.grading_status, '') = 'pending_review'
                  OR EXISTS (
                      SELECT 1 FROM record_answers ra
                      WHERE ra.record_id = r.id
                        AND (IFNULL(ra.pending_review, 0) = 1 OR IFNULL(ra.pending, 0) = 1)
                  )
              )
        """.trimIndent()
        db.readableDatabase.rawQuery(sql, null).use { c ->
            return if (c.moveToFirst()) c.getInt(0) else 0
        }
    }

    fun pendingRecordIds(db: QBankDb, limit: Int, offset: Int): List<Long> {
        val sql = """
            SELECT DISTINCT r.id FROM active_records r
            WHERE IFNULL(r.status, '') = 'done'
              AND IFNULL(r.submitted_at, 0) > 0
              AND (
                  IFNULL(r.grading_status, '') = 'pending_review'
                  OR EXISTS (
                      SELECT 1 FROM record_answers ra
                      WHERE ra.record_id = r.id
                        AND (IFNULL(ra.pending_review, 0) = 1 OR IFNULL(ra.pending, 0) = 1)
                  )
              )
            ORDER BY r.id DESC
            LIMIT ? OFFSET ?
        """.trimIndent()
        db.readableDatabase.rawQuery(
            sql,
            arrayOf(limit.coerceAtLeast(1).toString(), offset.coerceAtLeast(0).toString()),
        ).use { c ->
            return buildList { while (c.moveToNext()) add(c.getLong(0)) }
        }
    }

    fun countRecords(db: QBankDb, filter: StudyRecordFilter): Int {
        val (where, args) = recordFilterWhere(filter)
        return db.readableDatabase.rawQuery(
            "SELECT COUNT(*) FROM active_records r $where", args.toTypedArray(),
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }
    }

    fun recordIds(db: QBankDb, filter: StudyRecordFilter, limit: Int, offset: Int): List<Long> {
        val (where, args) = recordFilterWhere(filter)
        val sql = "SELECT r.id FROM active_records r $where ORDER BY r.id DESC LIMIT ? OFFSET ?"
        db.readableDatabase.rawQuery(
            sql,
            (args + limit.coerceAtLeast(1).toString() + offset.coerceAtLeast(0).toString()).toTypedArray(),
        ).use { c -> return buildList { while (c.moveToNext()) add(c.getLong(0)) } }
    }

    private fun recordFilterWhere(filter: StudyRecordFilter): Pair<String, List<String>> {
        val clauses = ArrayList<String>()
        val args = ArrayList<String>()
        // 虚拟卷（整组重练等）的 paperId 为负数，不按具体试卷过滤；选择具体卷时只匹配该卷。
        if (filter.paperId > 0) {
            clauses.add("r.paper_id = ?")
            args.add(filter.paperId.toString())
        }
        if (filter.since > 0) {
            clauses.add("r.started_at >= ?")
            args.add(filter.since.toString())
        }
        if (filter.until > 0) {
            clauses.add("r.started_at < ?")
            args.add(filter.until.toString())
        }
        return (if (clauses.isEmpty()) "" else "WHERE " + clauses.joinToString(" AND ")) to args
    }

    /**
     * 按天汇总：先取每天开始的场次与用时，再把当天所有作答挂到同一天上。
     *
     * 日期用 `started_at`（本地时区）归属，和首页「今日已练」同一口径；
     * 作答题数含草稿，正确率只看已判分（待评不计入分母）。
     */
    fun daySummaries(db: QBankDb): List<StudyDaySummary> {
        val days = LinkedHashMap<LocalDate, StudyDaySummary>()
        db.readableDatabase.rawQuery(
            """SELECT date(r.started_at / 1000, 'unixepoch', 'localtime') AS d,
                      COUNT(*),
                      SUM(CASE WHEN IFNULL(r.status, '') = 'done' THEN 1 ELSE 0 END),
                      IFNULL(SUM(IFNULL(r.duration_sec, 0)), 0)
               FROM active_records r
               WHERE IFNULL(r.started_at, 0) > 0
               GROUP BY d
               ORDER BY d DESC""",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                val date = parseLocalDate(c.getString(0)) ?: continue
                days[date] = StudyDaySummary(
                    date = date,
                    sessions = c.getInt(1),
                    doneSessions = c.getInt(2),
                    durationSec = c.getInt(3),
                )
            }
        }
        db.readableDatabase.rawQuery(
            """SELECT d,
                      COUNT(*) AS answered,
                      SUM(CASE WHEN pending = 0 THEN 1 ELSE 0 END) AS graded,
                      SUM(CASE WHEN pending = 0 AND correct = 1 THEN 1 ELSE 0 END) AS correct
               FROM (
                   SELECT date(r.started_at / 1000, 'unixepoch', 'localtime') AS d,
                          ra.record_id, ra.question_id,
                          (IFNULL(ra.pending, 0) = 1 OR IFNULL(ra.pending_review, 0) = 1) AS pending,
                          IFNULL(ra.correct, 0) AS correct
                   FROM record_answers ra JOIN active_records r ON r.id = ra.record_id
                   WHERE IFNULL(TRIM(ra.user_answer), '') <> ''
                     AND IFNULL(r.started_at, 0) > 0
                   UNION
                   SELECT date(r.started_at / 1000, 'unixepoch', 'localtime') AS d,
                          da.record_id, da.question_id,
                          1 AS pending,
                          0 AS correct
                   FROM draft_answers da JOIN active_records r ON r.id = da.record_id
                   WHERE IFNULL(TRIM(da.user_answer), '') <> ''
                     AND IFNULL(r.started_at, 0) > 0
               )
               GROUP BY d""",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                val date = parseLocalDate(c.getString(0)) ?: continue
                val prev = days[date] ?: StudyDaySummary(date = date)
                days[date] = prev.copy(
                    answered = c.getInt(1),
                    graded = c.getInt(2),
                    correct = c.getInt(3),
                )
            }
        }
        return days.values.sortedByDescending { it.date }
    }

    /** 某一天的全部练习记录（新 → 旧），学习记录页展开一天时取 */
    fun dayRecords(db: QBankDb, date: LocalDate): List<ExamRecord> {
        val zone = ZoneId.systemDefault()
        val since = date.atStartOfDay(zone).toInstant().toEpochMilli()
        val until = date.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
        return recordIds(db, StudyRecordFilter(since = since, until = until), 200, 0)
            .mapNotNull(db::recordById)
    }

    private fun parseLocalDate(raw: String?): LocalDate? =
        raw?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
}

internal fun QBankDb.studyRecordCount(filter: StudyRecordFilter): Int =
    StudyCenterQueries.countRecords(this, filter)

internal fun QBankDb.studyRecords(
    filter: StudyRecordFilter,
    limit: Int,
    offset: Int,
): List<ExamRecord> = StudyCenterQueries.recordIds(this, filter, limit, offset).mapNotNull(::recordById)

internal fun QBankDb.studyPendingGradingCount(): Int = StudyCenterQueries.countPendingGrading(this)

internal fun QBankDb.studyPendingGradingRecords(limit: Int, offset: Int): List<ExamRecord> =
    StudyCenterQueries.pendingRecordIds(this, limit, offset).mapNotNull(::recordById)

internal fun QBankDb.studyDaySummaries(): List<StudyDaySummary> = StudyCenterQueries.daySummaries(this)

internal fun QBankDb.studyDayRecords(date: LocalDate): List<ExamRecord> =
    StudyCenterQueries.dayRecords(this, date)

/** A header request keeps only the database and an immutable resource flag, never a Fragment. */
internal class StudyHeaderQuery(private val db: QBankDb, private val reviewTasksEnabled: Boolean) {
    fun load(): StudyHeaderData = StudyHeaderData(
        overview = db.studyOverview(),
        pendingCount = db.studyPendingGradingCount(),
        dueCount = if (reviewTasksEnabled) db.reviewQuestionIds("due").size else 0,
        wrongIds = db.wrongQuestionIds(db.reviewPreference("includePartialWrong", "1") == "1"),
    )
}

internal data class StudyHeaderData(
    val overview: StudyOverview,
    val pendingCount: Int,
    val dueCount: Int,
    val wrongIds: List<Long>,
)
