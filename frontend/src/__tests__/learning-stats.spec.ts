import { describe, expect, it } from 'vitest'
import type { LearningRecordSummary } from '../features/learning/learning-api'
import type { ReviewData } from '../features/learning/review'
import { emptyReviewData } from '../features/learning/review'
import {
  computeLearningStats, filterRecordSummaries, formatPercent, localDayKey, paginate,
  recordPaperNames, streakDaysOf,
} from '../features/learning/learning-stats'

const NOW = new Date(2026, 11, 10, 12, 0, 0).getTime()
const DAY = 24 * 60 * 60 * 1000

function record(patch: Partial<LearningRecordSummary> = {}): LearningRecordSummary {
  return {
    gid: 'rec', paperGid: 'paper', paperName: '测试卷', name: '练习', mode: 'practice',
    status: 'done', gradingStatus: 'complete', startedAt: NOW, submittedAt: NOW,
    durationSec: 60, total: 0, answered: 0, correct: 0, partial: 0, pendingReview: 0,
    pendingAnswer: 0, score: 0, fullScore: 0, correctRate: 0, rev: 1, updatedAt: NOW,
    ...patch,
  }
}

function reviewWithWrong(occurredAt: number): ReviewData {
  const data = emptyReviewData()
  data.events = [{
    key: 'result:rec:q-wrong:1', eventType: 'result', recordGid: 'rec', questionGid: 'q-wrong',
    answerRev: 1, outcome: 'wrong', sourceType: 'paper', action: 'result',
    occurredAt, accountSeq: 1,
  }]
  data.nextSeq = 2
  data.favorites = ['q-favorite']
  return data
}

describe('学习中心统计口径', () => {
  it('今日已练包含今天记录，正确率剔除待评题', () => {
    const records = [
      record({ gid: 'a', startedAt: NOW - 3600_000, answered: 5, correct: 3, pendingReview: 1 }),
      record({ gid: 'b', startedAt: NOW - 7200_000, answered: 2, correct: 2 }),
      record({ gid: 'c', startedAt: NOW - DAY, answered: 4, correct: 2 }),
    ]
    const stats = computeLearningStats(records, emptyReviewData(), NOW)
    expect(stats.todayAnswered).toBe(7)
    expect(stats.todayCorrect).toBe(5)
    expect(stats.todayGraded).toBe(6)
    expect(stats.todayAccuracy).toBeCloseTo(5 / 6)
    expect(stats.answeredTotal).toBe(11)
    expect(stats.correctRate).toBeCloseTo(7 / 11)
    expect(stats.doneSessions).toBe(3)
  })

  it('待评按记录数统计，待评题数单列；错题/收藏/到期来自复习投影', () => {
    const records = [
      record({ gid: 'a', pendingReview: 2, gradingStatus: 'pending_review' }),
      record({ gid: 'b', pendingAnswer: 1 }),
      record({ gid: 'c' }),
    ]
    const stats = computeLearningStats(records, reviewWithWrong(NOW - 3 * DAY), NOW)
    expect(stats.pendingRecords).toBe(2)
    expect(stats.pendingQuestions).toBe(2)
    expect(stats.wrong).toBe(1)
    expect(stats.due).toBe(1)
    expect(stats.favorites).toBe(1)
  })

  it('连续学习从今天或昨天开始逐日累加，隔天断档', () => {
    expect(streakDaysOf([NOW, NOW - DAY, NOW - 2 * DAY, NOW - 4 * DAY], NOW)).toBe(3)
    expect(streakDaysOf([NOW - DAY, NOW - 2 * DAY], NOW)).toBe(2)
    expect(streakDaysOf([NOW, NOW - 2 * DAY], NOW)).toBe(1)
    expect(streakDaysOf([], NOW)).toBe(0)
    expect(streakDaysOf([NOW - 3 * DAY], NOW)).toBe(0)
  })

  it('本地日期键跨月跨年也稳定', () => {
    expect(localDayKey(new Date(2026, 0, 1, 23, 59))).toBe('2026-01-01')
    expect(localDayKey(new Date(2025, 11, 31, 0, 0))).toBe('2025-12-31')
  })
})

describe('成绩筛选与分页', () => {
  it('搜索、试卷、时间与待评条件可组合', () => {
    const records = [
      record({ gid: 'a', name: '模考 A', paperName: '行测', submittedAt: NOW }),
      record({ gid: 'b', name: '模考 B', paperName: '申论', submittedAt: NOW - 10 * DAY, pendingReview: 1 }),
      record({ gid: 'c', name: '冲刺', paperName: '行测', submittedAt: NOW - 40 * DAY }),
    ]
    expect(filterRecordSummaries(records, { search: '模考' }, NOW).map((r) => r.gid)).toEqual(['a', 'b'])
    expect(filterRecordSummaries(records, { paper: '行测' }, NOW).map((r) => r.gid)).toEqual(['a', 'c'])
    expect(filterRecordSummaries(records, { time: '7d' }, NOW).map((r) => r.gid)).toEqual(['a'])
    expect(filterRecordSummaries(records, { pendingOnly: true }, NOW).map((r) => r.gid)).toEqual(['b'])
    expect(recordPaperNames(records)).toEqual(['行测', '申论'])
  })

  it('分页越界会夹到首尾页，空列表仍有第 1 页', () => {
    const items = Array.from({ length: 12 }, (_, i) => i)
    expect(paginate(items, 2, 10)).toMatchObject({ items: [10, 11], page: 2, pageCount: 2, total: 12 })
    expect(paginate(items, 99, 10).page).toBe(2)
    expect(paginate([], 5, 10)).toMatchObject({ items: [], page: 1, pageCount: 1, total: 0 })
  })

  it('百分比取整并夹在 0..1', () => {
    expect(formatPercent(0.666)).toBe('67%')
    expect(formatPercent(-1)).toBe('0%')
    expect(formatPercent(2)).toBe('100%')
  })
})
