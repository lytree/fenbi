/**
 * 学习中心统计与记录筛选的纯函数。
 *
 * 口径与 Android `StudyCenterQueries` / `StudyOverview` 对齐：
 * - 今日已练 = 今天开始的记录里已作答的题数（含未交卷草稿，Web 端只拿得到记录汇总）；
 * - 今日正确率分母只算已判分且非待评的答案，避免待评主观题把分母抬高；
 * - 连续天数从今天或昨天往前数，只有相邻本地日期才累加；
 * - 待评按记录数统计，与 Android 的 `countPendingGrading` 一致。
 *
 * 这里不读 localStorage / 不请求接口，记录与复习投影由调用方传入，测试可直接给 fixtures。
 */
import type { LearningRecordSummary } from './learning-api'
import type { ReviewData } from './review'
import { queryReview } from './review'

export interface LearningStats {
  /** 今日开始的记录中已作答题数 */
  todayAnswered: number
  /** 今日已判分（不含待评 / 待核）的题数 */
  todayGraded: number
  todayCorrect: number
  /** 0..1，无已判分题时为 0 */
  todayAccuracy: number
  streakDays: number
  /** 复习投影里 active 且最近结果为错 / 部分分 */
  wrong: number
  favorites: number
  due: number
  /** 已交卷且仍有待评的记录数（Android 同口径） */
  pendingRecords: number
  /** 待评题数，供文案展示；不替代记录数 */
  pendingQuestions: number
  doneSessions: number
  answeredTotal: number
  /** 累计正确率：correct / answered，与 Android `StudyOverview.correctRate` 一致 */
  correctRate: number
}

export type RecordTimeFilter = 'all' | '7d' | '30d'

export interface RecordFilter {
  search?: string
  paper?: string
  time?: RecordTimeFilter
  pendingOnly?: boolean
}

const DAY_MS = 24 * 60 * 60 * 1000

/** 本地日历日键（YYYY-MM-DD），与 Android 的 `date(...,'localtime')` 同口径。 */
export function localDayKey(value: number | Date): string {
  const d = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(d.getTime())) return ''
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function shiftDayKey(key: string, delta: number): string {
  const [y, m, d] = key.split('-').map(Number)
  if (!y || !m || !d) return ''
  return localDayKey(new Date(y, m - 1, d + delta))
}

/**
 * 连续学习天数：今天或昨天有记录才算连着，然后向前逐日匹配。
 * 同日多条记录只算一天，日期乱序不影响结果。
 */
export function streakDaysOf(timestamps: number[], now = Date.now()): number {
  const days = new Set(timestamps.filter((t) => Number.isFinite(t) && t > 0).map(localDayKey))
  const today = localDayKey(now)
  let cursor = days.has(today) ? today : days.has(shiftDayKey(today, -1)) ? shiftDayKey(today, -1) : ''
  let streak = 0
  while (cursor && days.has(cursor)) {
    streak += 1
    cursor = shiftDayKey(cursor, -1)
  }
  return streak
}

function isPending(record: LearningRecordSummary): boolean {
  return record.gradingStatus === 'pending_review'
    || record.pendingReview > 0
    || record.pendingAnswer > 0
}

export function computeLearningStats(
  records: LearningRecordSummary[],
  review: ReviewData,
  now = Date.now(),
): LearningStats {
  const today = localDayKey(now)
  let todayAnswered = 0
  let todayGraded = 0
  let todayCorrect = 0
  let answeredTotal = 0
  let correctTotal = 0
  let doneSessions = 0
  let pendingRecords = 0
  let pendingQuestions = 0

  for (const record of records) {
    const answered = Math.max(0, record.answered || 0)
    answeredTotal += answered
    correctTotal += Math.max(0, record.correct || 0)
    if (record.status === 'done') doneSessions += 1
    const pending = isPending(record)
    if (record.status === 'done' && pending) {
      pendingRecords += 1
      pendingQuestions += Math.max(0, record.pendingReview || 0)
    }
    const started = record.startedAt || record.submittedAt
    if (localDayKey(started) !== today) continue
    todayAnswered += answered
    // 总分母只保留已判分题；pendingAnswer（缺答案待核对）同样不计入。
    todayGraded += Math.max(0, answered - (record.pendingReview || 0) - (record.pendingAnswer || 0))
    todayCorrect += Math.max(0, record.correct || 0)
  }

  return {
    todayAnswered,
    todayGraded,
    todayCorrect,
    todayAccuracy: todayGraded > 0 ? todayCorrect / todayGraded : 0,
    streakDays: streakDaysOf(records.map((r) => r.startedAt || r.submittedAt), now),
    wrong: queryReview(review, 'weak', now).length,
    favorites: review.favorites.length,
    due: queryReview(review, 'due', now).length,
    pendingRecords,
    pendingQuestions,
    doneSessions,
    answeredTotal,
    correctRate: answeredTotal > 0 ? correctTotal / answeredTotal : 0,
  }
}

/** 成绩记录筛选：搜索命中名称 / 试卷，时间按开始时间（缺省退回交卷时间）。 */
export function filterRecordSummaries(
  records: LearningRecordSummary[],
  filter: RecordFilter = {},
  now = Date.now(),
): LearningRecordSummary[] {
  const keyword = (filter.search ?? '').trim().toLowerCase()
  const days = filter.time === '7d' ? 7 : filter.time === '30d' ? 30 : 0
  const cutoff = days ? now - days * DAY_MS : 0
  return records
    .filter((record) => {
      if (filter.paper && filter.paper !== 'all' && record.paperName !== filter.paper) return false
      if (filter.pendingOnly && !isPending(record)) return false
      if (cutoff && (record.submittedAt || record.startedAt) < cutoff) return false
      if (keyword) {
        const text = `${record.name} ${record.paperName}`.toLowerCase()
        if (!text.includes(keyword)) return false
      }
      return true
    })
    .sort((a, b) => (b.submittedAt || b.startedAt) - (a.submittedAt || a.startedAt))
}

export function recordPaperNames(records: LearningRecordSummary[]): string[] {
  return [...new Set(records.map((r) => r.paperName).filter(Boolean))]
}

export interface PageResult<T> {
  items: T[]
  page: number
  pageCount: number
  total: number
}

/** 越界页自动夹到首尾页；空列表仍返回第 1 / 1 页，方便界面显示空态。 */
export function paginate<T>(items: T[], page: number, pageSize: number): PageResult<T> {
  const size = Math.max(1, Math.floor(pageSize) || 1)
  const total = items.length
  const pageCount = Math.max(1, Math.ceil(total / size))
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pageCount)
  const start = (current - 1) * size
  return { items: items.slice(start, start + size), page: current, pageCount, total }
}

export function formatPercent(rate: number): string {
  if (!Number.isFinite(rate)) return '0%'
  return `${Math.round(Math.max(0, Math.min(1, rate)) * 100)}%`
}
