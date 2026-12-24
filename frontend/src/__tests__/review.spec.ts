import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reviewDedupeKey as contractReviewDedupeKey, reviewVectors } from '@fenbi/contracts'
import {
  applyReviewEvent, appendManualAction, clearReviewStorage, collectReviewQuestions, dueAfterDays,
  emptyReviewData, loadReviewData, projectReviewStates, queryReview, recordExamResults,
  reviewDedupeKey, setFavoriteByGid, setIncludePartialWrong, syncReviewFromRecords,
  syncReviewFromServer, withdrawRecord,
  type ReviewEvent, type ReviewState,
} from '../features/learning/review'
import type { RecordDetail, RecordInfo } from '../shared/api/api'

const baseState = (box: number, status: ReviewState['status'], dueAt: number): ReviewState => ({
  questionGid: 'q',
  box,
  dueAt,
  status,
  lastOutcome: '',
  lastReviewedAt: 0,
  lastAnswerRev: 0,
  recordGid: '',
  sourceType: '',
  updatedAt: 0,
})

const eventOf = (
  vector: (typeof reviewVectors.cases)[number],
  occurredAt: number,
): ReviewEvent => ({
  key: `result:r:q:1`,
  eventType: 'result',
  recordGid: 'r',
  questionGid: 'q',
  answerRev: 1,
  outcome: vector.outcome as ReviewEvent['outcome'],
  sourceType: vector.source,
  action: vector.action as ReviewEvent['action'],
  occurredAt,
  accountSeq: 1,
})

const result = (questionGid: string, extra: Partial<{
  correct: boolean; partial: boolean; pending: boolean; pendingReview: boolean; answered: boolean
  stem: string; type: string; knowledge: string
}> = {}) => ({
  questionGid,
  correct: false,
  partial: false,
  pending: false,
  pendingReview: false,
  answered: true,
  ...extra,
})

beforeEach(() => {
  clearReviewStorage()
})

describe('复习阶梯与共享向量（TR-9.1）', () => {
  it.each(reviewVectors.dedupeCases)('去重键与共享契约一致：$expectedKey', (vector) => {
    const input = {
      eventType: vector.eventType as 'result' | 'withdrawn' | 'manual_override',
      recordGid: vector.recordGid,
      questionGid: vector.questionGid,
      answerRev: vector.answerRev,
    }
    expect(reviewDedupeKey(input)).toBe(vector.expectedKey)
    expect(reviewDedupeKey(input)).toBe(contractReviewDedupeKey(input))
  })

  it.each(reviewVectors.cases)('applies $id', (vector) => {
    const occurredAt = Date.parse(vector.localDate)
    const existingDue = vector.expectedDue ? Date.parse(vector.expectedDue) : 0
    const state = baseState(vector.box, vector.status as ReviewState['status'], existingDue)
    const next = applyReviewEvent(state, eventOf(vector, occurredAt))

    expect(next.box, vector.id).toBe(vector.expectedBox)
    expect(next.status, vector.id).toBe(vector.expectedStatus)
    if (vector.expectedDue === null) {
      expect(next.dueAt, vector.id).toBe(0)
    } else if (!('timeZone' in vector) || !vector.timeZone) {
      expect(next.dueAt, vector.id).toBe(Date.parse(vector.expectedDue))
    }
  })

  it('按本地日历加天，跨月也保持墙体时间', () => {
    const at = new Date(2026, 0, 31, 9, 0, 0).getTime()
    const due = new Date(dueAfterDays(at, 1))
    expect(due.getMonth()).toBe(1)
    expect(due.getDate()).toBe(1)
    expect(due.getHours()).toBe(9)
  })
})

describe('事件幂等与撤回（TR-9.2 / TR-9.3）', () => {
  it('同一题同一 rev 重复写入不重复计数，不同题 rev=1 不互相吞', () => {
    recordExamResults('rec1', 'paper', [
      result('q1', { correct: true }),
      result('q2', { correct: true }),
    ])
    recordExamResults('rec1', 'paper', [
      result('q1', { correct: true }),
      result('q2', { correct: true }),
    ])
    const data = loadReviewData()
    expect(data.events).toHaveLength(2)
    expect(new Set(data.events.map((e) => e.questionGid))).toEqual(new Set(['q1', 'q2']))
  })

  it('交卷结果同时缓存题干摘要，复习列表不依赖当前组', () => {
    recordExamResults('r1', 'paper', [result('q1', {
      correct: true, stem: '题干文本', type: 'single', knowledge: '资料分析',
    })], 1_000, 1, '卷B')
    const meta = loadReviewData().metas.q1
    expect(meta.stem).toBe('题干文本')
    expect(meta.type).toBe('single')
    expect(meta.paperName).toBe('卷B')
  })

  it('未答 / 待评 / 缺答案不写事件', () => {
    const added = recordExamResults('rec1', 'paper', [
      result('q1', { pending: true }),
      result('q2', { pendingReview: true }),
      result('q3', { answered: false }),
      result('q4', { correct: true }),
    ])
    expect(added).toBe(1)
    expect(loadReviewData().events.map((e) => e.questionGid)).toEqual(['q4'])
  })

  it('撤回来源记录后，其他记录的最新结果回退', () => {
    recordExamResults('rec1', 'paper', [result('q1', { correct: true })])
    recordExamResults('rec2', 'paper', [result('q1')])
    expect(projectReviewStates(loadReviewData()).get('q1')?.lastOutcome).toBe('wrong')

    withdrawRecord('rec1')
    const state = projectReviewStates(loadReviewData()).get('q1')
    expect(state?.lastOutcome).toBe('wrong')
    expect(state?.recordGid).toBe('rec2')

    withdrawRecord('rec2')
    expect(projectReviewStates(loadReviewData()).get('q1')).toBeUndefined()
  })

  it('乱序 accountSeq 重放结果确定，occurredAt 不参与排序', () => {
    const data = emptyReviewData()
    data.events = [
      {
        key: 'result:r:q:2', eventType: 'result', recordGid: 'r', questionGid: 'q', answerRev: 2,
        outcome: 'correct', sourceType: 'review_due', action: 'result', occurredAt: 100, accountSeq: 2,
      },
      {
        key: 'result:r:q:1', eventType: 'result', recordGid: 'r', questionGid: 'q', answerRev: 1,
        outcome: 'wrong', sourceType: 'review_due', action: 'result', occurredAt: 999, accountSeq: 1,
      },
    ]
    const state = projectReviewStates(data).get('q')
    expect(state?.box).toBe(1)
    expect(state?.lastOutcome).toBe('correct')
  })

  it('普通试卷答对不推进阶梯，review_due 答对才晋级', () => {
    recordExamResults('r1', 'paper', [result('q1', { correct: true })])
    expect(projectReviewStates(loadReviewData()).get('q1')?.dueAt).toBe(0)

    recordExamResults('r2', 'review_due', [result('q2', { correct: true })], Date.now())
    const state = projectReviewStates(loadReviewData()).get('q2')
    expect(state?.box).toBe(1)
    expect(state?.dueAt).toBeGreaterThan(Date.now())
  })

  it('暂停 / 恢复只改状态，不重置 box；已暂停不在到期/薄弱队列', () => {
    recordExamResults('r1', 'review_due', [result('q1')], Date.now())
    expect(appendManualAction('q1', 'suspend', 'a1')).toBe(true)
    let data = loadReviewData()
    expect(projectReviewStates(data).get('q1')?.status).toBe('suspended')
    expect(queryReview(data, 'due')).toHaveLength(0)
    expect(queryReview(data, 'weak')).toHaveLength(0)
    expect(queryReview(data, 'suspended')).toHaveLength(1)

    expect(appendManualAction('q1', 'resume', 'a2')).toBe(true)
    data = loadReviewData()
    expect(projectReviewStates(data).get('q1')?.status).toBe('active')
    expect(projectReviewStates(data).get('q1')?.box).toBe(0)
  })

  it('没有成绩记录也能斩题，并使用独立 manual 来源参与同步', () => {
    expect(appendManualAction('q-new', 'master', 'slash-1')).toBe(true)
    let state = projectReviewStates(loadReviewData()).get('q-new')
    expect(state?.status).toBe('mastered')
    expect(state?.dueAt).toBe(0)
    expect(loadReviewData().events.at(-1)?.recordGid).toBe('manual')

    expect(appendManualAction('q-new', 'restore', 'restore-1')).toBe(true)
    state = projectReviewStates(loadReviewData()).get('q-new')
    expect(state?.status).toBe('active')
  })

  it('手动模糊回到 box 0，跳过保持原计划', () => {
    recordExamResults('r1', 'review_due', [result('q1', { correct: true })], Date.now())
    const before = projectReviewStates(loadReviewData()).get('q1')!
    expect(before.box).toBe(1)

    appendManualAction('q1', 'skip_today', 'skip1')
    expect(projectReviewStates(loadReviewData()).get('q1')?.box).toBe(1)

    appendManualAction('q1', 'manual_fuzzy', 'fuzzy1')
    const after = projectReviewStates(loadReviewData()).get('q1')!
    expect(after.box).toBe(0)
    expect(after.lastOutcome).toBe('wrong')
  })
})

describe('薄弱筛选与收藏（TR-8.1 / TR-8.3）', () => {
  it('默认包含部分正确，关闭后只含错误', () => {
    recordExamResults('r1', 'paper', [
      result('q-wrong'),
      result('q-partial', { partial: true }),
      result('q-correct', { correct: true }),
    ])
    let data = loadReviewData()
    expect(queryReview(data, 'weak').map((s) => s.questionGid).sort()).toEqual(['q-partial', 'q-wrong'])

    setIncludePartialWrong(false)
    data = loadReviewData()
    expect(queryReview(data, 'weak').map((s) => s.questionGid)).toEqual(['q-wrong'])
  })

  it('收藏跨刷新保留，答对不会自动取消', () => {
    setFavoriteByGid('q1', true, { stem: '收藏的题', type: 'single', paperName: '卷A' })
    recordExamResults('r1', 'paper', [result('q1', { correct: true })])
    const data = loadReviewData()
    expect(data.favorites).toContain('q1')
    expect(data.metas.q1.stem).toBe('收藏的题')

    setFavoriteByGid('q1', false)
    expect(loadReviewData().favorites).not.toContain('q1')
  })
})

describe('服务端事件同步（TR-10.3）', () => {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

  beforeEach(() => {
    localStorage.setItem('qbank-server-session', JSON.stringify({
      baseUrl: 'https://qbank.test',
      identifier: 'tester',
      token: 'token',
      expiresAt: Date.now() + 60_000,
    }))
  })

  afterEach(() => {
    localStorage.removeItem('qbank-server-session')
    vi.unstubAllGlobals()
  })

  it('拉取服务端事件、丢弃临时补建事件并上行本地未同步事件', async () => {
    recordExamResults('r-local', 'paper', [result('q1')])
    const fetchMock = vi.fn(async (input: any) => {
      const url = String(input)
      if (url.includes('/v1/review/events')) {
        return json({
          events: [{
            eventId: 'server-e1',
            accountSeq: 7,
            dedupeKey: 'result:r-server:q2:1',
            eventType: 'result',
            outcome: 'wrong',
            recordGid: 'r-server',
            questionGid: 'q2',
            recordAnswerRev: 1,
            occurredAt: 1_500,
            payload: { action: 'result', source: 'paper' },
          }],
          nextSeq: 7,
          hasMore: false,
        })
      }
      if (url.includes('/v1/review/preferences')) {
        return json({ preferences: { includePartialWrong: 'false' }, items: [] })
      }
      if (url.includes('/v1/favorites')) {
        return json({ items: [{ questionGid: 'q-multi', rev: 3, updatedAt: 1_600 }] })
      }
      if (url.includes('/v1/sync/push')) {
        return json({
          results: [{ index: 0, status: 'applied', rev: 1, seq: 0, value: { accountSeq: 8, dedupeKey: 'result:r-local:q1:1' } }],
          serverTime: 2_000,
        })
      }
      return json({ error: 'unexpected ' + url })
    })
    vi.stubGlobal('fetch', fetchMock)

    const synced = await syncReviewFromServer()
    expect(synced).toMatchObject({ pulled: 1, pushed: 1, failed: 0, usedServer: true })

    const data = loadReviewData()
    expect(data.preferences.includePartialWrong).toBe(false)
    expect(data.favorites).toEqual(['q-multi'])
    expect(data.favoriteRevs['q-multi']).toBe(3)
    const states = projectReviewStates(data)
    expect(states.get('q2')?.lastOutcome).toBe('wrong')
    expect(states.get('q1')?.lastOutcome).toBe('wrong')
    const local = data.events.find((e) => e.questionGid === 'q1')!
    expect(local.accountSeq).toBe(8)
    expect(data.nextSeq).toBe(9)
  })

  it('手动斩题上行携带独立 action/source 与 actionId', async () => {
    appendManualAction('q-new', 'master', 'web:slash:1')
    const pushes: any[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/v1/review/events')) return json({ events: [], nextSeq: 0, hasMore: false })
      if (url.includes('/v1/review/preferences')) return json({ preferences: {}, items: [] })
      if (url.includes('/v1/favorites')) return json({ items: [] })
      if (url.includes('/v1/sync/push')) {
        const body = JSON.parse(String(init?.body))
        pushes.push(...body.items)
        return json({
          results: body.items.map((item: any, index: number) => ({
            index, status: 'applied', rev: 1, seq: 1,
            value: { accountSeq: 1, dedupeKey: item.payload.dedupeKey },
          })),
        })
      }
      return json({ error: 'unexpected ' + url })
    }))

    await syncReviewFromServer()
    expect(pushes).toHaveLength(1)
    const event = pushes[0].payload
    expect(event).toMatchObject({
      eventType: 'manual_override',
      recordGid: 'manual',
      questionGid: 'q-new',
      actionId: 'web:slash:1',
      payload: { action: 'master', source: 'manual' },
    })
    expect(event.dedupeKey).toBe('manual:manual:q-new:web:slash:1')
  })

  it('服务端没有事件时 usedServer=false，交给记录补建', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      const url = String(input)
      if (url.includes('/v1/review/events')) return json({ events: [], nextSeq: 0, hasMore: false })
      if (url.includes('/v1/review/preferences')) return json({ preferences: {}, items: [] })
      if (url.includes('/v1/favorites')) return json({ items: [] })
      return json({ error: 'unexpected ' + url })
    }))

    const synced = await syncReviewFromServer()
    expect(synced.usedServer).toBe(false)
    expect(synced.pulled).toBe(0)
  })
})

describe('动态题集去重与顺序（TR-8.2）', () => {
  const question = (gid: string, uid: number, disabled = false): any => ({
    _uid: uid, serverGid: gid, type: 'single', subject: '', material: '', images: '', stem: gid,
    options: [], answer: 'A', analysis: '', knowledge: '', difficulty: '', region: '', source: '',
    year: '', score: '1', keywords: '', optionLayout: '', disabled,
  })

  it('20 道错题 + 9 道收藏（交集 3 道）去重后保持首次出现顺序', () => {
    const wrong = Array.from({ length: 20 }, (_, i) => `w${i + 1}`)
    const favorites = Array.from({ length: 9 }, (_, i) => (i < 3 ? `w${i + 1}` : `f${i + 1}`))
    const gids = [...wrong, ...favorites]
    const sheet = {
      id: 1,
      name: '卷A',
      questions: [...new Set(gids)].map((gid, i) => question(gid, i + 1)),
    }
    const { questions, order, missing } = collectReviewQuestions(gids, [sheet])

    expect(order).toHaveLength(26)
    expect(order.slice(0, 20)).toEqual(wrong)
    expect(order.slice(20)).toEqual(['f4', 'f5', 'f6', 'f7', 'f8', 'f9'])
    expect(questions.map((q) => q.serverGid)).toEqual(order)
    expect(missing).toBe(0)
  })

  it('停用题与不在当前组的题计入 missing，不混入题集', () => {
    const sheet = {
      id: 1,
      name: '卷A',
      questions: [question('q1', 1), question('q2', 2, true)],
    }
    const { questions, missing } = collectReviewQuestions(['q1', 'q2', 'q3'], [sheet])
    expect(questions.map((q) => q.serverGid)).toEqual(['q1'])
    expect(missing).toBe(2)
  })
})

describe('从记录补建事件（TR-9.2 / TR-9.3）', () => {
  const records: RecordInfo[] = [
    {
      id: 1, paperId: 10, name: '到期复习', paperName: '卷A', mode: 'review', status: 'done',
      startedAt: 1_000, submittedAt: 2_000, durationSec: 60, total: 4, answered: 3,
      correct: 1, partial: 1, score: 1, fullScore: 4,
    },
  ]

  const detail = (): RecordDetail => ({
    ...records[0],
    answers: [
      {
        id: 101, gid: 'q1', no: 1, type: 'single', stem: '第一题题干', material: '', options: [],
        answer: 'A', analysis: '', knowledge: '资料分析', note: '', userAnswer: 'B', correct: false,
        partial: false, pending: false, earned: 0, full: 1, rev: 1,
      },
      {
        id: 102, gid: 'q2', no: 2, type: 'multi', stem: '第二题题干', material: '', options: [],
        answer: 'AC', analysis: '', knowledge: '', note: '', userAnswer: 'A', correct: false,
        partial: true, pending: false, earned: 0.5, full: 1, rev: 1,
      },
      {
        id: 103, gid: 'q3', no: 3, type: 'subjective', stem: '第三题题干', material: '', options: [],
        answer: '参考', analysis: '', knowledge: '', note: '', userAnswer: '我的答案', correct: false,
        partial: false, pending: false, pendingReview: true, earned: 0, full: 5, rev: 1,
      },
      {
        id: 104, gid: 'q4', no: 4, type: 'fill', stem: '第四题题干', material: '', options: [],
        answer: 'x', analysis: '', knowledge: '', note: '', userAnswer: '', correct: false,
        partial: false, pending: false, earned: 0, full: 1, rev: 1,
      },
    ],
  })

  it('补建结果、跳过待评与未答，重复同步不重复计数', async () => {
    const first = await syncReviewFromRecords(records, async () => detail())
    expect(first.scanned).toBe(1)
    expect(first.added).toBe(2)
    expect(first.failed).toBe(0)

    const second = await syncReviewFromRecords(records, async () => detail())
    expect(second.added).toBe(0)

    const data = loadReviewData()
    const states = projectReviewStates(data)
    expect(states.get('q1')?.lastOutcome).toBe('wrong')
    expect(states.get('q2')?.lastOutcome).toBe('partial')
    expect(states.get('q3')).toBeUndefined()
    expect(states.get('q4')).toBeUndefined()
    expect(data.metas.q1.stem).toBe('第一题题干')
    expect(data.metas.q1.paperName).toBe('卷A')
  })

  it('记录读取失败只计数，不影响其他记录', async () => {
    const bad: RecordInfo = { ...records[0], id: 2, submittedAt: 3_000 }
    const out = await syncReviewFromRecords([...records, bad], async (id) => {
      if (id === 2) throw new Error('boom')
      return detail()
    })
    expect(out.failed).toBe(1)
    expect(out.added).toBe(2)
  })
})
