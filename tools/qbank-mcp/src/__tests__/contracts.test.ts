import test from 'node:test'
import assert from 'node:assert/strict'
import {
  enums, normalizeQuestionType, normalizePaperKind, reviewDedupeKey,
  assertSession, answerVectors,
} from '@fenbi/contracts'
import { QUESTION_TYPES, PAPER_PROFILES } from '../schema.js'

test('MCP question types accept shared canonical names and legacy aliases', () => {
  for (const type of enums.questionTypes) {
    const canonical = type === 'judge' ? 'truefalse' : type
    assert.ok(QUESTION_TYPES.includes(canonical as never), `MCP missing ${canonical}`)
    assert.equal(normalizeQuestionType(canonical), type)
  }
  for (const profile of enums.paperProfiles) assert.ok(PAPER_PROFILES.includes(profile as never))
})

test('MCP and shared session defaults agree', () => {
  const session = {
    schemaVersion: 1,
    clientSessionId: 'mcp-test-1',
    sessionMode: 'exam',
    sourceType: 'paper',
    status: 'ongoing',
    settings: { timingEnabled: false, durationMin: 0, order: 'paper', feedback: 'after_submit' },
  }
  assert.equal(assertSession(session), session)
  assert.equal(normalizePaperKind('MOCK'), 'mock')
  assert.equal(normalizePaperKind('not-a-kind'), null)
  assert.equal(reviewDedupeKey({ eventType: 'result', recordGid: 'r', questionGid: 'q', answerRev: 1 }), 'result:r:q:1')
  assert.ok(answerVectors.cases.length >= 10)
})
