/**
 * 学习端成绩与复盘模型。
 *
 * 这里不依赖 Vue / DOM：服务端记录、交卷后的本地判分和增量同步都归一到同一结构，
 * 避免报告、答题卡、错题本各自解释 pending / partial / correct。
 */

import type { Question, QuestionType } from '../../types'

export type LearningAnswerStatus =
  | 'correct'
  | 'partial'
  | 'wrong'
  | 'blank'
  | 'pending_review'
  | 'pending_key'

export type LearningGradingStatus = 'provisional' | 'pending_review' | 'complete' | 'not_required'

export interface LearningOption {
  key: string
  text: string
}

export interface LearningRubricItem {
  label: string
  score?: number
  full?: number
}

export interface LearningAnswer {
  gid: string
  /** 仅局域网旧接口使用；Server 记录以 gid 为准。 */
  localId?: number
  position: number
  no: number
  type: string
  subject: string
  stem: string
  material: string
  options: LearningOption[]
  answer: string
  analysis: string
  responseJson?: Question['responseJson']
  gradingJson?: Question['gradingJson']
  keywords?: string
  optionLayout?: string
  knowledge: string
  note: string
  userAnswer: string
  /** Server-authoritative count of frozen/bound private originals (never raw ids or bytes). */
  privatePageCount?: number
  answerState?: unknown
  correct: boolean
  partial: boolean
  pending: boolean
  pendingReview: boolean
  reviewStatus: string
  earned: number
  full: number
  selfEarned?: number
  rev: number
  gradingSource: string
  gradingVersion: string
  gradedAt: number
  comment: string
  rubric: LearningRubricItem[]
  rubricRaw?: unknown
  aiSuggestion?: unknown
  /** 旧记录没有快照时为 false；不能把当前题面冒充历史题面。 */
  hasSnapshot: boolean
  snapshotFingerprint: string
  snapshotSourceQuestionRev?: number
  currentQuestionRev?: number
  currentQuestionFingerprint?: string
  contentFingerprint?: string
}

export function answerToQuestion(a: LearningAnswer, index = 0): Question {
  return {
    _uid: index + 1,
    id: a.localId,
    serverGid: a.gid,
    type: a.type as QuestionType,
    subject: a.subject,
    material: a.material,
    images: '',
    stem: a.stem,
    options: a.options,
    answer: a.answer,
    analysis: a.analysis,
    knowledge: a.knowledge,
    difficulty: '',
    region: '',
    source: '',
    year: '',
    keywords: a.keywords ?? '',
    optionLayout: a.optionLayout ?? '',
    responseJson: a.responseJson,
    gradingJson: a.gradingJson,
    score: a.full,
    note: a.note,
  }
}

export interface LearningRecord {
  gid: string
  clientSessionId: string
  submissionId?: string
  paperGid: string
  paperName: string
  name: string
  mode: string
  status: string
  scope: string
  preset?: string
  sourceKey?: string
  gradingStatus: string
  gradingSource: string
  gradingVersion: string
  gradedAt: number
  startedAt: number
  submittedAt: number
  durationSec: number
  lastPosition?: number
  lastSavedAt?: number
  score: number
  fullScore: number
  correctRate: number
  rev: number
  updatedAt: number
  contentFingerprint: string
  /** 服务端保存的原始题集/会话设置；可能是对象、JSON 字符串或空值。 */
  selection?: unknown
  settings?: unknown
  answers: LearningAnswer[]
  /** 只拉到答案修订、尚未收到记录头时为 true，界面提示刷新汇总。 */
  summaryStale?: boolean
}

export interface LearningSummary {
  total: number
  answered: number
  correct: number
  partial: number
  wrong: number
  blank: number
  pendingReview: number
  pendingKey: number
  score: number
  fullScore: number
  correctRate: number
  gradingStatus: LearningGradingStatus
  final: boolean
}

export interface LearningModuleStat {
  name: string
  total: number
  correct: number
  partial: number
  wrong: number
  pending: number
  earned: number
  full: number
}

export type AnswerFilter = 'all' | 'wrong' | 'favorite' | 'pending' | 'correct'

export function isAnsweredAnswer(a: Pick<LearningAnswer, 'userAnswer' | 'answerState' | 'privatePageCount'>): boolean {
  if (Number.isSafeInteger(a.privatePageCount) && a.privatePageCount! > 0) return true
  if (typeof a.userAnswer === 'string' && a.userAnswer.trim()) return true
  const state = a.answerState as { text?: unknown; blanks?: unknown; pairs?: unknown; order?: unknown } | undefined
  if (!state || typeof state !== 'object') return false
  if (typeof state.text === 'string' && state.text.trim()) return true
  if (Array.isArray(state.blanks) && state.blanks.some((x) => String(x ?? '').trim())) return true
  if (state.pairs && typeof state.pairs === 'object' && Object.keys(state.pairs).length) return true
  return Array.isArray(state.order) && state.order.some((x) => String(x ?? '').trim())
}

/** 状态优先级：缺答案 > 待人工 > 未答 > 正确 / 部分 / 错误。 */
export function answerStatus(a: LearningAnswer): LearningAnswerStatus {
  if (a.pending) return 'pending_key'
  if (a.pendingReview || a.reviewStatus === 'pending' || a.reviewStatus === 'pending_review') {
    return 'pending_review'
  }
  if (!isAnsweredAnswer(a)) return 'blank'
  if (a.correct) return 'correct'
  if (a.partial) return 'partial'
  return 'wrong'
}

export const ANSWER_STATUS_TEXT: Record<LearningAnswerStatus, string> = {
  correct: '答对',
  partial: '部分分',
  wrong: '答错',
  blank: '未作答',
  pending_review: '待人工评分',
  pending_key: '题目版本待核对',
}

/** Revision numbers track all writes, including deterministic automatic grading; they do not prove human review. */
export function isHumanRevised(a: LearningAnswer): boolean {
  return a.gradingSource === 'human'
    || (a.gradingSource === 'server_confirmed' && a.reviewStatus === 'confirmed')
}

export function gradingStatusOf(record: Pick<LearningRecord, 'gradingStatus'>, summary: Pick<LearningSummary, 'pendingReview' | 'pendingKey'>): LearningGradingStatus {
  if (record.gradingStatus === 'not_required') return 'not_required'
  if (summary.pendingReview > 0 || record.gradingStatus === 'pending_review') return 'pending_review'
  if (summary.pendingKey > 0) return 'provisional'
  if (record.gradingStatus === 'complete') return 'complete'
  // 旧记录没有 gradingStatus：仍按逐题结果推断，不能误称最终成绩。
  return summary.pendingReview > 0 ? 'pending_review' : 'complete'
}

export function summarizeLearningRecord(record: LearningRecord): LearningSummary {
  const counts = {
    correct: 0,
    partial: 0,
    wrong: 0,
    blank: 0,
    pendingReview: 0,
    pendingKey: 0,
    answered: 0,
  }
  for (const a of record.answers) {
    const status = answerStatus(a)
    if (status === 'correct') counts.correct += 1
    else if (status === 'partial') counts.partial += 1
    else if (status === 'wrong') counts.wrong += 1
    else if (status === 'blank') counts.blank += 1
    else if (status === 'pending_review') counts.pendingReview += 1
    else counts.pendingKey += 1
    if (status !== 'blank' && status !== 'pending_key' && isAnsweredAnswer(a)) counts.answered += 1
  }
  const denominator = counts.correct + counts.partial + counts.wrong
  const correctRate = denominator > 0 ? counts.correct / denominator : 0
  const provisional = counts.pendingReview > 0 || counts.pendingKey > 0
  const grading = gradingStatusOf(record, { ...counts })
  return {
    total: record.answers.length,
    ...counts,
    score: Number.isFinite(record.score) ? record.score : 0,
    fullScore: Number.isFinite(record.fullScore) ? record.fullScore : 0,
    correctRate,
    gradingStatus: grading,
    final: grading === 'complete' && !provisional,
  }
}

export function moduleStatistics(record: LearningRecord): LearningModuleStat[] {
  const map = new Map<string, LearningModuleStat>()
  for (const a of record.answers) {
    const name = a.subject || a.knowledge || '整卷'
    const row = map.get(name) ?? {
      name, total: 0, correct: 0, partial: 0, wrong: 0, pending: 0, earned: 0, full: 0,
    }
    const status = answerStatus(a)
    row.total += 1
    if (status === 'correct') row.correct += 1
    else if (status === 'partial') row.partial += 1
    else if (status === 'wrong') row.wrong += 1
    else if (status === 'pending_review' || status === 'pending_key') row.pending += 1
    row.earned += Number.isFinite(a.earned) ? a.earned : 0
    row.full += Number.isFinite(a.full) ? a.full : 0
    map.set(name, row)
  }
  return [...map.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
}

export function filterReportAnswers(
  answers: LearningAnswer[],
  filter: AnswerFilter,
  favoriteGids: ReadonlySet<string>,
): LearningAnswer[] {
  return answers.filter((a) => {
    const status = answerStatus(a)
    if (filter === 'wrong') return status === 'wrong' || status === 'partial' || status === 'blank'
    if (filter === 'pending') return status === 'pending_review' || status === 'pending_key'
    if (filter === 'correct') return status === 'correct'
    if (filter === 'favorite') return favoriteGids.has(a.gid)
    return true
  })
}

export function formatDuration(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(Number.isFinite(totalSeconds) ? totalSeconds : 0))
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`
}

/** 倒计时以 startedAt 为唯一时间源；刷新或从其他标签恢复都不会重新获得完整时长。 */
export function remainingExamSeconds(startedAt: number, durationMin: number, now = Date.now()): number | null {
  if (!Number.isFinite(durationMin) || durationMin <= 0) return null
  const elapsed = Math.max(0, (now - startedAt) / 1000)
  return Math.max(0, Math.ceil(durationMin * 60 - elapsed))
}

export function parseRubric(raw: unknown): LearningRubricItem[] {
  if (!raw) return []
  let value = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch { return [] }
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      if (typeof item === 'string') return { label: item || `要点 ${index + 1}` }
      const row = (item ?? {}) as Record<string, unknown>
      const score = Number(row.score ?? row.earned ?? row.points)
      const full = Number(row.full ?? row.maxScore ?? row.max)
      return {
        label: String(row.label ?? row.text ?? row.description ?? row.name ?? `要点 ${index + 1}`),
        ...(Number.isFinite(score) ? { score } : {}),
        ...(Number.isFinite(full) ? { full } : {}),
      }
    }).filter((x) => x.label)
  }
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).map(([label, rawScore]) => {
      if (rawScore && typeof rawScore === 'object') {
        const row = rawScore as Record<string, unknown>
        const score = Number(row.score ?? row.earned)
        const full = Number(row.full ?? row.maxScore)
        return {
          label: String(row.label ?? row.text ?? label),
          ...(Number.isFinite(score) ? { score } : {}),
          ...(Number.isFinite(full) ? { full } : {}),
        }
      }
      const score = Number(rawScore)
      return { label, ...(Number.isFinite(score) ? { score } : {}) }
    })
  }
  return []
}

function numberValue(...values: unknown[]): number {
  for (const value of values) {
    const n = Number(value)
    if (Number.isFinite(n)) return n
  }
  return 0
}

function stringValue(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string') return value
  }
  return ''
}

/** 将 sync/changes?expand=true 的答案修订合并到当前记录；高 rev 才生效。 */
export function mergeAnswerRevision(answer: LearningAnswer, payload: Record<string, unknown>): LearningAnswer {
  const rev = numberValue(payload.rev, answer.rev)
  if (rev < answer.rev) return answer
  const next: LearningAnswer = {
    ...answer,
    rev,
    earned: payload.earned === undefined ? answer.earned : numberValue(payload.earned),
    full: payload.full === undefined ? answer.full : numberValue(payload.full, answer.full),
    correct: payload.correct === undefined ? answer.correct : !!payload.correct,
    partial: payload.partial === undefined ? answer.partial : !!payload.partial,
    pending: payload.pending === undefined ? answer.pending : !!payload.pending,
    pendingReview: payload.pendingReview === undefined ? answer.pendingReview : !!payload.pendingReview,
    reviewStatus: stringValue(payload.reviewStatus, answer.reviewStatus),
    gradingSource: stringValue(payload.gradingSource, answer.gradingSource),
    gradingVersion: stringValue(payload.gradingVersion, answer.gradingVersion),
    gradedAt: payload.gradedAt === undefined ? answer.gradedAt : numberValue(payload.gradedAt),
    comment: payload.comment === undefined ? answer.comment : stringValue(payload.comment),
    rubricRaw: payload.rubricScoresJson ?? answer.rubricRaw,
    rubric: payload.rubricScoresJson === undefined ? answer.rubric : parseRubric(payload.rubricScoresJson),
    answerState: payload.answerStateJson ?? answer.answerState,
    privatePageCount:payload.privatePageCount===undefined?answer.privatePageCount:Math.max(0,numberValue(payload.privatePageCount)),
    aiSuggestion:payload.aiSuggestionJson??payload.aiSuggestion??answer.aiSuggestion,
    userAnswer: payload.userAnswer === undefined ? answer.userAnswer : stringValue(payload.userAnswer),
  }
  return next
}

export interface LearningChange {
  entity: string
  gid: string
  rev?: number
  seq?: number
  payload?: unknown
}

/** 合并记录头与逐题修订。答案先到时保留旧汇总并标记 stale，等记录头变化后由调用方重取。 */
export function mergeLearningChanges(
  record: LearningRecord,
  changes: LearningChange[],
): { record: LearningRecord; touched: boolean; answerTouched: boolean } {
  let next = record
  let touched = false
  let answerTouched = false
  for (const change of changes) {
    const payload = change.payload && typeof change.payload === 'object'
      ? change.payload as Record<string, unknown>
      : null
    if (!payload) continue
    if (change.entity === 'record' && change.gid === record.gid) {
      const rev = numberValue(payload.rev, change.rev, next.rev)
      if (rev >= next.rev) {
        next = {
          ...next,
          rev,
          score: payload.score === undefined ? next.score : numberValue(payload.score),
          fullScore: payload.fullScore === undefined ? next.fullScore : numberValue(payload.fullScore),
          correctRate: payload.correctRate === undefined ? next.correctRate : numberValue(payload.correctRate),
          gradingStatus: stringValue(payload.gradingStatus, next.gradingStatus),
          gradingSource: stringValue(payload.gradingSource, next.gradingSource),
          gradingVersion: stringValue(payload.gradingVersion, next.gradingVersion),
          gradedAt: payload.gradedAt === undefined ? next.gradedAt : numberValue(payload.gradedAt),
          status: stringValue(payload.status, next.status),
          durationSec: payload.durationSec === undefined ? next.durationSec : numberValue(payload.durationSec),
          updatedAt: payload.updatedAt === undefined ? next.updatedAt : numberValue(payload.updatedAt),
          summaryStale: false,
        }
        touched = true
      }
    }
    if (change.entity === 'record_answer') {
      // 新变更使用复合键，优先读取载荷里的题号和记录归属。
      const answerRecordGid = stringValue(payload.recordGid)
      if (answerRecordGid && answerRecordGid !== record.gid) continue
      const gid = stringValue(payload.questionGid, change.gid)
      const index = next.answers.findIndex((a) => a.gid === gid)
      if (index >= 0) {
        const old = next.answers[index]
        const merged = mergeAnswerRevision(old, payload)
        if (merged !== old) {
          const answers = next.answers.slice()
          answers[index] = merged
          next = { ...next, answers, summaryStale: true }
          touched = true
          answerTouched = true
        }
      }
    }
  }
  return { record: next, touched, answerTouched }
}

/** 从当前题号、标记和待评状态生成可访问的答题卡说明。 */
export function answerBoardLabel(a: LearningAnswer | undefined, index: number, marked: boolean, current: boolean): string {
  const status = a ? ANSWER_STATUS_TEXT[answerStatus(a)] : '未作答'
  return `第 ${index + 1} 题，${status}${marked ? '，已标记' : ''}${current ? '，当前题' : ''}`
}
