import test from 'node:test'
import assert from 'node:assert/strict'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { readFileSync } from 'node:fs'
import {
  enums, answerVectors, reviewVectors, readContract, normalizeQuestionType,
  normalizePaperKind, normalizeAnswerStatus, reviewDedupeKey, assertSession,
  assertReviewEvent, applyReviewVector,
} from '../index.mjs'

const ajv = new Ajv2020({ allErrors: true, strict: false })
addFormats(ajv)
const sessionSchema = readContract('exam-session.schema.json')
const paperSchema = readContract('paper-metadata.schema.json')

test('JSON Schemas compile and accept valid minimal payloads', () => {
  const validateSession = ajv.compile(sessionSchema)
  const session = {
    schemaVersion: 1,
    clientSessionId: 'client-1',
    sessionMode: 'exam',
    sourceType: 'paper',
    preset: 'paper_exam',
    status: 'ongoing',
    gradingStatus: 'not_required',
    settings: { timingEnabled: true, durationMin: 120, order: 'paper', feedback: 'after_submit' },
    customFutureField: { keep: true },
  }
  assert.equal(validateSession(session), true, JSON.stringify(validateSession.errors))
  const validatePaper = ajv.compile(paperSchema)
  assert.equal(validatePaper({ sourceKind: 'real', examYear: '2025', unknown: 1 }), true)
  assert.equal(validatePaper({ sourceKind: 'REAL' }), false)
})

test('enum aliases are deterministic and never guess paper kind', () => {
  assert.equal(normalizeQuestionType('truefalse'), 'judge')
  assert.equal(normalizeQuestionType('JUDGE'), 'judge')
  assert.equal(normalizeQuestionType('unknown'), null)
  assert.equal(normalizePaperKind('REAL'), 'real')
  assert.equal(normalizePaperKind('unknown'), null)
  assert.equal(normalizePaperKind(undefined), 'other')
  assert.equal(normalizeAnswerStatus('right'), 'correct')
  assert.deepEqual(enums.recordStatuses, ['ongoing', 'done', 'abandoned'])
})

test('session validation rejects ambiguous or incomplete settings', () => {
  const base = {
    schemaVersion: 1, clientSessionId: 'c1', sessionMode: 'practice', sourceType: 'favorite',
    status: 'ongoing', settings: { timingEnabled: false, durationMin: 0, order: 'paper', feedback: 'after_confirm' },
  }
  assertSession(base)
  assert.throws(() => assertSession({ ...base, clientSessionId: '' }), /clientSessionId/)
  assert.throws(() => assertSession({ ...base, sessionMode: 'submitted' }), /sessionMode/)
  assert.throws(() => assertSession({ ...base, preset: 'unknown_preset' }), /preset/)
  assert.throws(() => assertSession({ ...base, startedAt: -1 }), /startedAt/)
  assert.throws(() => assertSession({ ...base, lastPosition: 1.5 }), /lastPosition/)
  assert.throws(() => assertSession({ ...base, settings: { ...base.settings, durationMin: -1 } }), /durationMin/)
  assert.throws(() => assertSession({ ...base, settings: { ...base.settings, order: 'randomly' } }), /order/)
})

test('all catalog modes, sources, presets and grading statuses accept valid sessions', () => {
  for (const sessionMode of enums.sessionModes) {
    for (const sourceType of enums.sourceTypes) {
      for (const status of enums.recordStatuses) {
        for (const gradingStatus of enums.gradingStatuses) {
          assertSession({
            schemaVersion: 1, clientSessionId: `c-${sessionMode}`, sessionMode, sourceType, status,
            gradingStatus,
            settings: { timingEnabled: false, durationMin: 0, order: 'paper', feedback: 'after_confirm' },
          })
        }
      }
    }
  }
  for (const preset of enums.presets) {
    assertSession({
      schemaVersion: 1, clientSessionId: `p-${preset}`, sessionMode: 'practice', sourceType: 'manual',
      preset, status: 'ongoing',
      settings: { timingEnabled: false, durationMin: 0, order: 'paper', feedback: 'after_confirm' },
    })
  }
})

test('unknown nested fields survive validation and JSON write-back', () => {
  const value = {
    schemaVersion: 1, clientSessionId: 'c1', sessionMode: 'exam', sourceType: 'paper',
    status: 'ongoing',
    settings: {
      timingEnabled: true, durationMin: 60, order: 'paper', feedback: 'after_submit',
      futureSetting: { keep: true },
    },
    futureExtension: [{ keep: '完整保留' }],
  }
  const before = JSON.stringify(value)
  assert.equal(assertSession(value), value)
  assert.equal(JSON.stringify(value), before)
  const roundTrip = JSON.parse(JSON.stringify(value))
  assert.equal(roundTrip.futureExtension[0].keep, '完整保留')
  assert.equal(roundTrip.settings.futureSetting.keep, true)
})

test('answer vectors are structurally complete and cover every top-level type', () => {
  const covered = new Set(answerVectors.cases.map((c) => c.question.type))
  for (const type of enums.questionTypes) assert.ok(covered.has(type), `missing answer vector for ${type}`)
  for (const c of answerVectors.cases) {
    assert.ok(c.id && c.question.answer !== undefined && c.response && c.expected)
    assert.ok(c.expected.earned >= 0)
    assert.ok(enums.answerOutcomes.includes(c.expected.status))
  }
})

test('review dedupe key includes question, answer revision and action', () => {
  const [a, b, revised, withdrawn] = reviewVectors.dedupeCases
  assert.equal(reviewDedupeKey(a), a.expectedKey)
  assert.equal(reviewDedupeKey(b), b.expectedKey)
  assert.notEqual(reviewDedupeKey(a), reviewDedupeKey(b))
  assert.equal(reviewDedupeKey(revised), revised.expectedKey)
  assert.equal(reviewDedupeKey(withdrawn), withdrawn.expectedKey)
  assert.throws(() => reviewDedupeKey({ eventType: 'result', recordGid: 'r', questionGid: 'q', answerRev: 0 }))
})

test('review state transitions follow the fixed explainable ladder', () => {
  for (const c of reviewVectors.cases.filter((x) => !x.ignored && !x.expectedDue?.includes('T'))) {
    const result = applyReviewVector({ box: c.box, status: c.status }, c)
    assert.equal(result.box, c.expectedBox, c.id)
    assert.equal(result.status, c.expectedStatus, c.id)
  }
  const event = {
    eventId: 'e1', dedupeKey: 'result:r1:q1:1', eventType: 'result', outcome: 'wrong', occurredAt: 1,
    recordGid: 'r1', questionGid: 'q1', recordAnswerRev: 1,
  }
  assertReviewEvent(event)
  assert.throws(() => assertReviewEvent({ ...event, dedupeKey: 'wrong' }), /dedupeKey/)
})

test('compatibility file keeps Android v20 as explicit migration baseline', () => {
  const compatibility = readContract('compatibility.json')
  assert.equal(compatibility.previousAndroidDbVersion, 20)
  assert.equal(compatibility.minAndroidDbVersion, 21)
  assert.equal(compatibility.unknownFields, 'preserve')
  const docs = readFileSync(new URL('../../../docs/21-Server端schema与API契约.md', import.meta.url), 'utf8')
  assert.ok(docs.includes('position'))
  assert.ok(docs.includes('pendingReview'))
})
