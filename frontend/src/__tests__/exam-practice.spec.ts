import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  canShowAnswer, closeExam, confirmQuestion, confirmBatch, toggleBatchMode, clozeProgress, submitExam, exam, judgeChoiceImmediately, needsQuestionConfirmation,
  responseOf, selectSheetQuestions, startConfiguredExam, startExam, displayOrder, orderItems, isAnswered, judgeOne, userAnswerText, normalizedSubmissionResponse, newResponse, fillAnswerText,
} from '../features/exam/exam'
import { blankQuestion, state } from '../store'
import type { Question } from '../types'

function makeQuestion(id: number, type: Question['type'] = 'single'): Question {
  const q = blankQuestion(type)
  q._uid = id
  q.id = id
  q.answer = type === 'multi' ? 'A,C' : 'B'
  q.serverGid = `q-${id}`
  return q
}

function useSheet(questions: Question[]) {
  state.paper = {
    id: 1,
    name: '测试组',
    sheets: [{ id: 11, name: '行测', serverGid: 'paper-1', questions }],
  } as unknown as typeof state.paper
  state.sheet = 0
}

beforeEach(() => {
  localStorage.clear()
  closeExam(false)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('开考题集：洗牌后截取，不改原卷', () => {
  it('随机顺序先洗牌再取前 N 题，题量上限收敛到可用题数', () => {
    const qs = [makeQuestion(1), makeQuestion(2), makeQuestion(3)]
    // 固定随机数让 Fisher–Yates 依次交换到首位，便于断言。
    const picked = selectSheetQuestions(qs, 'random', 2, () => 0)
    expect(picked.map((q) => q.id)).toEqual([2, 3])
    expect(qs.map((q) => q.id)).toEqual([1, 2, 3])
    expect(selectSheetQuestions(qs, 'paper', 99).map((q) => q.id)).toEqual([1, 2, 3])
    expect(selectSheetQuestions(qs, 'paper', 0)).toHaveLength(3)
  })

  it('普通开考入口按选择题量生成 exam.questions，并写入即时策略', () => {
    const qs = [makeQuestion(1), makeQuestion(2), makeQuestion(3)]
    useSheet(qs)
    const started = startConfiguredExam({ preset: 'paper_practice', count: 2 })
    expect(started).toBe(true)
    expect(exam.questions.map((q) => q.id)).toEqual([1, 2])
    expect(exam.settings.feedback).toBe('immediate')
    expect(exam.settings.showAnalysis).toBe('immediate')
    expect(exam.settings.confirmEachQuestion).toBe(false)
  })

  it('开考会话 selectionJson 只记录实际选中的 questionGids', async () => {
    localStorage.setItem('qbank-server-session', JSON.stringify({
      baseUrl: 'http://server.test', identifier: 'u', token: 't', expiresAt: Date.now() + 60_000,
    }))
    let selection = ''
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      selection = body.items[0].payload.session.selectionJson
      return new Response(JSON.stringify({
        results: [{ entity: 'record', status: 'applied', rev: 1, seq: 1 }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    const qs = [makeQuestion(1), makeQuestion(2), makeQuestion(3)]
    useSheet(qs)
    startConfiguredExam({ preset: 'paper_practice', count: 2 })
    await vi.waitFor(() => expect(selection).not.toBe(''))
    expect(JSON.parse(selection)).toEqual({ questionGids: ['q-1', 'q-2'] })
  })
})

describe('练习单题判题与答案可见性', () => {
  it('即时单选只判一次：选择后显示答案，重复调用不覆盖结果', () => {
    const qs = [makeQuestion(1)]
    startExam(qs, '即时练习', {
      preset: 'paper_practice',
      overrides: { feedback: 'immediate', showAnalysis: 'immediate' },
    })
    const q = exam.questions[0]
    responseOf(q).text = 'B'
    expect(canShowAnswer(q)).toBe(false)
    expect(needsQuestionConfirmation(q)).toBe(false)

    const first = judgeChoiceImmediately(q)
    const second = judgeChoiceImmediately(q)
    expect(first?.correct).toBe(true)
    expect(second).toBe(first)
    expect(exam.confirmed[q._uid]).toBe(true)
    expect(canShowAnswer(q)).toBe(true)
  })

  it('即时多选仍需手动确认；默认不传 overrides 保持确认后揭示', () => {
    const multi = makeQuestion(2, 'multi')
    startExam([multi], '多选练习', {
      preset: 'paper_practice',
      overrides: { feedback: 'immediate', showAnalysis: 'immediate' },
    })
    responseOf(multi).text = 'A'
    expect(needsQuestionConfirmation(multi)).toBe(true)
    expect(canShowAnswer(multi)).toBe(false)
    expect(judgeChoiceImmediately(multi)).toBeNull()
    const result = confirmQuestion(multi)
    expect(result?.partial).toBe(false)
    expect(result?.earned).toBe(0)
    expect(canShowAnswer(multi)).toBe(true)

    const single = makeQuestion(3)
    startExam([single], '默认练习')
    expect(exam.settings.confirmEachQuestion).toBe(true)
    expect(needsQuestionConfirmation(single)).toBe(true)
    expect(canShowAnswer(single)).toBe(false)
    expect(judgeChoiceImmediately(single)).toBeNull()
    confirmQuestion(single)
    expect(canShowAnswer(single)).toBe(true)
  })

  it('完形部分和全部完成均可修改，整卷交卷前不判分或锁定，普通填空仍可确认', async () => {
    const q = makeQuestion(20, 'fill')
    q.answer = 'one||two||three'
    q.score = 3
    q.responseSpec = { version: 1, kind: 'blanks', cloze: true, expectedCount: 3 }
    const ordinary = makeQuestion(21, 'fill')
    ordinary.answer = 'yes'
    startExam([q, ordinary], '完形练习', { preset: 'paper_practice', overrides: { feedback: 'immediate', showAnalysis: 'immediate' } })
    const r = responseOf(q)
    expect(clozeProgress(q, r)).toBe('unanswered')
    r.blanks = ['one', '', '']
    expect(clozeProgress(q, r)).toBe('partial')
    expect(needsQuestionConfirmation(q)).toBe(false)
    expect(confirmQuestion(q)).toBeNull()
    expect(canShowAnswer(q)).toBe(false)
    r.blanks = ['one', 'two', 'three']
    expect(clozeProgress(q, r)).toBe('complete')
    expect(confirmQuestion(q)).toBeNull()
    toggleBatchMode(true)
    confirmBatch(q)
    expect(exam.confirmed[q._uid]).toBeUndefined()
    expect(exam.confirmedResults[q._uid]).toBeUndefined()
    expect(canShowAnswer(q)).toBe(false)
    r.blanks = ['bad', 'two', 'three']
    toggleBatchMode(false)
    responseOf(ordinary).blanks = ['yes']
    expect(needsQuestionConfirmation(ordinary)).toBe(true)
    expect(confirmQuestion(ordinary)?.correct).toBe(true)
    await submitExam()
    expect(exam.submitted).toBe(true)
    expect(canShowAnswer(q)).toBe(true)
    expect(exam.results.find(x => x.question._uid === q._uid)?.correct).toBe(false)
  })
  it('考试即使收到 immediate 覆盖也不能提前判题或看答案', () => {
    const q = makeQuestion(4)
    startExam([q], '考试', {
      preset: 'paper_exam',
      overrides: { feedback: 'immediate', showAnalysis: 'immediate' },
    })
    responseOf(q).text = 'B'
    expect(exam.settings.feedback).toBe('after_submit')
    expect(judgeChoiceImmediately(q)).toBeNull()
    expect(confirmQuestion(q)).toBeNull()
    expect(exam.confirmed[q._uid]).toBeUndefined()
    expect(needsQuestionConfirmation(q)).toBe(false)
    expect(canShowAnswer(q)).toBe(false)
  })
})

describe('结构化答案未答语义',()=>{
  it('排序开考只展示，不预写也不得分；显式提交原顺序才得分',()=>{
    const q=blankQuestion('order');q._uid=1;q.answer='a,b';q.score=4
    q.responseJson={fragments:[{id:'a',text:'甲'},{id:'b',text:'乙'}]}
    startExam([q],'排序空白',{preset:'paper_exam'})
    const r=responseOf(q)
    expect(displayOrder(q,r)).toEqual([]);expect(orderItems(q).map(x=>x.id)).toEqual(['a','b'])
    expect(r.order).toEqual([])
    expect(isAnswered(q,r)).toBe(false)
    expect(judgeOne(q,r).earned).toBe(0)
    expect(userAnswerText(q,r)).toBe('')
    r.order=orderItems(q).map(x=>x.id)
    expect(isAnswered(q,r)).toBe(true)
    expect(judgeOne(q,r).earned).toBe(4)
    expect(userAnswerText(q,r)).toBe('a,b')
  })
  it('多空仅分隔符和空字符串不计已答；保留部分分空并兼容历史 text',()=>{
    const q=blankQuestion('fill');q._uid=1;q.answer='甲||乙';q.score=2
    const r=newResponse(q)
    r.text='||'
    expect(isAnswered(q,r)).toBe(false)
    expect(judgeOne(q,r).earned).toBe(0)
    expect(userAnswerText(q,r)).toBe('')
    expect(normalizedSubmissionResponse(q,r)).toEqual({...r,text:''})
    r.blanks=['','乙'];r.text=fillAnswerText(r.blanks)
    expect(isAnswered(q,r)).toBe(true)
    expect(userAnswerText(q,r)).toBe('||乙')
    expect(judgeOne(q,r).earned).toBe(1)
    r.blanks=[];r.text='甲||乙'
    expect(judgeOne(q,r).earned).toBe(2)
    expect(userAnswerText(q,r)).toBe('甲||乙')
  })
})

describe('raw judge wire compatibility', () => {
  it('grades new raw judge and truefalse equally without changing original type or result question', () => {
    for (const type of ['judge', 'truefalse']) {
      const q = makeQuestion(41, 'truefalse')
      ;(q as unknown as { type: string }).type = type
      q.score = 2
      q.answer = 'A'
      for (const [text, correct, earned] of [['A', true, 2], ['正确', true, 2], ['T', true, 2], ['B', false, 0], ['', false, 0]] as const) {
        const r = newResponse(q)
        r.text = text
        const result = judgeOne(q, r)
        expect(result).toMatchObject({ correct, earned, full: 2, pendingReview: false })
        expect(result.question).toBe(q)
        expect(result.question.type).toBe(type)
        expect(q.type).toBe(type)
      }
    }
  })
  it.each(['judge', 'truefalse'])('%s immediate practice stays hidden until actual answer, then uses the ordinary confirmation path', (type) => {
    const q = makeQuestion(42, 'truefalse')
    ;(q as unknown as { type: string }).type = type
    q.answer = 'A'
    q.score = 2
    startExam([q], 'judge immediate practice', {
      preset: 'paper_practice',
      overrides: { feedback: 'immediate', showAnalysis: 'immediate' },
    })
    expect(canShowAnswer(q)).toBe(false)
    expect(exam.confirmed[q._uid]).toBeUndefined()
    expect(needsQuestionConfirmation(q)).toBe(false)
    responseOf(q).text = 'A'
    const actual = judgeChoiceImmediately(q)
    expect(actual).toMatchObject({ correct: true, earned: 2 })
    expect(canShowAnswer(q)).toBe(true)
    expect(actual?.question.type).toBe(type)
  })
  it.each(['judge', 'truefalse'])('%s default practice still waits for explicit confirmation', (type) => {
    const q = makeQuestion(43, 'truefalse')
    ;(q as unknown as { type: string }).type = type
    q.answer = 'A'
    q.score = 2
    startExam([q], 'judge default practice', { preset: 'paper_practice' })
    expect(needsQuestionConfirmation(q)).toBe(true)
    expect(canShowAnswer(q)).toBe(false)
    responseOf(q).text = 'A'
    expect(judgeChoiceImmediately(q)).toBeNull()
    expect(exam.confirmed[q._uid]).toBeUndefined()
    expect(canShowAnswer(q)).toBe(false)
    expect(confirmQuestion(q)).toMatchObject({ correct: true, earned: 2 })
    expect(canShowAnswer(q)).toBe(true)
    expect(q.type).toBe(type)
  })
})
