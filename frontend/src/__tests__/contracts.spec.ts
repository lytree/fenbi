import { describe, expect, it } from 'vitest'
import { answerVectors, assertSession, normalizePaperKind, reviewDedupeKey } from '@fenbi/contracts'
import { judgeResponseForContract, type ExamResponse, type JudgePolicy } from '../features/exam/exam'
import type { Question, QuestionType } from '../types'

const emptyResponse = (): ExamResponse => ({ text: '', blanks: [], pairs: {}, order: [] })

function questionFromVector(raw: any): Question {
  const type = raw.type === 'judge' ? 'truefalse' : raw.type as QuestionType
  return {
    _uid: 1,
    type,
    subject: '', material: '', images: '', stem: raw.answer,
    options: [], answer: raw.answer, analysis: '', knowledge: '', difficulty: '',
    region: '', source: '', year: '', score: raw.score, keywords: '', optionLayout: '',
    responseSpec: typeof raw.responseJson === 'string'
      ? JSON.parse(raw.responseJson)
      : raw.responseJson ?? null,
  }
}

describe('shared exam contracts', () => {
  it('validates sessions and normalizes paper kind', () => {
    const session = {
      schemaVersion: 1, clientSessionId: 'web-1', sessionMode: 'practice', sourceType: 'paper',
      status: 'ongoing', settings: { timingEnabled: false, durationMin: 0, order: 'paper', feedback: 'after_confirm' },
      unknownFuture: true,
    }
    expect(assertSession(session)).toBe(session)
    expect(normalizePaperKind('REAL')).toBe('real')
    expect(normalizePaperKind('guess')).toBeNull()
    expect(reviewDedupeKey({ eventType: 'result', recordGid: 'r', questionGid: 'q', answerRev: 1 }))
      .toBe('result:r:q:1')
  })

  it.each(answerVectors.cases)('judges $id with the explicit shared policy', (vector) => {
    const response = emptyResponse()
    const raw = vector.response
    response.text = raw.text ?? ''
    if (raw.kind === 'blanks') response.blanks = raw.payload
    if (raw.kind === 'match') response.pairs = raw.payload
    if (raw.kind === 'order') {
      response.order = raw.payload
      response.text = raw.payload.join(',')
    }
    const result = judgeResponseForContract(questionFromVector(vector.question), response, vector.policy as JudgePolicy)
    expect(result.correct, vector.id).toBe(vector.expected.correct)
    expect(result.partial, vector.id).toBe(vector.expected.partial)
    expect(result.pending, vector.id).toBe(vector.expected.pending)
    expect(result.pendingReview, vector.id).toBe(vector.expected.pendingReview)
    expect(result.earned, vector.id).toBeCloseTo(vector.expected.earned, 6)
  })
})
