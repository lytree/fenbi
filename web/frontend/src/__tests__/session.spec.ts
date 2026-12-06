import { describe, expect, it } from 'vitest'
import { canReveal, resolveSession, type SessionPreset } from '../session'

describe('Web 开考策略（TR-6.1）', () => {
  const presets: SessionPreset[] = [
    'paper_exam', 'paper_practice', 'recite', 'wrong_redo', 'favorite_redo', 'review_due', 'custom_scope',
  ]

  it('考试交卷前任何情况都不揭示答案', () => {
    const s = resolveSession('paper_exam', { feedback: 'immediate' })
    expect(s.feedback).toBe('after_submit')
    expect(s.showAnalysis).toBe('after_submit')
    expect(canReveal(s, false)).toBe(false)
    expect(canReveal(s, true)).toBe(false)
    expect(s.createsRecord).toBe(true)
  })

  it('练习/复习只有确认本题后才揭示，背题始终只读展示且不写记录', () => {
    for (const preset of ['paper_practice', 'review_due'] as const) {
      const s = resolveSession(preset)
      expect(s.confirmEachQuestion).toBe(true)
      expect(canReveal(s, false)).toBe(false)
      expect(canReveal(s, true)).toBe(true)
    }
    const recite = resolveSession('recite', { timingEnabled: true, durationMin: 120 })
    expect(recite.createsRecord).toBe(false)
    expect(recite.writesScore).toBe(false)
    expect(recite.writesReview).toBe(false)
    expect(recite.timingEnabled).toBe(false)
    expect(recite.durationMin).toBe(0)
    expect(canReveal(recite, false)).toBe(true)
  })

  it('七种模板在计时开关与顺序下都能解析', () => {
    for (const preset of presets) {
      for (const timingEnabled of [true, false]) {
        for (const order of ['paper', 'random'] as const) {
          const s = resolveSession(preset, { timingEnabled, order })
          expect(s.order).toBe(order)
          if (preset === 'recite') expect(s.timingEnabled).toBe(false)
          else expect(s.timingEnabled).toBe(timingEnabled)
        }
      }
    }
  })

  it('关闭计时后不保留倒计时时长', () => {
    const s = resolveSession('paper_exam', { timingEnabled: false, durationMin: 120 })
    expect(s.timingEnabled).toBe(false)
    expect(s.durationMin).toBe(0)
  })
})
