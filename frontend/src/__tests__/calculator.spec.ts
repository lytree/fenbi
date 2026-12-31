import { describe, expect, it } from 'vitest'
import { evaluateArithmetic, normalizeCalculatorInput } from '../shared/domain/calculator'

describe('evaluateArithmetic', () => {
  it('支持四则运算、括号、Unicode 符号与小数', () => {
    expect(evaluateArithmetic('(12+8)×3')).toEqual({ ok: true, value: 60 })
    expect(evaluateArithmetic('10÷4')).toEqual({ ok: true, value: 2.5 })
    expect(evaluateArithmetic('−3 + 5 × 2')).toEqual({ ok: true, value: 7 })
    expect(evaluateArithmetic('0.1 + 0.2')).toEqual({ ok: true, value: 0.3 })
    expect(normalizeCalculatorInput(' 2 ×（3）'.replace('（', '(').replace('）', ')'))).toBe('2*(3)')
  })

  it('除零与非法算式给出明确错误', () => {
    expect(evaluateArithmetic('1/0')).toEqual({ ok: false, error: '不能除以 0' })
    expect(evaluateArithmetic('')).toEqual({ ok: false, error: '请输入算式' })
    expect(evaluateArithmetic('(1+2')).toEqual({ ok: false, error: '括号不匹配' })
    expect(evaluateArithmetic('1++2').ok).toBe(false)
    expect(evaluateArithmetic('alert(1)').ok).toBe(false)
    expect(evaluateArithmetic('1/').ok).toBe(false)
  })
})
