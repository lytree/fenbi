import { describe, expect, it } from 'vitest'
import { buildAttemptPackage } from './attempt-package'

const record = {
  gid: 'r1', paperGid: 'p1', clientSessionId: 's1', status: 'done',
  startedAt: 1, submittedAt: 2, durationSec: 1, markedJson: '["q2"]',
  answers: [{
    questionGid: 'q1', position: 0, userAnswer: 'A', answerStateJson: '{"kind":"single","payload":"A"}',
    snapshot: { content: { type: 'single', stem: '题', answer: 'A' }, contentFingerprint: 'fp1' },
  }],
}

describe('attempt package export', () => {
  it('uses stable submission id and preserves state/snapshot without account data', () => {
    const a = buildAttemptPackage(record, 100)
    const b = buildAttemptPackage(record, 200)
    expect(a.submissionId).toBe('export:r1')
    expect(b.submissionId).toBe(a.submissionId)
    expect(a.record.marked).toEqual(['q2'])
    expect(a.answers[0].answerState).toMatchObject({ version: 1, payload: 'A' })
    expect(a.questionSnapshots?.[0]).toMatchObject({ questionGid: 'q1', fingerprint: 'fp1' })
    expect(JSON.stringify(a)).not.toContain('token')
  })

  it('prefers server submission id and refuses incomplete records', () => {
    const pkg = buildAttemptPackage({ ...record, submissionId: 'submitted-1' })
    expect(pkg.submissionId).toBe('submitted-1')
    expect(() => buildAttemptPackage({ ...record, paperGid: '' })).toThrow(/paperGid/)
    expect(() => buildAttemptPackage({ ...record, answers: [] })).toThrow(/作答明细/)
  })
})
