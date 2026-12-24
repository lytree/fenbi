export interface SessionSettings {
  timingEnabled: boolean
  durationMin: number
  order: 'paper' | 'random'
  feedback: 'immediate' | 'after_confirm' | 'after_submit' | 'none'
  showAnalysis?: 'immediate' | 'after_confirm' | 'after_submit' | 'none'
  includePartialWrong?: boolean
  timeZone?: string
  submitReason?: string
  [key: string]: unknown
}

export interface ExamSession {
  schemaVersion: 1
  clientSessionId: string
  recordGid?: string | null
  sessionMode: 'exam' | 'practice' | 'recite' | 'review'
  sourceType: 'paper' | 'scope' | 'record_wrong' | 'favorite' | 'review_due' | 'manual'
  sourceKey?: string
  preset?: string
  status: 'ongoing' | 'done' | 'abandoned'
  gradingStatus?: 'not_required' | 'pending_review' | 'complete'
  settings: SessionSettings
  [key: string]: unknown
}

export interface ReviewEvent {
  eventId: string
  dedupeKey: string
  eventType: 'result' | 'withdrawn' | 'manual_override'
  outcome: 'correct' | 'partial' | 'wrong' | 'skipped'
  occurredAt: number
  recordGid: string
  questionGid: string
  recordAnswerRev?: number
  actionId?: string
  [key: string]: unknown
}

export const enums: {
  paperProfiles: string[]
  paperKinds: string[]
  sessionModes: string[]
  sourceTypes: string[]
  presets: string[]
  recordStatuses: string[]
  gradingStatuses: string[]
  answerOutcomes: string[]
  reviewEventTypes: string[]
  reviewOutcomes: string[]
  reviewStates: string[]
  questionTypes: string[]
  questionTypeAliases: Record<string, string>
  [key: string]: unknown
}
export const compatibility: Record<string, unknown>
export const answerVectors: { schemaVersion: number; cases: any[] }
export const attemptPackageVectors: {
  schemaVersion: number
  packages: Array<{ id: string; valid: boolean; errors?: string[]; package: Record<string, unknown> }>
  gradingRevisions: any[]
  annotations: any[]
}
export const reviewVectors: { schemaVersion: number; intervalsDays: number[]; cases: any[]; dedupeCases: any[] }
export function normalizeQuestionType(raw: unknown): string | null
export function normalizePaperKind(raw: unknown): string | null
export function normalizeAnswerStatus(raw: unknown): string
export function reviewDedupeKey(event: Partial<ReviewEvent> & { answerRev?: number }): string
export function assertSession(value: unknown): ExamSession
export function assertReviewEvent(value: unknown): ReviewEvent
