import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
export const contractPath = (name) => join(here, name)
export const readContract = (name) => JSON.parse(readFileSync(contractPath(name), 'utf8'))

export const enums = readContract('enums.json')
export const compatibility = readContract('compatibility.json')
export const answerVectors = readContract('answer-vectors.json')
export const attemptPackageVectors = readContract('attempt-package-vectors.json')
export const reviewVectors = readContract('review-vectors.json')
export const formulaVectors = readContract('formula-vectors.json')
export * from './formula.mjs'
export * from './offline.mjs'

export const normalizeQuestionType = (raw) => {
  const value = String(raw ?? '').trim()
  const lowered = value.toLowerCase()
  if (enums.questionTypes.includes(lowered)) return lowered
  return enums.questionTypeAliases[lowered] ?? null
}

export const normalizePaperKind = (raw) => {
  const value = String(raw ?? 'other').trim().toLowerCase()
  return enums.paperKinds.includes(value) ? value : null
}

export const normalizeAnswerStatus = (raw) => raw === 'right' ? 'correct' : raw

export const reviewDedupeKey = ({ eventType, recordGid, questionGid, answerRev, actionId }) => {
  if (!recordGid || !questionGid) throw new Error('recordGid and questionGid are required')
  if (eventType === 'withdrawn') return `withdraw:${recordGid}:${questionGid}`
  if (eventType === 'manual_override') {
    if (!actionId) throw new Error('actionId is required for manual_override')
    return `manual:${recordGid}:${questionGid}:${actionId}`
  }
  if (!Number.isInteger(answerRev) || answerRev < 1) throw new Error('answerRev must be positive')
  return `result:${recordGid}:${questionGid}:${answerRev}`
}

const requireNonNegativeInteger = (value, field, required = false) => {
  if (value === undefined || value === null) {
    if (required) throw new Error(`${field} is required`)
    return
  }
  if (!Number.isInteger(value) || value < 0) throw new Error(`${field} must be a non-negative integer`)
}

/** Structural validation for contract payloads; JSON Schema remains the source for external validators. */
export const assertSession = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('session must be an object')
  if (value.schemaVersion !== 1) throw new Error('schemaVersion must be 1')
  if (!value.clientSessionId || typeof value.clientSessionId !== 'string') throw new Error('clientSessionId is required')
  if (!enums.sessionModes.includes(value.sessionMode)) throw new Error('invalid sessionMode')
  if (!enums.sourceTypes.includes(value.sourceType)) throw new Error('invalid sourceType')
  if (!enums.recordStatuses.includes(value.status)) throw new Error('invalid status')
  if (value.preset !== undefined && !enums.presets.includes(value.preset)) throw new Error('invalid preset')
  if (value.gradingStatus !== undefined && !enums.gradingStatuses.includes(value.gradingStatus)) throw new Error('invalid gradingStatus')
  requireNonNegativeInteger(value.lastPosition, 'lastPosition')
  requireNonNegativeInteger(value.lastSavedAt, 'lastSavedAt')
  requireNonNegativeInteger(value.startedAt, 'startedAt')
  requireNonNegativeInteger(value.submittedAt, 'submittedAt')
  requireNonNegativeInteger(value.durationSec, 'durationSec')
  const settings = value.settings
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('settings is required')
  if (typeof settings.timingEnabled !== 'boolean') throw new Error('settings.timingEnabled must be boolean')
  if (typeof settings.durationMin !== 'number' || !Number.isFinite(settings.durationMin) || settings.durationMin < 0) throw new Error('settings.durationMin must be non-negative')
  if (!enums.orders.includes(settings.order)) throw new Error('invalid settings.order')
  if (!enums.feedbackModes.includes(settings.feedback)) throw new Error('invalid settings.feedback')
  return value
}

export const assertReviewEvent = (value) => {
  if (!value || typeof value !== 'object') throw new Error('event must be object')
  if (!value.eventId) throw new Error('eventId is required')
  if (!enums.reviewEventTypes.includes(value.eventType)) throw new Error('invalid eventType')
  if (!enums.reviewOutcomes.includes(value.outcome)) throw new Error('invalid outcome')
  if (!Number.isInteger(value.occurredAt) || value.occurredAt < 0) throw new Error('occurredAt must be a non-negative integer')
  if (value.accountSeq !== undefined && (!Number.isInteger(value.accountSeq) || value.accountSeq < 0)) {
    throw new Error('accountSeq must be a non-negative integer')
  }
  const expected = reviewDedupeKey({ ...value, answerRev: value.recordAnswerRev })
  if (value.dedupeKey !== expected) throw new Error(`dedupeKey must be ${expected}`)
  return value
}

export const applyReviewVector = (state, vector) => {
  if (vector.ignored) return { ...state }
  const intervals = reviewVectors.intervalsDays
  const next = { ...state }
  if (vector.action === 'suspend') next.status = 'suspended'
  else if (vector.action === 'resume') next.status = 'active'
  if (vector.action === 'skip_today') return next
  if (vector.outcome === 'wrong' || vector.action === 'manual_fuzzy') {
    next.box = 0
    next.days = intervals[0]
  } else if (vector.outcome === 'partial') {
    next.box = Math.max(0, state.box - 1)
    next.days = intervals[next.box]
  } else if (vector.outcome === 'correct' && vector.source === 'review_due') {
    if (state.box >= 5) {
      next.status = state.status === 'suspended' ? 'suspended' : 'mastered'
      next.days = null
      return next
    }
    next.box = state.box + 1
    next.days = intervals[next.box]
  }
  return next
}
