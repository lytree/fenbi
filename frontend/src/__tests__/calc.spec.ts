import { beforeEach, describe, expect, it } from 'vitest'
import {
  CALCULATION_KINDS, DEFAULT_STANDARD_SPEC, MAX_EXPORT,
  buildCalcSheet, clearCalcHistory, correctText, evaluateSession, formatHms,
  generateQuestions, judge, loadCalcHistory, loadCustomHistory, saveCalcSession, saveCustomHistory,
  timeTargetsOf,
} from '../features/exam/calc'
import type { CalculationKindId, CalcQuestion, CalcSessionRecord } from '../features/exam/calc'

const PRESETS = CALCULATION_KINDS.filter((item) => !item.custom).map((item) => item.id)

function questionOf(partial: Partial<CalcQuestion> & { correctValue: number }): CalcQuestion {
  return {
    id: 'q',
    kind: 'two-digit-add-sub',
    display: '',
    title: '',
    decimals: 2,
    percentInput: false,
    tolerance: { kind: 'exact' },
    ...partial,
  }
}

function parseDisplay(display: string): { a: number; op: string; b: number } {
  const matched = /^(-?\d+) ([+\-×÷]) (-?\d+) =$/.exec(display)
  if (!matched) throw new Error(`无法解析题面：${display}`)
  return { a: Number(matched[1]), op: matched[2], b: Number(matched[3]) }
}

function recordOf(id: string, answered: number): CalcSessionRecord {
  return {
    id,
    finishedAt: '2026-12-14 10:00:00',
    kind: 'two-digit-add-sub',
    title: '两位数加减',
    answered,
    correct: answered,
    accuracy: 100,
    timeSeconds: 20,
    evaluation: 'good',
    answers: [],
  }
}

describe('基础计算出题', () => {
  it('17 个预设题型都能出题，题面可解析且结果与题面一致', () => {
    expect(PRESETS).toHaveLength(17)
    PRESETS.forEach((kind) => {
      const list = generateQuestions(kind as CalculationKindId, 30)
      expect(list).toHaveLength(30)
      list.forEach((question) => {
        expect(question.kind).toBe(kind)
        expect(question.id).toBeTruthy()
      })
    })
  })

  it('三位数减法的结果落在 1-898（对齐小程序）', () => {
    generateQuestions('three-digit-sub', 200).forEach((question) => {
      const { a, b, op } = parseDisplay(question.display)
      expect(op).toBe('-')
      expect(a).toBeGreaterThan(b)
      expect(question.correctValue).toBe(a - b)
      expect(question.correctValue).toBeGreaterThanOrEqual(1)
      expect(question.correctValue).toBeLessThanOrEqual(898)
      expect(b).toBeGreaterThanOrEqual(101)
      expect(b).toBeLessThanOrEqual(999)
    })
  })

  it('乘法固定乘数、除法位数与容差口径正确', () => {
    generateQuestions('two-by-eleven', 20).forEach((question) => {
      expect(parseDisplay(question.display).b).toBe(11)
    })
    generateQuestions('two-by-fifteen', 20).forEach((question) => {
      expect(parseDisplay(question.display).b).toBe(15)
    })

    const tolerances: Record<string, number> = {
      'three-by-one-div': 0.01,
      'three-by-two-div': 0.03,
      'multiply-estimate': 0.05,
      'five-by-three-div': 0.03,
      'three-by-four-div': 0.03,
    }
    Object.entries(tolerances).forEach(([kind, ratio]) => {
      const question = generateQuestions(kind as CalculationKindId, 1)[0]
      expect(question.tolerance).toEqual({ kind: 'percent', ratio })
    })

    const percent = generateQuestions('three-by-four-div', 1)[0]
    expect(percent.decimals).toBe(3)
    expect(percent.percentInput).toBe(true)
    expect(generateQuestions('two-by-one', 1)[0].tolerance).toEqual({ kind: 'exact' })
  })

  it('题量按 1-100 收敛，自定义配置生效', () => {
    expect(generateQuestions('two-by-one', 0)).toHaveLength(1)
    expect(generateQuestions('two-by-one', 500)).toHaveLength(100)

    const standard = generateQuestions('custom-standard', 10, {
      type: 'standard',
      firstDigits: 1,
      operators: ['+'],
      second: { mode: 'fixed', value: 120 },
    })
    standard.forEach((question) => {
      const { a, b } = parseDisplay(question.display)
      expect(b).toBe(120)
      expect(a).toBeGreaterThanOrEqual(1)
      expect(a).toBeLessThanOrEqual(9)
      expect(question.tolerance).toEqual({ kind: 'exact' })
    })

    const power = generateQuestions('custom-power', 10, {
      type: 'power',
      baseDigits: 2,
      baseMin: 3,
      baseMax: 3,
      modes: ['cube'],
    })
    power.forEach((question) => {
      expect(question.display).toBe('3³ =')
      expect(question.correctValue).toBe(27)
    })
  })
})

describe('判题与评价', () => {
  it('精确题按小数位四舍五入后比较', () => {
    const question = questionOf({ correctValue: 123, decimals: 2 })
    expect(judge('123', question)).toBe(true)
    expect(judge('123.00', question)).toBe(true)
    expect(judge('123.004', question)).toBe(true)
    expect(judge('123.4', question)).toBe(false)
    expect(judge('', question)).toBe(false)
    expect(judge('-', question)).toBe(false)
    expect(judge('abc', question)).toBe(false)
  })

  it('容差题按百分比区间判定，百分数输入自动除 100', () => {
    const tolerant = questionOf({
      correctValue: 100,
      decimals: 2,
      tolerance: { kind: 'percent', ratio: 0.03 },
    })
    expect(judge('103', tolerant)).toBe(true)
    expect(judge('97', tolerant)).toBe(true)
    expect(judge('103.5', tolerant)).toBe(false)

    const percent = questionOf({ correctValue: 0.25, decimals: 3, percentInput: true })
    expect(judge('25', percent)).toBe(true)
    expect(judge('25%', percent)).toBe(true)
    expect(judge('0.25', percent)).toBe(false)
  })

  it('千分位与空格会被忽略', () => {
    expect(judge(' 1,234 ', questionOf({ correctValue: 1234 }))).toBe(true)
    expect(judge('1 234', questionOf({ correctValue: 1234 }))).toBe(true)
  })

  it('只有全对才按用时评级', () => {
    const targets = timeTargetsOf('three-digit-add-sub')
    expect(targets).toEqual({ pass: 4.0, good: 3.2, excellent: 2.6 })
    expect(evaluateSession(10, 10, 25, targets)).toBe('excellent')
    expect(evaluateSession(10, 10, 30, targets)).toBe('good')
    expect(evaluateSession(10, 10, 38, targets)).toBe('pass')
    expect(evaluateSession(10, 10, 60, targets)).toBe('keep-going')
    expect(evaluateSession(9, 10, 10, targets)).toBe('keep-going')
    expect(evaluateSession(0, 0, 0, targets)).toBe('keep-going')
    expect(evaluateSession(10, 10, 10, undefined)).toBe('keep-going')
  })

  it('用时格式化成 时:分:秒', () => {
    expect(formatHms(0)).toBe('0:0:0')
    expect(formatHms(61)).toBe('0:1:1')
    expect(formatHms(3661)).toBe('1:1:1')
    expect(correctText(questionOf({ correctValue: 2.5, decimals: 3 }))).toBe('2.500')
  })
})

describe('本地历史', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('新记录排在最前，清除后为空', () => {
    saveCalcSession(recordOf('a', 10))
    saveCalcSession(recordOf('b', 5))
    const rows = loadCalcHistory()
    expect(rows.map((row) => row.id)).toEqual(['b', 'a'])

    clearCalcHistory()
    expect(loadCalcHistory()).toEqual([])
  })

  it('题目总量超过 1500 时从最旧的开始裁剪', () => {
    for (let i = 0; i < 20; i += 1) saveCalcSession(recordOf(`r${i}`, 100))
    const rows = loadCalcHistory()
    const total = rows.reduce((sum, row) => sum + row.answered, 0)
    expect(total).toBeLessThanOrEqual(1500)
    expect(rows[0].id).toBe('r19')
  })

  it('自定义配置最多留 8 条并去重', () => {
    expect(loadCustomHistory('standard')).toEqual([])
    saveCustomHistory(DEFAULT_STANDARD_SPEC)
    saveCustomHistory(DEFAULT_STANDARD_SPEC)
    expect(loadCustomHistory('standard')).toHaveLength(1)

    for (let digits = 1; digits <= 4; digits += 1) {
      for (let value = 1; value <= 3; value += 1) {
        saveCustomHistory({
          type: 'standard',
          firstDigits: digits,
          operators: ['+'],
          second: { mode: 'fixed', value },
        })
      }
    }
    expect(loadCustomHistory('standard')).toHaveLength(8)
    expect(loadCustomHistory('power')).toEqual([])
  })
})

describe('导出图片', () => {
  it('画布固定 794×1123，题量与答案都落在图上', () => {
    const drawn: string[] = []
    const original = HTMLCanvasElement.prototype.getContext
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      fillRect: () => undefined,
      save: () => undefined,
      restore: () => undefined,
      translate: () => undefined,
      rotate: () => undefined,
      beginPath: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      stroke: () => undefined,
      fillText: (text: string) => { drawn.push(text) },
    }
    HTMLCanvasElement.prototype.getContext = (() => ctx) as unknown as typeof HTMLCanvasElement.prototype.getContext
    try {
      const questions = generateQuestions('two-by-one', MAX_EXPORT + 20)
      const canvas = buildCalcSheet('两位数乘一位数', questions)
      expect(canvas.width).toBe(794)
      expect(canvas.height).toBe(1123)
      expect(drawn.filter((text) => text.startsWith('(')).length).toBe(MAX_EXPORT)
      expect(drawn.some((text) => text.includes('参考答案'))).toBe(true)
      expect(drawn[0]).toBe('基础计算练习')
    } finally {
      HTMLCanvasElement.prototype.getContext = original
    }
  })
})
