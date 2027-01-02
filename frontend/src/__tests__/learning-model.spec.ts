import { describe, expect, it } from 'vitest'
import {
  answerStatus, answerToQuestion, filterReportAnswers, formatDuration, mergeLearningChanges,
  parseRubric, remainingExamSeconds, summarizeLearningRecord, isHumanRevised,
} from '../features/learning/learning-model'
import type { LearningAnswer, LearningRecord } from '../features/learning/learning-model'
import { normalizeLearningAnswer, normalizeLearningRecord } from '../features/learning/learning-api'

function answer(patch: Partial<LearningAnswer> = {}): LearningAnswer {
  return {
    gid: 'q1', position: 0, no: 1, type: 'single', subject: '言语', stem: '', material: '',
    options: [], answer: 'A', analysis: '', knowledge: '', note: '', userAnswer: 'A',
    correct: true, partial: false, pending: false, pendingReview: false, reviewStatus: 'auto',
    earned: 1, full: 1, rev: 1, gradingSource: 'web_self', gradingVersion: '', gradedAt: 0,
    comment: '', rubric: [], hasSnapshot: true, snapshotFingerprint: 'fp1', ...patch,
  }
}

function record(answers: LearningAnswer[], patch: Partial<LearningRecord> = {}): LearningRecord {
  return {
    gid: 'r1', clientSessionId: 's1', paperGid: 'p1', paperName: '卷', name: '练习', mode: 'practice',
    status: 'done', scope: 'paper', gradingStatus: 'complete', gradingSource: 'server_confirmed',
    gradingVersion: '', gradedAt: 0, startedAt: 0, submittedAt: 1000, durationSec: 60,
    score: 1, fullScore: 5, correctRate: 1, rev: 1, updatedAt: 0, contentFingerprint: '',
    answers, ...patch,
  }
}

describe('learning answer states', () => {
  it('自动判分或版本变化不是人工修订；只显示明确人工来源或已确认的旧中心证据', () => {
    for (const gradingSource of ['server_auto', 'web_self', 'android_self', 'server_confirmed', 'ai_suggestion', '']) {
      expect(isHumanRevised(answer({ gradingSource, rev: 9, reviewStatus: 'graded' }))).toBe(false)
    }
    expect(isHumanRevised(answer({ gradingSource: 'server_auto', rev: 2, reviewStatus: 'confirmed' }))).toBe(false)
    expect(isHumanRevised(answer({ gradingSource: 'web_self', rev: 3, reviewStatus: 'confirmed' }))).toBe(false)
    expect(isHumanRevised(answer({ gradingSource: 'human', rev: 1, reviewStatus: 'confirmed' }))).toBe(true)
    expect(isHumanRevised(answer({ gradingSource: 'server_confirmed', rev: 2, reviewStatus: 'confirmed' }))).toBe(true)
  })
  it('区分正确、部分、错误、未答、待人工和缺答案六态', () => {
    expect(answerStatus(answer())).toBe('correct')
    expect(answerStatus(answer({ correct: false, partial: true, earned: 0.5 }))).toBe('partial')
    expect(answerStatus(answer({ correct: false, userAnswer: 'B' }))).toBe('wrong')
    expect(answerStatus(answer({ correct: false, userAnswer: '' }))).toBe('blank')
    expect(answerStatus(answer({ correct: false, pendingReview: true, reviewStatus: 'pending' }))).toBe('pending_review')
    expect(answerStatus(answer({ correct: false, pending: true }))).toBe('pending_key')
  })

  it('待人工优先于空白和旧的本地错误结果，避免把主观题提前记成错题', () => {
    const a = answer({ userAnswer: '主观答案', correct: false, pendingReview: true, reviewStatus: 'pending_review' })
    expect(answerStatus(a)).toBe('pending_review')
    expect(filterReportAnswers([a], 'wrong', new Set())).toHaveLength(0)
    expect(filterReportAnswers([a], 'pending', new Set())).toHaveLength(1)
  })

  it('复合题型 answerState 有内容时不能仅因 userAnswer 为空判未答', () => {
    const a = answer({
      type: 'match', userAnswer: '', correct: false,
      answerState: { pairs: { left1: 'right2' } },
    })
    expect(answerStatus(a)).toBe('wrong')
  })
})

describe('learning summary and filters', () => {
  it('provisional 成绩不称为最终，待评不进入正确率分母', () => {
    const r = record([
      answer(),
      answer({ gid: 'q2', correct: false, userAnswer: 'B', earned: 0 }),
      answer({ gid: 'q3', correct: false, pendingReview: true, reviewStatus: 'pending' }),
      answer({ gid: 'q4', correct: false, userAnswer: '', earned: 0 }),
    ], { gradingStatus: 'pending_review', score: 1, fullScore: 4 })
    const s = summarizeLearningRecord(r)
    expect(s.correct).toBe(1)
    expect(s.wrong).toBe(1)
    expect(s.blank).toBe(1)
    expect(s.pendingReview).toBe(1)
    expect(s.correctRate).toBe(0.5)
    expect(s.gradingStatus).toBe('pending_review')
    expect(s.final).toBe(false)
  })

  it('complete 且无待评/待核才是 final；缺答案仍保留 provisional', () => {
    const complete = summarizeLearningRecord(record([answer()]))
    expect(complete.final).toBe(true)
    const missing = summarizeLearningRecord(record([answer({ pending: true })], { gradingStatus: 'complete' }))
    expect(missing.final).toBe(false)
    expect(missing.gradingStatus).toBe('provisional')
  })

  it('收藏筛选只看稳定 gid，错题重做包含部分分与空白但不包含待评', () => {
    const rows = [
      answer(),
      answer({ gid: 'w', userAnswer: 'B', correct: false }),
      answer({ gid: 'p', pendingReview: true, correct: false }),
    ]
    expect(filterReportAnswers(rows, 'favorite', new Set(['w'])).map((a) => a.gid)).toEqual(['w'])
    expect(filterReportAnswers(rows, 'wrong', new Set()).map((a) => a.gid)).toEqual(['w'])
  })
})

describe('timer', () => {
  it('以 startedAt 计算剩余时间，刷新不会重置完整时长，到零不为负数', () => {
    const started = 1_000_000
    expect(remainingExamSeconds(started, 2, started + 61_000)).toBe(59)
    expect(remainingExamSeconds(started, 2, started + 999_000)).toBe(0)
    expect(remainingExamSeconds(started, 0, started + 1000)).toBeNull()
  })

  it('格式化用时支持小时', () => {
    expect(formatDuration(65)).toBe('01:05')
    expect(formatDuration(3725)).toBe('1:02:05')
  })
})

describe('rubric and server normalization', () => {
  it('解析数组、JSON 字符串和对象形式的 rubric', () => {
    expect(parseRubric('[{"label":"要点A","score":2,"maxScore":3}]')).toEqual([
      { label: '要点A', score: 2, full: 3 },
    ])
    expect(parseRubric({ 结构: { score: 1, maxScore: 2 } })).toEqual([
      { label: '结构', score: 1, full: 2 },
    ])
  })

  it('旧记录无快照时 hasSnapshot=false，不能用当前题面冒充历史快照', () => {
    const old = normalizeLearningAnswer({ questionGid: 'q', userAnswer: 'A', correct: true })
    expect(old.hasSnapshot).toBe(false)
    const snapshot = normalizeLearningAnswer({
      questionGid: 'q', snapshotVersion: 3, snapshotFingerprint: 'abc',
    })
    expect(snapshot.hasSnapshot).toBe(true)
  })

  it('归一化记录保留教师评语、修订和 rubric，并按 position 排序', () => {
    const value = normalizeLearningRecord({
      gid: 'r', gradingStatus: 'pending_review', score: 4,
      answers: [
        { questionGid: 'q2', position: 1, comment: '第二题评语', rev: 3, gradingSource: 'human' },
        { questionGid: 'q1', position: 0, rubricScoresJson: '[{"label":"步骤","score":1}]' },
      ],
    })
    expect(value.answers.map((a) => a.gid)).toEqual(['q1', 'q2'])
    expect(value.answers[1].comment).toBe('第二题评语')
    expect(value.answers[1].rev).toBe(3)
    expect(value.answers[0].rubric[0].label).toBe('步骤')
  })
})

describe('incremental grading merge', () => {
  it('高 rev 才覆盖答案，旧消息不能回退人工成绩；记录头到达后清除 stale', () => {
    const r = record([answer({ rev: 2, earned: 1, gradingSource: 'web_self' })])
    const older = mergeLearningChanges(r, [{
      entity: 'record_answer', gid: 'q1', payload: { questionGid: 'q1', rev: 1, earned: 0 },
    }])
    expect(older.record.answers[0].earned).toBe(1)
    expect(older.touched).toBe(false)

    const newer = mergeLearningChanges(r, [
      {
        entity: 'record_answer', gid: 'q1',
        payload: {
          questionGid: 'q1', rev: 3, earned: 2, full: 2, gradingSource: 'human',
          reviewStatus: 'confirmed', comment: '修订过', rubricScoresJson: '[{"label":"要点","score":2}]',
        },
      },
    ])
    expect(newer.answerTouched).toBe(true)
    expect(newer.record.summaryStale).toBe(true)
    expect(newer.record.answers[0]).toMatchObject({
      earned: 2, gradingSource: 'human', reviewStatus: 'confirmed', comment: '修订过',
    })

    const headed = mergeLearningChanges(newer.record, [{
      entity: 'record', gid: 'r1', payload: { rev: 4, score: 2, gradingStatus: 'complete' },
    }])
    expect(headed.record.summaryStale).toBe(false)
    expect(headed.record.score).toBe(2)
    expect(headed.record.gradingStatus).toBe('complete')
  })

  it('同一题出现在另一份记录时，不合并其他 recordGid 的评分修订', () => {
    const r = record([answer({ gid: 'shared-q', rev: 2, earned: 1 })])
    const result = mergeLearningChanges(r, [{
      entity: 'record_answer', gid: 'shared-q',
      payload: { questionGid: 'shared-q', recordGid: 'another-record', rev: 9, earned: 0 },
    }])
    expect(result.touched).toBe(false)
    expect(result.record.answers[0].earned).toBe(1)
  })
})

it('does not regrade or rewrite a previously incorrect raw judge historical snapshot', () => {
  const old = normalizeLearningAnswer({
    questionGid: 'synthetic-legacy-judge', questionSnapshot: { type: 'judge', answer: 'A', stem: 'synthetic' },
    snapshotVersion: 1, snapshotFingerprint: 'old-fp', userAnswer: 'A',
    correct: false, earned: 0, full: 2, gradingSource: 'web_self', gradingVersion: 'web-local-v1',
  })
  expect(old).toMatchObject({ type: 'judge', userAnswer: 'A', correct: false, earned: 0, full: 2, hasSnapshot: true, snapshotFingerprint: 'old-fp' })
  expect(answerToQuestion(old).type).toBe('judge')
  expect(answerStatus(old)).toBe('wrong')
  expect(summarizeLearningRecord(record([old], { score: 0, fullScore: 2, correctRate: 0 }))).toMatchObject({ correct: 0, wrong: 1, correctRate: 0 })
})
