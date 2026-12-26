import { describe, expect, it } from 'vitest'
import { createQuestionMotion } from '../features/learning/question-motion'
import { probeQuestionMotion } from './question-motion-probe'

describe('question-motion', () => {
  it('快进快退只允许最后一次待播放回调，取消后不可重放', () => {
    const probe = probeQuestionMotion()
    try {
      const target = document.createElement('article')
      const motion = createQuestionMotion()
      const stale = motion.prepare(0, 1)!
      const latest = motion.prepare(1, 0)!
      stale(target)
      expect(probe.calls).toHaveLength(0)
      latest(target)
      expect(probe.calls[0].frames[0].transform).toBe('translateX(-12px)')
      motion.cancel()
      expect(probe.calls[0].cancel).toHaveBeenCalledOnce()
      latest(target)
      expect(probe.calls).toHaveLength(1)
      expect(motion.prepare(0, 0)).toBeUndefined()
    } finally { probe.restore() }
  })
})