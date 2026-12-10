/**
 * 新学习壳的答题会话编排。
 *
 * 仍使用 `exam.ts` 的题型状态、判分和 IndexedDB 草稿；这里只负责旧 ExamOverlay
 * 未覆盖的标记/倒计时，以及带幂等重查的正式交卷。开考时不提前创建 ongoing 记录，
 * 因此快速交卷不会与旧的异步建会话竞争同一个 recordGid。
 */
import { reactive } from 'vue'
import {
  exam, expectedBlankCount, judgeExam, orderItems, persistExamDraft, scoreOf,
} from './exam'
import type { ExamResponse } from './exam'
import { currentSheet } from './paper-store'
import { resolveSession, type SessionOverrides, type SessionPreset } from './session'
import type { Question } from './types'
import {
  clearDraftPointer, loadDraft, newSessionId, readDraftPointer, writeDraftPointer,
} from './exam-draft'
import { learningApi } from './learning-api'
import { recordExamResults } from './review'
import { questionGidOf, reviewDedupeKey } from './review'
import type { OutboxSeed } from './offline-db'

export interface LearningStartOptions {
  preset?: SessionPreset
  overrides?: SessionOverrides
  recordSource?: number
  wrongOnly?: boolean
  paperGid?: string
  paperName?: string
  sheetKey?: string
  scope?: string
  sourceKey?: string
  contentFingerprint?: string
}

export interface LearningSessionExtras {
  marked: number[]
  materialMode: 'split' | 'stack'
  materialWidth: number
}

const EXTRA_PREFIX = 'qbank.learning.session.'
let sessionPaperGid = ''
let sessionSourceKey = ''
let sessionContentFingerprint = ''

export const learningSubmit = reactive({
  busy: false,
  error: '',
  saved: false,
  recordGid: '',
  replayed: false,
  /** 网络不可用时成绩先落在本机 outbox，页面可提示稍后补传。 */
  queued: false,
})

function extrasKey(sessionId: string): string {
  return `${EXTRA_PREFIX}${sessionId}`
}

export function loadSessionExtras(sessionId: string): LearningSessionExtras {
  const fallback: LearningSessionExtras = { marked: [], materialMode: 'split', materialWidth: 42 }
  if (!sessionId) return fallback
  try {
    const raw = JSON.parse(localStorage.getItem(extrasKey(sessionId)) || 'null') as Partial<LearningSessionExtras> | null
    if (!raw || typeof raw !== 'object') return fallback
    return {
      marked: Array.isArray(raw.marked)
        ? [...new Set(raw.marked.filter((n): n is number => Number.isInteger(n) && n > 0))]
        : [],
      materialMode: raw.materialMode === 'stack' ? 'stack' : 'split',
      materialWidth: Number.isFinite(raw.materialWidth)
        ? Math.min(60, Math.max(28, Number(raw.materialWidth))) : 42,
    }
  } catch {
    return fallback
  }
}

export function saveSessionExtras(extras: LearningSessionExtras): void {
  if (!exam.sessionId) return
  try {
    localStorage.setItem(extrasKey(exam.sessionId), JSON.stringify(extras))
  } catch {
    // 标记是辅助状态；IndexedDB 草稿失败会单独提示，这里不阻塞作答。
  }
}

export function clearSessionExtras(sessionId: string): void {
  if (!sessionId) return
  try { localStorage.removeItem(extrasKey(sessionId)) } catch { /* ignore */ }
}

/** 与 startExam 使用同一指针规则，因此旧学习页保存的草稿也能恢复。 */
export function startLearningExam(questions: Question[], title: string, options: LearningStartOptions = {}): void {
  const sheet = currentSheet()
  const preset = options.preset ?? 'paper_practice'
  const settings = resolveSession(preset, options.overrides)
  const paperGid = options.paperGid ?? String(sheet?.serverGid ?? '')
  const sheetKey = options.sheetKey ?? String(sheet?.id ?? sheet?.name ?? 'sheet')

  exam.open = true
  exam.preset = preset
  exam.settings = settings
  exam.title = title
  exam.paperName = options.paperName ?? sheet?.name ?? ''
  exam.paperGid = paperGid
  exam.recordSource = options.recordSource ?? 0
  exam.wrongOnly = options.wrongOnly ?? false
  exam.questions = questions
  exam.answers = {}
  exam.confirmed = {}
  exam.confirmedResults = {}
  exam.excludedUids = []
  exam.position = 0
  exam.draftError = ''
  exam.recordGid = ''
  exam.recordRev = 0
  exam.remoteNote = ''
  exam.draftRevs = {}
  exam.draftConflicts = {}
  exam.draftSyncing = false
  exam.lastDraftPush = 0
  exam.sheetKey = sheetKey
  sessionPaperGid = paperGid
  sessionSourceKey = options.sourceKey ?? options.scope ?? ''
  sessionContentFingerprint = options.contentFingerprint ?? ''
  const previous = readDraftPointer(paperGid, sheetKey)
  exam.sessionId = previous || newSessionId()
  writeDraftPointer(paperGid, sheetKey, exam.sessionId)
  questions.forEach((q, index) => {
    const response = emptyResponse()
    if (q.type === 'fill') response.blanks = Array(expectedBlankCount(q)).fill('')
    if (q.type === 'order') response.order = orderItems(q).map((x) => x.id)
    exam.answers[q._uid] = response
    ;(q as Question & { _examLabel?: string })._examLabel = `第 ${index + 1} 题`
  })
  exam.startedAt = Date.now()
  exam.durationSec = 0
  exam.submitted = false
  exam.saved = false
  exam.saveError = ''
  exam.results = []
  exam.summary = null
  learningSubmit.busy = false
  learningSubmit.error = ''
  learningSubmit.saved = false
  learningSubmit.recordGid = ''
  learningSubmit.replayed = false
  learningSubmit.queued = false

  try {
    localStorage.setItem('qbank-last-exam-gids', JSON.stringify(questions.map(questionGidOf).filter(Boolean)))
    localStorage.setItem('qbank-last-exam-name', title)
  } catch { /* 隐私模式不影响开考 */ }
}

function emptyResponse(): ExamResponse {
  return { text: '', blanks: [], pairs: {}, order: [] }
}

/** 恢复答案/位置/开始时间；标记与材料偏好由组件从 extras 恢复。 */
export async function restoreLearningDraft(): Promise<boolean> {
  if (!exam.sessionId) return false
  const sessionId = exam.sessionId
  try {
    const draft = await loadDraft(sessionId)
    if (!draft || draft.paperGid !== exam.paperGid || draft.sheetKey !== exam.sheetKey) return false
    for (const q of exam.questions) {
      const saved = draft.answers[q._uid]
      if (saved) exam.answers[q._uid] = saved
    }
    exam.position = Math.min(Math.max(0, draft.position), Math.max(0, exam.questions.length - 1))
    exam.startedAt = draft.startedAt || exam.startedAt
    return true
  } catch {
    return false
  }
}

function userAnswerText(q: Question, response: ExamResponse): string {
  if (q.type === 'fill') return response.blanks.map((x) => x.trim()).join('||')
  if (q.type === 'match') return Object.entries(response.pairs).map(([l, r]) => `${l}=${r}`).join('；')
  if (q.type === 'order') return response.order.join(',')
  return response.text.trim()
}

function contentFingerprint(): string {
  if (sessionContentFingerprint) return sessionContentFingerprint
  const sheet = currentSheet() as { contentRev?: number } | null
  const gids = exam.questions.map(questionGidOf).filter(Boolean).join(',')
  return `${exam.paperGid}:rev=${sheet?.contentRev ?? 0}:${gids}`
}

/**
 * 正式交卷。重复调用共享同一个 busy 闸门；网络失败后允许用同一 recordGid 重试。
 * 成功返回 recordGid，失败返回空串并把原因放在 learningSubmit.error。
 */
export async function submitLearningExam(marked: number[] = []): Promise<string> {
  if (learningSubmit.busy) return learningSubmit.recordGid
  if (learningSubmit.saved && learningSubmit.recordGid) return learningSubmit.recordGid
  if (exam.settings.mode === 'recite') return ''

  if (!exam.submitted) {
    // 必须在置 submitted 前落盘：persistExamDraft 会拒绝已交卷会话。
    await persistExamDraft()
    const judged = judgeExam()
    exam.results = judged.results
    exam.summary = judged.summary
    exam.durationSec = Math.max(1, Math.round((Date.now() - exam.startedAt) / 1000))
    exam.submitted = true
  }

  if (!exam.paperGid) {
    learningSubmit.error = '这份卷缺少服务端试卷标识，成绩只能保留在当前页面；请从题库重新打开后再交卷。'
    exam.saveError = learningSubmit.error
    return ''
  }
  const missingGid = exam.questions.find((q) => !q.serverGid)
  if (missingGid) {
    learningSubmit.error = '有题目缺少服务端标识，本次成绩未写入记录；答案仍保留在本机草稿。'
    exam.saveError = learningSubmit.error
    return ''
  }

  const sessionId = exam.sessionId
  const recordGid = exam.recordGid || `web-${sessionId.replace(/[^A-Za-z0-9_-]/g, '-')}`
  const now = Date.now()
  const summary = exam.summary
  const pending = (summary?.pendingReview ?? 0) + (summary?.pending ?? 0)
  const selection = { questionGids: exam.questions.map((q) => String(q.serverGid)) }
  const session = {
    schemaVersion: 1,
    clientSessionId: sessionId,
    sessionMode: exam.settings.mode,
    sourceType: exam.settings.sourceType,
    preset: exam.preset,
    settings: { ...exam.settings },
    selection,
    settingsJson: JSON.stringify(exam.settings),
    selectionJson: JSON.stringify(selection),
    contentFingerprint: contentFingerprint(),
    paperKindSnapshot: String((currentSheet() as { sourceKind?: string } | null)?.sourceKind ?? ''),
    profileSnapshot: String((currentSheet() as { profile?: string } | null)?.profile ?? ''),
    lastPosition: exam.position,
    lastSavedAt: now,
  }
  const record = {
    paperGid: exam.paperGid,
    paperName: exam.paperName,
    name: exam.title,
    mode: exam.settings.mode,
    status: 'done',
    scope: exam.wrongOnly ? 'wrong' : exam.settings.sourceType,
    startedAt: exam.startedAt,
    submittedAt: now,
    durationSec: exam.durationSec,
    score: summary?.score ?? 0,
    fullScore: summary?.fullScore ?? exam.questions.reduce((n, q) => n + scoreOf(q), 0),
    correctRate: summary?.correctRate ?? 0,
    gradingStatus: pending > 0 ? 'pending_review' : 'complete',
    gradingSource: 'web_self',
    gradingVersion: 'web-local-v1',
    markedJson: JSON.stringify({
      uids: marked,
      gids: exam.questions.filter((q) => marked.includes(q._uid)).map(questionGidOf),
    }),
    session,
  }
  const answers = exam.results.map((result, index) => ({
    questionGid: String(result.question.serverGid),
    position: index,
    userAnswer: userAnswerText(result.question, result.response),
    answerStateJson: JSON.stringify(result.response),
    earned: result.earned,
    selfEarned: result.earned,
    full: result.full,
    correct: result.correct,
    partial: result.partial,
    pending: result.pending,
    pendingReview: result.pendingReview,
    reviewStatus: result.pendingReview ? 'pending_review' : result.pending ? 'pending_key' : 'auto',
    gradingSource: 'web_self',
    gradingVersion: 'web-local-v1',
  }))
  // 复习事件与成绩同事务进入 outbox：断网交卷后投影与补传都不依赖在线成功。
  const reviewSeeds: OutboxSeed[] = []
  if (exam.settings.writesReview) {
    for (const result of exam.results) {
      const questionGid = questionGidOf(result.question)
      const answered = result.response
        ? exam.answers[result.question._uid] !== undefined
          && userAnswerText(result.question, result.response).length > 0
        : false
      if (!questionGid || result.pending || result.pendingReview || !answered) continue
      const outcome = result.correct ? 'correct' : result.partial ? 'partial' : 'wrong'
      const key = reviewDedupeKey({
        eventType: 'result', recordGid, questionGid, answerRev: 1,
      })
      reviewSeeds.push({
        id: `review:${key}`,
        kind: 'review_event',
        entity: 'review_event',
        gid: key,
        op: 'upsert',
        baseRev: 0,
        clientSessionId: sessionId,
        recordGid,
        payload: {
          eventId: key,
          dedupeKey: key,
          eventType: 'result',
          outcome,
          recordGid,
          questionGid,
          recordAnswerRev: 1,
          occurredAt: now,
          payload: { action: 'result', source: exam.settings.sourceType },
        },
        idempotencyKey: `web-review:${key}`,
      })
    }
  }

  learningSubmit.busy = true
  learningSubmit.error = ''
  exam.saveError = ''
  try {
    const saved = await learningApi.submit({
      clientSessionId: sessionId,
      recordGid,
      record,
      answers,
      outbox: reviewSeeds,
    })
    exam.recordGid = saved.recordGid
    exam.recordRev = saved.rev
    exam.saved = true
    learningSubmit.saved = true
    learningSubmit.recordGid = saved.recordGid
    learningSubmit.replayed = saved.replayed
    learningSubmit.queued = !!saved.queued
    if (saved.queued) exam.remoteNote = '成绩已保存在本机，联网后会自动补传。'

    if (exam.settings.writesReview) {
      recordExamResults(
        saved.recordGid,
        exam.settings.sourceType,
        exam.results.map((r) => ({
          questionGid: questionGidOf(r.question),
          correct: r.correct,
          partial: r.partial,
          pending: r.pending,
          pendingReview: r.pendingReview,
          answered: r.response ? exam.answers[r.question._uid] !== undefined && userAnswerText(r.question, r.response).length > 0 : false,
          stem: r.question.stem,
          type: r.question.type,
          knowledge: r.question.knowledge,
        })),
        now,
        1,
        exam.paperName,
      )
      window.dispatchEvent(new CustomEvent('qbank:review-changed'))
    }
    // 只清草稿正文；extras 也一并移除。recordGid 已保存在学习状态与服务端。
    await clearDraftPointer(exam.paperGid, exam.sheetKey)
    await import('./exam-draft').then(({ deleteDraft }) => deleteDraft(sessionId))
    clearSessionExtras(sessionId)
    window.dispatchEvent(new CustomEvent('qbank:records-changed'))
    return saved.recordGid
  } catch (error) {
    const message = error instanceof Error ? error.message : '交卷失败，请重试'
    learningSubmit.error = `${message}。答案和当前题仍保留在本机，请稍后重试。`
    exam.saveError = learningSubmit.error
    return ''
  } finally {
    learningSubmit.busy = false
  }
}

/** 退出但保留草稿；返回会话 id 供界面提示。 */
export async function leaveLearningExam(): Promise<void> {
  if (!exam.submitted) await persistExamDraft()
}
