import {completedPrivateRecent} from './private-answer-recent'
import {webState} from '../../shared/api/web-state'
/**
 * 新学习壳的答题会话编排。
 *
 * 仍使用 `exam.ts` 的题型状态、判分和 IndexedDB 草稿；这里只负责旧 ExamOverlay
 * 未覆盖的标记/倒计时，以及带幂等重查的正式交卷。开考时不提前创建 ongoing 记录，
 * 因此快速交卷不会与旧的异步建会话竞争同一个 recordGid。
 */
import { reactive } from 'vue'
import {
  currentExamElapsedSec, exam, expectedBlankCount, judgeExam, isAnswered, userAnswerText, normalizedSubmissionResponse,
  persistExamDraft, draftSnapshot, scoreOf, restoreGapScratch,
} from '../exam/exam'
import type { ExamResponse } from '../exam/exam'
import { currentSheet } from '../editor/paper-store'
import { paperTextConfigFrom } from '../../shared/domain/longText'
import { paperToolsFrom } from '../../shared/domain/paperTools'
import { resolveSession, type SessionOverrides, type SessionPreset } from '../exam/session'
import type { Question } from '../../types'
import {
  clearDraftPointer, loadDraft, newSessionId, readDraftPointer, writeDraftPointer,
} from '../exam/exam-draft'
import { learningApi } from './learning-api'
import { recordExamResults } from './review'
import { questionGidOf, reviewDedupeKey } from './review'
import type { OutboxSeed } from './offline-db'
import {paceRuntime,freezePaceSubmission,paceParentConfirmed,transitionPace} from './pace-learning'
import {examPaceLease,type ExamDraft} from '../exam/exam-draft'
import {privatePageSession,privatePractice,privatePageCount,resetPrivatePageSession,refreshPrivatePageSession,freezeMixedPrivateItems} from './private-answer-session'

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
  /** 从“继续上次/继续记录”进入时显式指定会话，禁止误用同卷最近草稿。 */
  sessionId?: string
  resume?: boolean
}

export interface LastLearningSession {
  version: 1
  sessionId: string
  name: string
  paperGid: string
  paperName: string
  sheetKey: string
  preset: SessionPreset
  scope: string
  sourceKey: string
  gids: string[]
  savedAt: number
  overrides?: SessionOverrides
}

export interface LearningSessionExtras {
  marked: number[]
  materialMode: 'split' | 'stack'
  materialWidth: number
}

const EXTRA_PREFIX = 'qbank.learning.session.'
const LAST_SESSION_KEY = 'qbank-last-learning-session'
let sessionPaperGid = ''
let sessionSourceKey = ''
let sessionContentFingerprint = ''

let frozenDraft:ExamDraft|undefined
let frozenMarked:number[]=[]
export const learningSubmit = reactive({
  frozen:false,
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

export function loadSessionExtras(sessionId: string, defaultMaterialMode: 'split' | 'stack' = 'stack'): LearningSessionExtras {
  const fallback: LearningSessionExtras = { marked: [], materialMode: defaultMaterialMode, materialWidth: 42 }
  if (!sessionId) return fallback
  try {
    const raw = JSON.parse(webState.getItem(extrasKey(sessionId)) || 'null') as Partial<LearningSessionExtras> | null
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
    webState.setItem(extrasKey(exam.sessionId), JSON.stringify(extras))
  } catch {
    // 标记是辅助状态；IndexedDB 草稿失败会单独提示，这里不阻塞作答。
  }
}

export function clearSessionExtras(sessionId: string): void {
  if (!sessionId) return
  try { webState.removeItem(extrasKey(sessionId)) } catch { /* ignore */ }
}

export function saveLastLearningSession(session: Omit<LastLearningSession, 'version' | 'savedAt'>): void {
  try {
    const value: LastLearningSession = { ...session, version: 1, savedAt: Date.now() }
    webState.setItem(LAST_SESSION_KEY, JSON.stringify(value))
    // 保留旧键，供尚未迁移的 Classic 页面和测试读取。
    webState.setItem('qbank-last-exam-gids', JSON.stringify(session.gids))
    webState.setItem('qbank-last-exam-name', session.name)
  } catch { /* 隐私模式不影响开考 */ }
}

/** 旧版本只有 gid/name 时返回部分描述；调用方必须允许按当前试卷上下文重练。 */
export async function hasLearningDraft(sessionId: string): Promise<boolean> {
  if (!sessionId) return false
  try { return !!(await loadDraft(sessionId)) } catch { return false }
}

export function readLastLearningSession(): LastLearningSession | null {
  try {
    const raw = JSON.parse(webState.getItem(LAST_SESSION_KEY) || 'null') as Partial<LastLearningSession> | null
    if (raw && Array.isArray(raw.gids)) {
      return {
        version: 1,
        sessionId: String(raw.sessionId || ''),
        name: String(raw.name || ''),
        paperGid: String(raw.paperGid || ''),
        paperName: String(raw.paperName || ''),
        sheetKey: String(raw.sheetKey || ''),
        preset: (raw.preset || 'paper_practice') as SessionPreset,
        scope: String(raw.scope || ''),
        sourceKey: String(raw.sourceKey || ''),
        gids: raw.gids.filter((gid): gid is string => typeof gid === 'string' && !!gid),
        savedAt: Number(raw.savedAt || 0), overrides:raw.overrides,
      }
    }
    const gids = JSON.parse(webState.getItem('qbank-last-exam-gids') || '[]') as unknown
    if (!Array.isArray(gids)) return null
    const valid = gids.filter((gid): gid is string => typeof gid === 'string' && !!gid)
    if (!valid.length) return null
    return {
      version: 1,
      sessionId: '',
      name: webState.getItem('qbank-last-exam-name') || '',
      paperGid: '', paperName: '', sheetKey: '',
      preset: 'paper_practice', scope: '', sourceKey: '', gids: valid, savedAt: 0,
    }
  } catch {
    return null
  }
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
  exam.paperTextConfig = paperTextConfigFrom(sheet?.configJson ?? sheet?.config)
  exam.paperTools = paperToolsFrom(sheet?.configJson ?? sheet?.config)
  exam.paperProfile = String((sheet as { profile?: string } | null)?.profile ?? '')
  exam.answers = {};exam.gapDrafts={}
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
  // 普通整卷入口可恢复本卷最近草稿；专项题集/显式“继续”只使用指定会话，
  // 避免错题练习与整卷共用一个指针后串入上一场答案。
  const sourceKey = options.sourceKey ?? options.scope ?? ''
  const canUsePaperPointer = !options.sessionId && !options.resume && !sourceKey
  const previous = canUsePaperPointer ? readDraftPointer(paperGid, sheetKey) : ''
  exam.sessionId = options.sessionId || previous || newSessionId()
  resetPrivatePageSession(exam.sessionId,sourceKey==='private-paper')
  if (canUsePaperPointer) writeDraftPointer(paperGid, sheetKey, exam.sessionId)
  questions.forEach((q, index) => {
    const response = emptyResponse()
    if (q.type === 'fill') response.blanks = Array(expectedBlankCount(q)).fill('')
    exam.answers[q._uid] = response
    ;(q as Question & { _examLabel?: string })._examLabel = `第 ${index + 1} 题`
  })
  exam.startedAt = Date.now()
  exam.activeStartedAt = exam.startedAt
  exam.elapsedSec = 0
  exam.durationSec = 0
  exam.submitted = false
  exam.saved = false
  exam.saveError = ''
  exam.results = []
  exam.summary = null
  frozenDraft=undefined;frozenMarked=[];learningSubmit.frozen=false
  learningSubmit.busy = false
  learningSubmit.error = ''
  learningSubmit.saved = false
  learningSubmit.recordGid = ''
  learningSubmit.replayed = false
  learningSubmit.queued = false

  saveLastLearningSession({
    sessionId: exam.sessionId,
    name: title,
    paperGid,
    paperName: exam.paperName,
    sheetKey,
    preset,
    scope: options.scope ?? '',
    sourceKey,
    gids: questions.map(questionGidOf).filter(Boolean),overrides:options.overrides,
  })
}

function emptyResponse(): ExamResponse {
  return { text: '', blanks: [], pairs: {}, order: [] }
}

/** 校验草稿与当前题目的身份映射，防止重新加载后把答案写到另一题。 */
export function draftMatchesQuestions(
  draft: Awaited<ReturnType<typeof loadDraft>>,
  questions: Question[],
): boolean {
  if (!draft) return false
  const identities = draft.questionIdentities
  if (identities?.length) {
    if (identities.length !== questions.length) return false
    return identities.every((saved, index) => {
      const q = questions[index]
      return !!q && saved.uid === q._uid && saved.gid === questionGidOf(q)
    })
  }
  // 旧草稿没有身份表：uid 是唯一可用映射。至少要求题目数、uid 和 gid 顺序一致；
  // 无法取得 gid 的本地题不做猜测，直接交给新会话。
  const gids = draft.questionGids
  if (gids?.length) {
    if (gids.length !== questions.length) return false
    if (!gids.every((gid, index) => !!gid && gid === questionGidOf(questions[index]))) return false
  }
  const answerUids = Object.keys(draft.answers).map(Number).filter(Number.isFinite)
  const currentUids = new Set(questions.map((q) => q._uid))
  if (answerUids.some((uid) => !currentUids.has(uid))) return false
  return questions.length > 0 && questions.every((q) => !!q._uid)
}

/** 恢复答案/位置/有效用时；标记与材料偏好由组件从 extras 恢复。 */
export async function restoreLearningDraft(confirmedDraft?:ExamDraft): Promise<boolean> {
  if (!exam.sessionId) return false
  const sessionId = exam.sessionId
  try {
    const draft = confirmedDraft??await loadDraft(sessionId)
    if (!draft || draft.paperGid !== exam.paperGid || draft.sheetKey !== exam.sheetKey) return false
    if (!draftMatchesQuestions(draft, exam.questions)) return false
    for (const q of exam.questions) {
      const saved = draft.answers[q._uid]
      if (saved) exam.answers[q._uid] = saved
    }
    const localGapDraft=confirmedDraft?await loadDraft(sessionId).catch(()=>null):draft
    if(localGapDraft&&draftMatchesQuestions(localGapDraft,exam.questions))restoreGapScratch(localGapDraft);else exam.gapDrafts={}
    exam.position = Math.min(Math.max(0, draft.position), Math.max(0, exam.questions.length - 1))
    exam.startedAt = draft.startedAt || exam.startedAt
    exam.elapsedSec = Math.max(0, Number(draft.elapsedSec || 0))
    exam.activeStartedAt = Date.now()
    if(draft.submissionFrozen){frozenDraft=draft;frozenMarked=draft.frozenMarked??[];learningSubmit.frozen=true}
    exam.durationSec = exam.elapsedSec
    return true
  } catch {
    return false
  }
}


function contentFingerprint(): string {
  if(privatePractice())return exam.paperGid+':private-paper:'+exam.questions.map(questionGidOf).filter(Boolean).join(',')
  if (sessionContentFingerprint) return sessionContentFingerprint
  const sheet = currentSheet() as { contentRev?: number } | null
  const gids = exam.questions.map(questionGidOf).filter(Boolean).join(',')
  return `${exam.paperGid}:rev=${sheet?.contentRev ?? 0}:${gids}`
}

/**
 * 正式交卷。重复调用共享同一个 busy 闸门；网络失败后允许用同一 recordGid 重试。
 * 成功返回 recordGid，失败返回空串并把原因放在 learningSubmit.error。
 */
let submitTask:Promise<string>|undefined
export function submitLearningExam(marked: number[] = []): Promise<string> {
  if(submitTask)return submitTask
  const task=submitLearningExamOnce(marked)
  submitTask=task
  void task.finally(()=>{if(submitTask===task)submitTask=undefined}).catch(()=>{})
  return task
}
async function submitLearningExamOnce(marked: number[]): Promise<string> {
  if (learningSubmit.busy) return learningSubmit.recordGid
  if (learningSubmit.saved && learningSubmit.recordGid) return learningSubmit.recordGid
  if (exam.settings.mode === 'recite') return ''

  if(privatePractice()&&!exam.submitted&&!learningSubmit.frozen){
    if(privatePageSession.busy){learningSubmit.error='正在接收原稿，请等待收件确认后交卷';return ''}
    privatePageSession.busy=true;try{await refreshPrivatePageSession();if(Object.values(privatePageSession.manifests).some(m=>Array.isArray(m.missingPages)&&m.missingPages.length)){learningSubmit.error='有原稿页尚未收齐，请补齐或调整页序后交卷';return ''}await freezeMixedPrivateItems()}
    catch(e){learningSubmit.error=e instanceof Error?e.message:'原稿状态未确认，请联网后重试';return ''}finally{privatePageSession.busy=false}
  }

  if (!exam.submitted) {
    // 必须在置 submitted 前落盘：persistExamDraft 会拒绝已交卷会话。
    if(!frozenDraft){
      transitionPace(null)
      frozenDraft=draftSnapshot()
      if(exam.settings.timingEnabled&&exam.settings.durationMin>0)
        frozenDraft.elapsedSec=Math.min(frozenDraft.elapsedSec??0,exam.settings.durationMin*60)
      frozenMarked=[...marked]
      frozenDraft.submissionFrozen=true;frozenDraft.frozenMarked=frozenMarked
      learningSubmit.frozen=true
    }
    const draftSaved=await persistExamDraft(frozenDraft)
    if(paceRuntime.enabled){
      if(!draftSaved){learningSubmit.error='控时考试草稿尚未确认，请重试';return ''}
      try{await freezePaceSubmission(exam.sessionId,exam.recordGid||`web-${exam.sessionId.replace(/[^A-Za-z0-9_-]/g,'-')}`)}
      catch(error){learningSubmit.error='控时结果尚未确认：'+String(error);return ''}
    }
    if(frozenDraft){
      exam.answers=JSON.parse(JSON.stringify(frozenDraft.answers)) as Record<number,ExamResponse>
      exam.position=frozenDraft.position
    }
    const judged = judgeExam()
    if(privatePractice())for(const result of judged.results){
      if(result.question.type==='subjective'&&privatePageCount(result.question)>0&&!isAnswered(result.question,result.response)){
        result.pendingReview=true;result.earned=0;result.correct=false;result.partial=false
        judged.summary.pendingReview++;judged.summary.answered++;judged.summary.blank=Math.max(0,judged.summary.blank-1)
      }
    }
    exam.results = judged.results
    exam.summary = judged.summary
    exam.durationSec = Math.max(1,frozenDraft?.elapsedSec??currentExamElapsedSec())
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
  const now = frozenDraft?.updatedAt??Date.now()
  marked=frozenMarked
  const summary = exam.summary
  const pending = (summary?.pendingReview ?? 0) + (summary?.pending ?? 0)
  const selection = { questionGids: exam.questions.map(questionGidOf) }
  const session = {
    schemaVersion: 1,
    clientSessionId: sessionId,
    ...examPaceLease(sessionId),
    sessionMode: exam.settings.mode,
    sourceType: exam.settings.sourceType,
    ...(privatePractice()?{sourceKey:'private-paper'}:{}),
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
    questionGid: questionGidOf(result.question),
    questionSnapshot: {
      type: result.question.type, stem: result.question.stem, material: result.question.material,
      options: result.question.options, answer: result.question.answer, analysis: result.question.analysis,
      subject: result.question.subject, knowledge: result.question.knowledge, score: result.full,
      keywords: result.question.keywords, optionLayout: result.question.optionLayout,
      responseJson: result.question.responseJson ?? result.question.responseSpec,
      gradingJson: result.question.gradingJson ?? result.question.gradingSpec,
    },
    position: index,
    userAnswer: userAnswerText(result.question, result.response),
    answerStateJson: JSON.stringify(normalizedSubmissionResponse(result.question,result.response)),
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
          && isAnswered(result.question, result.response)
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
    },privatePractice()?{persistLocal:false,privateExpectedPages:Object.fromEntries(Object.entries(privatePageSession.manifests).map(([q,m])=>[q,m.pages.length]))}:{})
    exam.recordGid = saved.recordGid
    exam.recordRev = saved.rev
    exam.saved = true
    learningSubmit.saved = true
    learningSubmit.recordGid = saved.recordGid
    learningSubmit.replayed = saved.replayed
    learningSubmit.queued = !!saved.queued
    if (saved.queued) exam.remoteNote = '成绩已保存在本机，联网后会自动补传。'
    if(paceRuntime.enabled&&!saved.queued){
      const paceConfirmed=await paceParentConfirmed(sessionId,saved.recordGid)
      if(!paceConfirmed)exam.remoteNote='成绩已交，控时待同步'
    }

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
          answered: r.response ? exam.answers[r.question._uid] !== undefined && isAnswered(r.question, r.response) : false,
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
    try{
      if(privatePractice()&&!saved.queued)completedPrivateRecent([{gid:saved.recordGid,status:'done',rev:saved.rev,paperGid:exam.paperGid,clientSessionId:sessionId}])
      if(readDraftPointer(exam.paperGid,exam.sheetKey)===sessionId)await clearDraftPointer(exam.paperGid, exam.sheetKey)
      await import('../exam/exam-draft').then(({ deleteDraft }) => deleteDraft(sessionId))
      clearSessionExtras(sessionId)
    }catch{
      exam.remoteNote='成绩已确认，旧草稿清理待重试；无需重新交卷。'
    }
    window.dispatchEvent(new CustomEvent('qbank:records-changed'))
    return saved.recordGid
  } catch (error) {
    if(learningSubmit.saved&&learningSubmit.recordGid){exam.remoteNote='成绩已确认，后续清理待重试；无需重新交卷。';return learningSubmit.recordGid}
    const message = error instanceof Error ? error.message : '交卷失败，请重试'
    learningSubmit.error = `${message}。答案和当前题仍保留在本机，请稍后重试。`
    exam.saveError = learningSubmit.error
    return ''
  } finally {
    learningSubmit.busy = false
  }
}

/** 退出但保留草稿；返回会话 id 供界面提示。 */
export async function leaveLearningExam(): Promise<boolean> {
  return exam.submitted || await persistExamDraft()
}
