import {webState} from '../../shared/api/web-state'
import {authoredMatch,sevenGapProjection,validGapScratch,type GapScratch} from './seven-gaps'
/**
 * Web 端在线练习：作答状态、判分与记录生成。
 *
 * 判分口径对齐 Android `engine/Judge.kt`：选择按集合比对、判断做宽松归一、
 * 多空按空给分（支持数值容差）、配对 / 排序按命中比例、主观题默认转人工。
 * 这里只负责纯逻辑与一份内存状态，界面在 `components/ExamOverlay.tsx`。
 */
import { reactive, ref } from 'vue'
import type { Question } from '../../types'
import { currentQuestions, currentSheet, openClientSet, state, toast } from '../editor/paper-store'
import { clientApi as api, serverMode } from '../../shared/api/client-api'
import { responseSpecOf, specItems, specObject, splitAnswerBlanks, hasScoringBasis, isLongTextKind } from '../../shared/domain/spec'
import { DEFAULT_PAPER_TEXT_CONFIG, paperTextConfigFrom, type PaperTextConfig } from '../../shared/domain/longText'
import { DEFAULT_PAPER_TOOLS, paperToolsFrom, type PaperToolsConfig } from '../../shared/domain/paperTools'
import { isJudgeQuestionType, normKeys } from '../../shared/render/qview'
import {
  canReveal, resolveSession, type SessionOverrides, type SessionPreset, type SessionSettings,
} from './session'
import {
  clearDraftPointer, deleteDraft, loadDraft, newSessionId, readDraftPointer, saveDraft,
  writeDraftPointer, type ExamDraft,
} from './exam-draft'
import { questionGidOf, recordExamResults } from '../learning/review'
import type { ServerRecordInput } from '../editor/server-edit'

export interface ExamResponse {
  /** 选择题 / 判断题：`A,C` 形式；填空 / 主观题：用户原文 */
  text: string
  /** 多空填空：每空一段 */
  blanks: string[]
  /** 配对：leftId -> rightId */
  pairs: Record<string, string>
  /** 排序：片段 id 序列 */
  order: string[]
  /** 卷配置允许草稿纸时按题保存的演算草稿；不计分、不进入答案 */
  scratch?: string
}

export interface ExamResult {
  question: Question
  response: ExamResponse
  correct: boolean
  partial: boolean
  /** 缺标准答案，未参与判分 */
  pending: boolean
  pendingReview: boolean
  earned: number
  full: number
}

export interface ExamSummary {
  total: number
  answered: number
  correct: number
  partial: number
  wrong: number
  blank: number
  pending: number
  pendingReview: number
  score: number
  fullScore: number
  correctRate: number
}

const emptyResponse = (): ExamResponse => ({ text: '', blanks: [], pairs: {}, order: [] })

const AUTO_NEXT_KEY = 'qbank.exam.auto-next'

function readAutoNextPreference(): boolean {
  try {
    return webState.getItem(AUTO_NEXT_KEY) !== '0'
  } catch {
    return true
  }
}

/** 「答对自动下一题」是本机偏好；默认开，隐私模式读不到时仍按开处理。 */
export const autoNext = ref(readAutoNextPreference())

export function setAutoNext(value: boolean): void {
  autoNext.value = value
  try {
    webState.setItem(AUTO_NEXT_KEY, value ? '1' : '0')
  } catch {
    // 存储不可用只影响下次打开，本次会话仍按用户选择执行。
  }
}

export const examSetup = reactive({
  open: false,
})

export function openExamSetup(): void {
  examSetup.open = true
}

export function closeExamSetup(): void {
  examSetup.open = false
}

export const exam = reactive({
  open: false,
  /** 练习名（默认「卷名 · 在线练习」） */
  title: '',
  paperName: '',
  /** 服务端卷 gid：写记录时要用 */
  paperGid: '',
  /** 这份练习来自哪条记录（0 = 不是错题重练） */
  recordSource: 0,
  wrongOnly: false,
  /** 开考模板与解析后的设置；所有答案可见性/计时/记录行为都从它派生。 */
  preset: 'paper_practice' as SessionPreset,
  settings: resolveSession('paper_practice'),
  /** 浏览器草稿键；刷新/意外关闭后按它恢复答案与位置。 */
  sessionId: '',
  /** 每题是否已点「确认本题」；只有练习/复习会用到。 */
  confirmed: {} as Record<number, boolean>,
  /** 批量模式：每 5 题为一组，组内确认后统一判分。 */
  batchMode: false,
  batchSize: 5,
  /** 斩题只移出本次练习；复习事件与收藏仍保留，可在错题本恢复。 */
  excludedUids: [] as number[],
  confirmedResults: {} as Record<number, ExamResult>,
  /** 这份卷在组内的稳定 key，草稿指针按它找。 */
  sheetKey: '',
  /** 最后停在第几题（0 起算）。 */
  position: 0,
  draftError: '',
  /** 服务端 ongoing 记录 gid / rev；开考时建立，交卷复用同一条 */
  recordGid: '',
  recordRev: 0,
  /** 云端会话建立失败时的非阻塞提示（本地草稿与交卷兜底仍可用） */
  remoteNote: '',
  /** 每道题云端草稿的 rev，用于分题乐观锁 */
  draftRevs: {} as Record<string, number>,
  /** 同一道题云端与本机都改过：等用户选保留哪边 */
  draftConflicts: {} as Record<number, { serverAnswer: ExamResponse; serverRev: number }>,
  draftSyncing: false,
  lastDraftPush: 0,
  questions: [] as Question[],
  answers: {} as Record<number, ExamResponse>,
  gapDrafts: {} as Record<string,GapScratch>,
  /** 卷级字数口径与硬上限；题目显式声明优先，缺省含标点、不硬截断。 */
  paperTextConfig: { ...DEFAULT_PAPER_TEXT_CONFIG } as PaperTextConfig,
  /** 当前卷型（GENERAL/ENGLISH/...），用于英语专门输入等卷型默认体验。 */
  paperProfile: '',
  /** 卷级学习工具（草稿纸 / 计算器 / 材料布局）；未开启时不给入口。 */
  paperTools: { ...DEFAULT_PAPER_TOOLS } as PaperToolsConfig,
  startedAt: 0,
  /** 恢复草稿后的活跃计时起点；离开页面的时间不计入用时/倒计时。 */
  activeStartedAt: 0,
  /** 恢复前累计的有效用时（秒）。 */
  elapsedSec: 0,
  /** 交卷时的用时（秒），报告页显示 */
  durationSec: 0,
  submitted: false,
  saved: false,
  saveError: '',
  results: [] as ExamResult[],
  summary: null as ExamSummary | null,
})

/* ------------------------------------------------------------------ 规格读取 */

/** 答案规格对象；旧题没有规格时返回空对象。 */
export function responseSpec(q: Question): Record<string, unknown> {
  return specObject(responseSpecOf(q)) ?? {}
}

export function scoreOf(q: Question): number {
  const n = Number(q.score)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** 多空标答：`||` 分空，同一空里 `|` 分可接受答案；旧格式按行 / 分号分空。 */
export function standardBlanks(answer: string): string[][] {
  return splitAnswerBlanks((answer ?? '').trim()).map(part => part.split('|').map(x => x.trim()).filter(Boolean))
}

export function expectedBlankCount(q: Question): number {
  const spec = responseSpec(q)
  if (isLongTextKind(spec.kind)) return 1
  const declared = Number(spec.expectedCount)
  if (Number.isInteger(declared) && declared > 0) return declared
  const blanks = standardBlanks(q.answer).length
  return blanks > 0 ? blanks : 1
}

/** Only explicit authored pairs; do not infer candidates from standard answers. */
export function matchItems(q:Question){return authoredMatch(q)}

/** Only explicit stable authored candidates, never infer options/order from the reference answer. */
export function orderItems(q: Question): { id: string; text: string }[] {
  const spec=responseSpec(q),raw=spec.fragments
  if(!Array.isArray(raw)||raw.length<2||raw.length>100||(spec.version!==undefined&&spec.version!==1)||(spec.kind!==undefined&&spec.kind!=='order')||(spec.expectedCount!==undefined&&spec.expectedCount!==0&&spec.expectedCount!==raw.length))return []
  const items:{id:string;text:string}[]=[];const seen=new Set<string>()
  for(const entry of raw){const v=specObject(entry);if(!v||typeof v.id!=='string'||!v.id.trim()||v.id!==v.id.trim()||seen.has(v.id))return [];const text=v.text??v.content;if(typeof text!=='string'||!text.trim())return [];seen.add(v.id);items.push({id:v.id,text})}
  return items
}

/* ------------------------------------------------------------------ 作答状态 */

export function newResponse(q: Question, initialBlanks = Infinity): ExamResponse {
  const fresh = emptyResponse()
  if (q.type === 'fill') fresh.blanks = Array(Math.min(expectedBlankCount(q), initialBlanks)).fill('')
  return fresh
}

export function responseOf(q: Question): ExamResponse {
  const uid = q._uid
  const hit = exam.answers[uid]
  if (hit) {
    if (q.type === 'fill') {
      // 旧草稿只有 text 时还原分空；纯分隔符不算答案。
      if (!hit.blanks.some(x=>x.trim()) && hit.text.trim()) {
        const fallback=fillResponseBlanks(hit)
        if (fallback.some(x=>x.trim())) hit.blanks=fallback
        else hit.text=''
      }
      const missing = expectedBlankCount(q) - hit.blanks.length
      if (missing > 0) hit.blanks = hit.blanks.concat(Array(missing).fill(''))
    }
    return hit
  }
  const fresh = newResponse(q)
  exam.answers[uid] = fresh
  return fresh
}

/** Only the actual selected order. The available bank is separate and never prefilled. */
export function displayOrder(q:Question, resp:ExamResponse):string[] {
  const actual=resp.order.length ? resp.order : parseOrderIds(resp.text)
  return actual.slice()
}

/** 文本兼容旧记录，但空格分隔符本身不是作答。 */
export function fillResponseBlanks(resp:ExamResponse):string[] {
  if(resp.blanks.some(x=>x.trim()) || !resp.text.trim()) return resp.blanks.slice()
  return resp.text.includes('||') ? resp.text.split('||').map(x=>x.trim()) : [resp.text.trim()]
}
export function fillAnswerText(blanks:string[]):string {
  return blanks.some(x=>x.trim()) ? blanks.map(x=>x.trim()).join('||') : ''
}
export function isAnswered(q: Question, resp: ExamResponse): boolean {
  if (q.type === 'fill') return fillResponseBlanks(resp).some(x=>x.trim())
  if (q.type === 'match') return userAnswerText(q,resp).length>0
  if (q.type === 'order') return (resp.order.length ? resp.order : parseOrderIds(resp.text)).some(x=>x.trim())
  return resp.text.trim().length > 0
}

/* ------------------------------------------------------------------ 完形填空 */

/** 显式完形可采用逐空填答或选择题，统一依赖 responseSpec.cloze 标识。 */
export function isClozeQuestion(q: Question): boolean {
  return responseSpec(q).cloze === true
}

export type ClozeProgress = 'unanswered' | 'partial' | 'complete'

/** 完形进度：未答 / 部分完成 / 全部完成（按标准空数判定）。 */
function clozeCounts(q: Question, resp: ExamResponse) {
  const blanks = q.type === 'fill' ? fillResponseBlanks(resp) : [resp.text]
  const total = q.type === 'fill' ? Math.max(1, expectedBlankCount(q)) : 1
  const filled = blanks.slice(0, total).filter(x => x.trim()).length
  return { total, filled }
}

export function clozeProgress(q: Question, resp: ExamResponse): ClozeProgress {
  const { total, filled } = clozeCounts(q, resp)
  if (filled <= 0) return 'unanswered'
  return filled >= total ? 'complete' : 'partial'
}

/** 完形状态文案；所有空格填完也只在整卷交卷后判分与展示答案。 */
export function clozeStatusText(q: Question, resp: ExamResponse): string {
  const { total, filled } = clozeCounts(q, resp)
  const label = filled <= 0 ? '未答' : filled >= total ? '全部完成' : '部分完成'
  return `完形填空：${label}（${filled}/${total} 空）· 整卷交卷后统一判分`
}

// 答题卡按完成度计数。草稿保存及部分得分仍按是否有作答判断。
export function isComplete(q: Question, resp: ExamResponse): boolean {
  return isClozeQuestion(q) ? clozeProgress(q, resp) === 'complete' : isAnswered(q, resp)
}

export function incompleteMessage(items: Question[]): string {
  let missing = 0
  for (const q of items) {
    if (!isClozeQuestion(q)) continue
    const { total, filled } = clozeCounts(q, responseOf(q))
    missing += total - filled
  }
  return missing ? `还有 ${items.length} 题未完成，完形填空还差 ${missing} 空` : `还有 ${items.length} 题未作答`
}

/* ------------------------------------------------------------------ 启动 / 结束 */

function labelOf(q: Question, index: number): string {
  return `第 ${index + 1} 题`
}

export function startExam(
  questions: Question[],
  title: string,
  opts: {
    recordSource?: number
    wrongOnly?: boolean
    preset?: SessionPreset
    overrides?: SessionOverrides
  } = {},
) {
  try {
    webState.setItem('qbank-last-exam-gids', JSON.stringify(questions.map(questionGidOf).filter(Boolean)))
    webState.setItem('qbank-last-exam-name', title)
  } catch {
    // 隐私模式下仅不保留「当前试卷」筛选，不影响开考。
  }
  const sheet = currentSheet()
  const preset = opts.preset ?? 'paper_practice'
  exam.open = true
  exam.preset = preset
  exam.settings = resolveSession(preset, opts.overrides)
  exam.title = title
  exam.paperName = sheet?.name ?? state.paper?.name ?? ''
  exam.paperGid = String((sheet as { serverGid?: string } | null)?.serverGid ?? '')
  exam.recordSource = opts.recordSource ?? 0
  exam.wrongOnly = opts.wrongOnly ?? false
  exam.questions = questions
  exam.paperTextConfig = paperTextConfigFrom(sheet?.configJson ?? sheet?.config)
  exam.paperTools = paperToolsFrom(sheet?.configJson ?? sheet?.config)
  exam.paperProfile = String((sheet as { profile?: string } | null)?.profile ?? '')
  exam.answers = {}; exam.gapDrafts = {}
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
  const sheetKey = String(sheet?.id ?? sheet?.name ?? 'sheet')
  exam.sheetKey = sheetKey
  const lastSession = readDraftPointer(exam.paperGid, sheetKey)
  exam.sessionId = lastSession || newSessionId()
  writeDraftPointer(exam.paperGid, sheetKey, exam.sessionId)
  questions.forEach((q, i) => {
    exam.answers[q._uid] = newResponse(q)
    // 顺手把题号缓存到对象上，报告里不用再按下标找
    ;(q as Question & { _examLabel?: string })._examLabel = labelOf(q, i)
  })
  exam.startedAt = Date.now()
  exam.durationSec = 0
  exam.submitted = false
  exam.saved = false
  exam.saveError = ''
  exam.results = []
  exam.summary = null
  void beginRemoteSession()
}

/** 开考即建服务端 ongoing 会话：Android/其他 Web 能把它当作进行中的记录。 */
async function beginRemoteSession(): Promise<void> {
  if (!serverMode() || !exam.open || !exam.paperGid || !exam.settings.createsRecord) return
  if (!exam.sessionId || exam.recordGid) return
  if (exam.questions.some((q) => !q.serverGid)) return
  const sid = exam.sessionId
  try {
    const input: ServerRecordInput = {
      paperGid: exam.paperGid,
      paperName: exam.paperName,
      name: exam.title,
      mode: exam.settings.mode,
      status: 'ongoing',
      scope: exam.wrongOnly ? 'wrong' : 'sheet',
      startedAt: exam.startedAt,
      submittedAt: 0,
      durationSec: 0,
      score: 0,
      fullScore: exam.questions.reduce((n, q) => n + scoreOf(q), 0),
      correctRate: 0,
      markedJson: '',
      session: sessionHeader(),
    }
    const recordGid = `web-${sid.replace(/[^A-Za-z0-9_-]/g, '-')}`
    let saved = await api.recordSave(input, [], { recordGid, baseRev: 0 })
    if (saved.conflictRev !== undefined) {
      // 同一草稿刷新/重开后，固定 recordGid 已存在；核对客户端会话后以当前 rev 接管。
      const existing = await api.recordByGid(recordGid)
      if (existing.clientSessionId && existing.clientSessionId !== sid) {
        throw new Error('该成绩记录属于另一个练习会话')
      }
      saved = await api.recordSave(input, [], { recordGid, baseRev: saved.conflictRev })
    }
    if (exam.open && exam.sessionId === sid && !exam.submitted) {
      exam.recordGid = saved.recordGid
      exam.recordRev = saved.rev
    }
  } catch (e) {
    if (exam.open && exam.sessionId === sid) {
      const reason = e instanceof Error ? `（${e.message}）` : ''
      exam.remoteNote = `本次云端进行中会话没建起来${reason}；作答仍保存在本机，交卷时会重新写入记录。`
    }
  }
}

function sessionHeader(): NonNullable<ServerRecordInput['session']> {
  const selection = { questionGids: exam.questions.map((q) => questionGidOf(q)) }
  return {
    schemaVersion: 1,
    clientSessionId: exam.sessionId,
    sessionMode: exam.settings.mode,
    sourceType: exam.settings.sourceType,
    preset: exam.preset,
    settings: { ...exam.settings },
    selection,
    settingsJson: JSON.stringify(exam.settings),
    selectionJson: JSON.stringify(selection),
    contentFingerprint: `${exam.paperGid}:${exam.sessionId}:${exam.questions.map((q) => questionGidOf(q)).join(',')}`,
    paperKindSnapshot: String((currentSheet() as { sourceKind?: string } | null)?.sourceKind ?? ''),
    profileSnapshot: String((currentSheet() as { profile?: string } | null)?.profile ?? ''),
    lastPosition: exam.position,
    lastSavedAt: Date.now(),
  }
}

/** 用当前打开的那份卷开始练习。 */
export interface CurrentSheetExamOptions {
  preset?: Extract<SessionPreset, 'paper_practice' | 'paper_exam' | 'recite'>
  order?: 'paper' | 'random'
  /** 0 / 不传 = 全部；否则在排序、洗牌之后截取前 N 题。 */
  count?: number
  feedback?: 'immediate' | 'after_confirm'
}

/** 开考配置只开放整卷来源；错题、收藏、复习仍由各自入口直接 startExam。 */
export function selectSheetQuestions(
  source: Question[],
  order: 'paper' | 'random' = 'paper',
  count = 0,
  random: () => number = Math.random,
): Question[] {
  const limit = Number.isFinite(count) ? Math.floor(count) : 0
  if (order === 'random') {
    // 以连续材料为最小随机单位；材料内部题序不变，避免同一篇资料的小题被拆散。
    const groups: Question[][] = []
    for (const question of source) {
      const previous = groups[groups.length - 1]
      if (question.material.trim() && previous?.[0]?.material === question.material) {
        previous.push(question)
      } else {
        groups.push([question])
      }
    }
    for (let i = groups.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1))
      ;[groups[i], groups[j]] = [groups[j], groups[i]]
    }
    const shuffled = groups.flat()
    return limit > 0 ? shuffled.slice(0, Math.min(limit, shuffled.length)) : shuffled
  }
  return limit > 0 ? source.slice(0, Math.min(limit, source.length)) : source.slice()
}

export function startConfiguredExam(options: CurrentSheetExamOptions = {}): boolean {
  const sheet = currentSheet()
  const available = currentQuestions().filter((q) => !q.disabled)
  if (!sheet || !available.length) {
    toast('这份卷还没有可练习的题目', 'err')
    return false
  }
  const preset = options.preset ?? 'paper_practice'
  const order = options.order ?? 'paper'
  const qs = selectSheetQuestions(available, order, options.count ?? 0)
  if (!qs.length) {
    toast('题量设置无效，请至少选择 1 题', 'err')
    return false
  }
  const feedback = preset === 'paper_practice' ? options.feedback ?? 'immediate' : undefined
  const modeLabel = preset === 'paper_exam' ? '在线考试' : preset === 'recite' ? '背题' : '在线练习'
  startExam(qs, `${sheet.name} · ${modeLabel}`, {
    preset,
    overrides: {
      order,
      ...(feedback === 'immediate'
        ? { feedback: 'immediate' as const, showAnalysis: 'immediate' as const }
        : feedback === 'after_confirm'
          ? { feedback: 'after_confirm' as const, showAnalysis: 'after_confirm' as const }
          : {}),
    },
  })
  return true
}

/** 旧的直接开考入口：保持原有参数与“不传 overrides 就确认后揭示”的行为。 */
export function startExamForCurrentSheet(
  preset: SessionPreset = 'paper_practice',
  overrides: SessionOverrides = {},
): void {
  const sheet = currentSheet()
  const qs = currentQuestions().filter((q) => !q.disabled)
  if (!sheet || !qs.length) {
    toast('这份卷还没有可练习的题目', 'err')
    return
  }
  startExam(qs, `${sheet.name} · 在线练习`, { preset, overrides })
}

/**
 * 关闭答题页。[discardDraft] 默认 true：用户主动退出时丢掉本会话草稿；
 * 交卷后关闭可传 false（草稿已在交卷成功时清理）。
 */
export function closeExam(discardDraft = true): void {
  if (discardDraft && !exam.submitted) forgetAnsweredForToday()
  if (discardDraft) void clearExamDraft()
  exam.open = false
  exam.submitted = false
  exam.questions = []
  exam.answers = {}; exam.gapDrafts = {}
  exam.paperTextConfig = { ...DEFAULT_PAPER_TEXT_CONFIG }
  exam.paperTools = { ...DEFAULT_PAPER_TOOLS }
  exam.paperProfile = ''
  exam.confirmed = {}
  exam.confirmedResults = {}
  exam.excludedUids = []
  exam.results = []
  exam.summary = null
}

function isImmediateReveal(): boolean {
  return !exam.batchMode && exam.settings.mode !== 'exam' && exam.settings.mode !== 'recite'
    && exam.settings.feedback === 'immediate' && exam.settings.showAnalysis === 'immediate'
}

/** 即时模式里只有单选 / 判断在点选项后自动判；批量模式整组统一确认。 */
export function isAutoJudgedChoice(q: Question): boolean {
  return !isClozeQuestion(q) && isImmediateReveal() && (q.type === 'single' || isJudgeQuestionType(q.type))
}

/** 本次练习仍可见的题；斩题只从这里移除，原始题目与历史记录保持不变。 */
export function activeExamQuestions(): Question[] {
  return exam.questions.filter((item) => !exam.excludedUids.includes(item._uid))
}

export function batchStartIndex(q: Question): number {
  const index = activeExamQuestions().findIndex((item) => item._uid === q._uid)
  return Math.max(0, Math.floor(index / exam.batchSize) * exam.batchSize)
}

export function batchQuestions(q: Question): Question[] {
  const start = batchStartIndex(q)
  // 完形填空只能整卷交卷后判分，不参与分组确认/锁定。
  return activeExamQuestions().slice(start, start + exam.batchSize)
    .filter((item) => !isClozeQuestion(item))
}

export function isBatchLast(q: Question): boolean {
  const group = batchQuestions(q)
  return group.length > 0 && group[group.length - 1]?._uid === q._uid
}

export function isBatchConfirmed(q: Question): boolean {
  if (isClozeQuestion(q)) return false
  const group = batchQuestions(q)
  return group.length > 0 && group.every((item) => !!exam.confirmed[item._uid])
}

/** 整组确认：未作答也允许，与交卷前确认空题一致；结果只作为练习反馈。 */
export function confirmBatch(q: Question): ExamResult[] {
  const affected = batchQuestions(q)
  return affected.map((item) => {
    exam.confirmed[item._uid] = true
    return judgeCurrentQuestion(item)
  }).filter((result): result is ExamResult => !!result)
}

export function toggleBatchMode(on: boolean): void {
  exam.batchMode = on
  // 切换判分方式时清掉本轮已揭晓结果，避免旧模式的答案状态泄漏到新模式。
  exam.confirmed = {}
  exam.confirmedResults = {}
}

export function slashQuestion(q: Question): void {
  if (!exam.excludedUids.includes(q._uid)) exam.excludedUids.push(q._uid)
}

/** 是否还要显示「确认本题」；考试、背题与完形填空都没有这个动作。 */
export function needsQuestionConfirmation(q: Question): boolean {
  if (exam.settings.mode === 'exam' || exam.settings.mode === 'recite') return false
  if (isClozeQuestion(q)) return false
  if (exam.confirmed[q._uid]) return false
  if (exam.batchMode) return false
  return exam.settings.confirmEachQuestion || (isImmediateReveal() && !isAutoJudgedChoice(q))
}

/** 批量模式只在每组最后一题显示一次整组确认。 */
export function needsBatchConfirmation(q: Question): boolean {
  if (!exam.batchMode || exam.submitted || exam.settings.mode === 'exam' ||
      exam.settings.mode === 'recite' || isBatchConfirmed(q)) return false
  return isBatchLast(q)
}

/** 当前题是否可显示答案/解析。即时模式也必须先作答或确认，不能直接泄题；完形填空交卷前不揭示。 */
export function canShowAnswer(q: Question): boolean {
  if (exam.settings.mode === 'exam') return false
  if (exam.settings.mode === 'recite') return true
  if (isClozeQuestion(q)) return exam.submitted
  if (isImmediateReveal()) return !!exam.confirmed[q._uid]
  return canReveal(exam.settings, !!exam.confirmed[q._uid])
}

function judgeCurrentQuestion(q: Question): ExamResult | null {
  const existing = exam.confirmedResults[q._uid]
  if (existing) return existing
  try {
    const result = judgeOne(q, responseOf(q))
    exam.confirmedResults[q._uid] = result
    // reactive 会把对象包成代理；统一从状态里取，重复调用返回同一份结果。
    return exam.confirmedResults[q._uid]
  } catch {
    // 单题判分失败不让整页崩；仍允许看答案。
    return null
  }
}

/** 练习/复习的「确认本题」：确认后才揭示答案，并单独判这一题。 */
export function confirmQuestion(q: Question): ExamResult | null {
  if(isClozeQuestion(q)&&!exam.submitted)return null
  if (!needsQuestionConfirmation(q)) return exam.confirmedResults[q._uid] ?? null
  exam.confirmed[q._uid] = true
  return judgeCurrentQuestion(q)
}

/** 单选 / 判断点选项后的即时判题；同一题只判一次，也不允许判后改选。 */
export function judgeChoiceImmediately(q: Question): ExamResult | null {
  if(isClozeQuestion(q)&&!exam.submitted)return null
  if (!isAutoJudgedChoice(q) || exam.confirmed[q._uid]) {
    return exam.confirmedResults[q._uid] ?? null
  }
  exam.confirmed[q._uid] = true
  return judgeCurrentQuestion(q)
}

function todayAnswerKey(): string {
  const day = new Date()
  return `qbank-today-answers:${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`
}

/** 按会话保存今日已作答数；更新同一会话而不是每次输入重复累加。 */
function countAnsweredForToday(): void {
  try {
    const key = todayAnswerKey()
    const raw = JSON.parse(webState.getItem(key) || '{}') as Record<string, number>
    // 草稿按会话保存「已作答题数」；更新而不是累加，避免每次输入都重复计数。
    raw[exam.sessionId] = activeExamQuestions().filter((q) => isAnswered(q, responseOf(q))).length
    webState.setItem(key, JSON.stringify(raw))
    window.dispatchEvent(new CustomEvent('qbank:today-answers-changed'))
  } catch {
    // 统计失败不影响答题与草稿。
  }
}

/** 草稿被丢弃或成绩已改由记录汇总时，移除今天该会话的本机计数，避免重复统计。 */
function forgetAnsweredForToday(): void {
  if (!exam.sessionId) return
  try {
    const key = todayAnswerKey()
    const raw = JSON.parse(webState.getItem(key) || '{}') as Record<string, number>
    if (exam.sessionId in raw) {
      delete raw[exam.sessionId]
      webState.setItem(key, JSON.stringify(raw))
    }
    window.dispatchEvent(new CustomEvent('qbank:today-answers-changed'))
  } catch {
    // 忽略损坏或不可用的本地统计。
  }
}

export function markExamPosition(index: number): void {
  exam.position = Math.max(0, index)
}

/** 当前连续活跃段的有效用时；恢复后的离线间隔不计入。 */
export function currentExamElapsedSec(now = Date.now()): number {
  if (!exam.startedAt) return 0
  const activeStart = exam.activeStartedAt || exam.startedAt
  return Math.max(0, exam.elapsedSec + Math.round((now - activeStart) / 1000))
}

export function gapScratchFor(q:Question):GapScratch|undefined{const proj=sevenGapProjection(q);const gid=questionGidOf(q);if(!proj||!gid)return undefined;return validGapScratch(proj,exam.gapDrafts[gid])}
export function updateGapScratch(q:Question,value:GapScratch){const proj=sevenGapProjection(q);const gid=questionGidOf(q);if(proj&&gid&&!exam.submitted)exam.gapDrafts={...exam.gapDrafts,[gid]:validGapScratch(proj,value)}}
export function restoreGapScratch(draft:ExamDraft){exam.gapDrafts={};if(draft.sessionId!==exam.sessionId||draft.paperGid!==exam.paperGid||draft.sheetKey!==exam.sheetKey||!draft.questionIdentities?.length)return;for(const q of exam.questions){const gid=questionGidOf(q),proj=sevenGapProjection(q);if(gid&&proj&&draft.questionIdentities.some(x=>x.uid===q._uid&&x.gid===gid)&&draft.gapDrafts?.[gid]?.fingerprint===proj.fingerprint)exam.gapDrafts[gid]=validGapScratch(proj,draft.gapDrafts[gid])}}
export function draftSnapshot(): ExamDraft {
  return {
    sessionId: exam.sessionId,
    paperGid: exam.paperGid,
    sheetKey: exam.sheetKey,
    title: exam.title,
    startedAt: exam.startedAt,
    answers: JSON.parse(JSON.stringify(exam.answers)) as Record<number, ExamResponse>,
    gapDrafts: JSON.parse(JSON.stringify(exam.gapDrafts)),
    position: exam.position,
    updatedAt: Date.now(),
    questions: JSON.parse(JSON.stringify(exam.questions)),
    questionIdentities: exam.questions.map((q) => ({ uid: q._uid, gid: questionGidOf(q) })),
    questionGids: exam.questions.map((q) => questionGidOf(q)),
    activeAt: Date.now(),
    elapsedSec: currentExamElapsedSec(),
  }
}

// FIFO writes prevent an older async snapshot from replacing a newer answer.
let draftWriteTail: Promise<unknown> = Promise.resolve()
/** 保存浏览器草稿；失败时不静默丢失，把原因放到 exam.draftError。 */
export async function persistExamDraft(fixed?:ExamDraft): Promise<boolean> {
  if (!exam.open || exam.submitted || !exam.sessionId) return true
  if (!exam.settings.createsRecord) return true
  try {
    countAnsweredForToday()
    const snapshot = fixed??draftSnapshot()
    const write = draftWriteTail.catch(() => undefined).then(() => saveDraft(snapshot))
    draftWriteTail = write
    await write
    if (exam.sessionId === snapshot.sessionId) {
      exam.draftError = ''
      void pushDrafts()
    }
    return true
  } catch (e) {
    exam.draftError = e instanceof Error
      ? `${e.message}。请先用「导出」保存当前作答，避免刷新丢失。`
      : '浏览器草稿保存失败，请先导出当前作答。'
    return false
  }
}

const draftGid = (questionGid: string): string =>
  `${exam.recordGid}:${questionGid}`

function normalizeDraftAnswer(raw: unknown): ExamResponse {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<ExamResponse>
  return {
    text: typeof src.text === 'string' ? src.text : '',
    blanks: Array.isArray(src.blanks) ? src.blanks.map((x) => String(x ?? '')) : [],
    pairs: src.pairs && typeof src.pairs === 'object'
      ? Object.fromEntries(Object.entries(src.pairs).map(([k, v]) => [k, String(v ?? '')]))
      : {},
    order: Array.isArray(src.order) ? src.order.map((x) => String(x ?? '')) : [],
    ...(typeof src.scratch === 'string' ? { scratch: src.scratch } : {}),
  }
}

/**
 * 把本机已作答的草稿分题上行到 ongoing 记录。
 * 冲突不自动覆盖：留到 `resolveDraftConflict`，由用户选云端或本机。
 */
async function pushDrafts(force = false): Promise<void> {
  if (!serverMode() || !exam.open || exam.submitted || !exam.recordGid || exam.draftSyncing) return
  const now = Date.now()
  if (!force && now - exam.lastDraftPush < 2500) return
  exam.lastDraftPush = now
  const targets = exam.questions.filter((q) => q.serverGid && isAnswered(q, responseOf(q)))
  if (!targets.length) return
  exam.draftSyncing = true
  try {
    const res = await api.syncPush(targets.map((q) => {
      const qg = String(q.serverGid)
      return {
        entity: 'draft_answer',
        gid: draftGid(qg),
        op: 'upsert',
        baseRev: exam.draftRevs[qg] ?? 0,
        payload: {
          recordGid: exam.recordGid,
          questionGid: qg,
          answerJson: JSON.stringify(responseOf(q)),
          localUpdatedAt: now,
          dirty: true,
        },
      }
    }))
    res.results.forEach((row) => {
      const q = targets[row.index]
      if (!q?.serverGid) return
      const qg = String(q.serverGid)
      if (row.status === 'applied' || row.status === 'merged') {
        exam.draftRevs[qg] = row.rev
        delete exam.draftConflicts[q._uid]
        return
      }
      if (row.status !== 'conflict') return
      const payload = row.serverPayload as { answerJson?: string } | undefined
      let serverAnswer: ExamResponse
      try {
        serverAnswer = normalizeDraftAnswer(JSON.parse(payload?.answerJson || '{}'))
      } catch {
        serverAnswer = emptyResponse()
      }
      exam.draftConflicts[q._uid] = { serverAnswer, serverRev: row.serverRev ?? row.rev ?? 0 }
    })
  } catch {
    // 离线：本机 IndexedDB 已保存，下次输入或刷新会再试。
  } finally {
    exam.draftSyncing = false
  }
}

/** 草稿冲突：使用云端覆盖本机，或保留本机并显式覆盖云端。 */
export async function resolveDraftConflict(uid: number, useCloud: boolean): Promise<void> {
  const conflict = exam.draftConflicts[uid]
  const q = exam.questions.find((x) => x._uid === uid)
  if (!conflict || !q?.serverGid) return
  const qg = String(q.serverGid)
  delete exam.draftConflicts[uid]
  if (useCloud) {
    exam.answers[uid] = conflict.serverAnswer
    exam.draftRevs[qg] = conflict.serverRev
    await persistExamDraft()
    return
  }
  exam.draftRevs[qg] = conflict.serverRev
  try {
    const res = await api.syncPush([{
      entity: 'draft_answer',
      gid: draftGid(qg),
      op: 'upsert',
      baseRev: conflict.serverRev,
      payload: {
        recordGid: exam.recordGid,
        questionGid: qg,
        answerJson: JSON.stringify(responseOf(q)),
        localUpdatedAt: Date.now(),
        dirty: true,
        resolution: 'use_local',
      },
    }])
    const row = res.results[0]
    if (row && (row.status === 'applied' || row.status === 'merged')) {
      exam.draftRevs[qg] = row.rev
    }
  } catch {
    exam.draftError = '保留本机草稿失败：云端仍然保留另一份，请检查网络后再试。'
  }
}

export async function restoreExamDraft(): Promise<boolean> {
  if (!exam.sessionId) return false
  try {
    const draft = await loadDraft(exam.sessionId)
    if (!draft) return false
    if (draft.paperGid !== exam.paperGid || draft.sheetKey !== exam.sheetKey) return false
    for (const q of exam.questions) {
      const saved = draft.answers[q._uid]
      if (saved) exam.answers[q._uid] = saved
    }
    restoreGapScratch(draft)
    exam.position = draft.position
    exam.startedAt = draft.startedAt || exam.startedAt
    return true
  } catch {
    return false
  }
}

export async function clearExamDraft(): Promise<void> {
  const id = exam.sessionId
  if (!id) return
  clearDraftPointer(exam.paperGid, exam.sheetKey)
  exam.sessionId = ''
  try {
    await deleteDraft(id)
  } catch {
    // 删不掉不阻塞退出；下次新会话不会复用这个指针。
  }
}

/**
 * 错题重练：只挑这条记录里「已判、答错且确实作答过」的题。
 * 记录可能来自别的组，先用组列表里的卷摘要把它所在的卷打开。
 */
export async function startWrongRetry(recordId: number): Promise<void> {
  let detail
  try {
    detail = await api.record(recordId)
  } catch (e) {
    toast(e instanceof Error ? e.message : '读取记录失败', 'err')
    return
  }
  const wrongIds = new Set(
    detail.answers
      .filter((a) => !a.pending && !a.correct && a.userAnswer.trim().length > 0)
      .map((a) => a.id),
  )
  if (!wrongIds.size) {
    toast('这条记录没有可重练的错题（主观题未判分时不重练）', 'ok')
    return
  }

  const hasPaper = state.paper?.sheets.some((s) => s.id === detail.paperId)
  if (!hasPaper) {
    const targetSet = state.sets.find((s) => s.papers.some((p) => p.id === detail.paperId))
    if (!targetSet) {
      toast('这条记录对应的卷不在当前题库里', 'err')
      return
    }
    try {
      await openClientSet(targetSet.id)
    } catch (e) {
      toast(e instanceof Error ? e.message : '打不开题库', 'err')
      return
    }
  }
  const idx = state.paper?.sheets.findIndex((s) => s.id === detail.paperId) ?? -1
  if (idx >= 0) state.sheet = idx

  const qs = currentQuestions().filter((q) => !q.disabled && q.id != null && wrongIds.has(q.id))
  if (!qs.length) {
    toast('这条记录的题目已不在当前卷里，无法重练', 'err')
    return
  }
  startExam(qs, `错题重练 · ${detail.paperName || detail.name || '本卷'}`, {
    recordSource: recordId,
    wrongOnly: true,
    preset: 'wrong_redo',
  })
}

/* ------------------------------------------------------------------ 判分 */

const choiceKeys = (type: string, raw: string): string[] => {
  const keys = normKeys(type, raw)
  return [...new Set(keys.map((k) => k.toUpperCase()))].sort()
}

const sameKeys = (a: string[], b: string[]): boolean => a.length === b.length && a.every((k, i) => k === b[i])

const normalizeJudgeKey = (key: string): string => {
  switch (key.toUpperCase()) {
    case 'T': case 'TRUE': case 'Y': case 'YES': case '正确': case '对': case '√': case 'A': case '1':
      return 'T'
    case 'F': case 'FALSE': case 'N': case 'NO': case '错误': case '错': case '×': case 'X': case 'B': case '0':
      return 'F'
    default:
      return key.toUpperCase()
  }
}

/**
 * 文本归一：全角转半角、去空白；`ignorePunctuation` 时再去标点。
 * 大小写与标点两个口径互不影响：不区分大小写但保留标点时只做大写折叠。
 */
function normalizeText(raw: string, ignoreCase = true, ignorePunctuation = true): string {
  let out = ''
  const s = ignoreCase ? raw.toLowerCase() : raw
  for (const ch of normalizeWidth(s)) {
    if (/\s/.test(ch)) continue
    else if (ignorePunctuation && '，。！？；：、,.!?;:()（）【】[]<>《》"\'“”‘’~-_—'.includes(ch)) continue
    else out += ch
  }
  return out
}

function matchesText(actual: string, accepted: string, spec: Record<string, unknown>): boolean {
  const ignoreCase = spec.caseSensitive !== true
  // 默认忽略标点；只有显式 ignorePunctuation:false 才让标点参与比较。
  const ignorePunctuation = spec.ignorePunctuation !== false
  if (!ignoreCase && !ignorePunctuation) return actual.trim() === accepted.trim()
  return normalizeText(actual, ignoreCase, ignorePunctuation)
    === normalizeText(accepted, ignoreCase, ignorePunctuation)
}

interface ParsedNumber { value: number; unit: string }

function normalizeWidth(raw: string): string {
  return raw.replace(/[\u3000]/g, ' ').replace(/[\uff01-\uff5e]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
}

function parseNumber(raw: string): ParsedNumber | null {
  const normalized = normalizeWidth(raw).trim()
  if (!normalized) return null
  if (/nan|infinity|∞/i.test(normalized)) return null
  const fraction = /^([+-]?\d+(?:\.\d+)?)\s*\/\s*([+-]?\d+(?:\.\d+)?)$/.exec(normalized)
  if (fraction) {
    const numerator = Number(fraction[1])
    const denominator = Number(fraction[2])
    if (denominator === 0) return null
    return { value: numerator / denominator, unit: '' }
  }
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(.*)$/.exec(normalized)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value)) return null
  const unit = match[2].trim()
  if (unit.length > 12 || /[\d.,，。;；]/.test(unit)) return null
  return { value, unit }
}

function numberMatches(actual: ParsedNumber, expected: ParsedNumber, spec: Record<string, unknown>): boolean {
  const toleranceAbs = Number(spec.toleranceAbs ?? 0) || 0
  const toleranceRel = Number(spec.toleranceRel ?? 0) || 0
  const mode = String(spec.toleranceMode ?? 'abs_or_rel')
  const abs = Math.abs(actual.value - expected.value)
  const rel = abs / Math.max(Math.abs(expected.value), 1e-12)
  const absOk = abs <= toleranceAbs + 1e-12
  const relOk = rel <= toleranceRel + 1e-12
  if (mode === 'abs_and_rel') return absOk && relOk
  if (mode === 'abs') return absOk
  if (mode === 'rel') return relOk
  return absOk || relOk
}

function unitMatches(actual: string, spec: Record<string, unknown>): boolean {
  const normalizeUnit = (raw: string) => normalizeWidth(raw).trim().toLowerCase().replace(/\s+/g, '')
  const expected = normalizeUnit(String(spec.unit ?? ''))
  if (!expected) return !actual.trim() || spec.unitRequired !== true
  const mine = normalizeUnit(actual)
  // 可选单位允许省略；必填单位缺单位即不匹配；错误单位两种模式都拒绝。
  if (!mine) return spec.unitRequired !== true
  const aliases = specObject(spec.unitAliases) ?? {}
  let mapped = mine
  for (const [alias, target] of Object.entries(aliases)) {
    if (typeof target === 'string' && normalizeUnit(alias) === mine) mapped = normalizeUnit(target)
  }
  return mapped === expected
}

/** 旧数据里配对关系的两种写法：JSON `pairs` 或 `左=右` 行。 */
function expectedPairs(raw: string): Record<string, string> {
  const text = (raw ?? '').trim()
  if (!text) return {}
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text) as { pairs?: { leftId?: string; rightId?: string }[] }
      const out: Record<string, string> = {}
      for (const pair of obj.pairs ?? []) {
        const left = String(pair.leftId ?? '').trim()
        const right = String(pair.rightId ?? '').trim()
        if (left && right) out[left] = right
      }
      return out
    } catch { /* 落回文本解析 */ }
  }
  const out: Record<string, string> = {}
  for (const entry of text.split(/\r?\n|;|；|,|，/)) {
    const parts = entry.split(/=|→|:|：/).map((x) => x.trim())
    if (parts.length >= 2 && parts[0] && parts[1]) out[parts[0]] = parts[1]
  }
  return out
}

function parseOrderIds(raw: string): string[] {
  const text = (raw ?? '').trim()
  if (!text) return []
  if (text.startsWith('[')) {
    try {
      const arr = JSON.parse(text)
      if (Array.isArray(arr)) return arr.map((x) => String(x).trim()).filter(Boolean)
    } catch { /* 落回分隔符 */ }
  }
  return text.split(/\|\||[,，;；\s]+/).map((x) => x.trim()).filter(Boolean)
}

function proportional(
  q: Question,
  resp: ExamResponse,
  full: number,
  hit: number,
  total: number,
  partialAllowed: boolean,
): ExamResult {
  const allHit = total > 0 && hit === total
  const partial = !allHit && partialAllowed && hit > 0
  const earned = allHit ? full : partial ? (full * hit) / total : 0
  return { question: q, response: resp, correct: allHit, partial, pending: false, pendingReview: false, earned, full }
}

export interface JudgePolicy {
  multiPartial?: boolean
  uncertainPartial?: boolean
  fillPartial?: boolean
  matchPartial?: boolean
  orderPartial?: boolean
}

export function judgeOne(q: Question, resp: ExamResponse, policy: JudgePolicy = {}): ExamResult {
  const full = scoreOf(q)
  const base = (patch: Partial<ExamResult> = {}): ExamResult => ({
    question: q, response: resp, correct: false, partial: false, pending: false,
    pendingReview: false, earned: 0, full, ...patch,
  })

  const answered = isAnswered(q, resp)
  if (!hasScoringBasis(q)) {
    return base({ pending: true })
  }

  if (!answered) return base()

  // Wire judge and UI truefalse share grading semantics; retain the original q in the result/snapshot.
  switch (isJudgeQuestionType(q.type) ? 'truefalse' : q.type) {
    case 'single':
    case 'multi':
    case 'uncertain': {
      const expected = choiceKeys(q.type, q.answer)
      const actual = choiceKeys(q.type, resp.text)
      const ok = actual.length > 0 && sameKeys(actual, expected)
      const subset = actual.length > 0 && actual.every((k) => expected.includes(k))
      const partial = !ok && subset && q.type === 'uncertain' && policy.uncertainPartial !== false
      const multiPartial = !ok && subset && q.type === 'multi' && policy.multiPartial === true
      const earned = ok ? full : partial ? full * 0.5 : multiPartial ? (full * actual.length) / Math.max(expected.length, 1) : 0
      return base({ correct: ok, partial: partial || multiPartial, earned })
    }
    case 'truefalse': {
      const expected = choiceKeys(q.type, q.answer).map(normalizeJudgeKey).sort()
      const actual = choiceKeys(q.type, resp.text).map(normalizeJudgeKey).sort()
      const ok = actual.length > 0 && sameKeys(actual, expected)
      return base({ correct: ok, earned: ok ? full : 0 })
    }
    case 'fill':
      return judgeFill(q, resp, base, policy)
    case 'subjective':
      if (!answered) return base()
      return base({ pendingReview: true })
    case 'match':
      return judgeMatch(q, resp, base, policy)
    case 'order':
      return judgeOrder(q, resp, base, policy)
    default:
      return base()
  }
}

function judgeFill(q: Question, resp: ExamResponse, base: (patch?: Partial<ExamResult>) => ExamResult, policy: JudgePolicy): ExamResult {
  const standard = standardBlanks(q.answer)
  const spec = responseSpec(q)
  const declaredNumber = specObject(spec.number)
  const numberSpec = declaredNumber && Object.keys(declaredNumber).length
    ? declaredNumber
    : spec.kind === 'number' ? spec : null
  const mine = fillResponseBlanks(resp)
  const hits = standard.map((accepted, i) => {
    const raw = (mine[i] ?? '').trim()
    if (!raw) return false
    if (numberSpec) {
      const actual = parseNumber(raw)
      const expected = accepted.map(parseNumber).filter((x): x is ParsedNumber => !!x)
      return !!actual && expected.some((e) => numberMatches(actual, e, numberSpec) && unitMatches(actual.unit, numberSpec))
    }
    return accepted.some((e) => matchesText(raw, e, spec))
  })
  return proportional(q, resp, scoreOf(q), hits.filter(Boolean).length, standard.length, policy.fillPartial !== false)
}

function judgeMatch(q: Question, resp: ExamResponse, base: (patch?: Partial<ExamResult>) => ExamResult, policy: JudgePolicy): ExamResult {
  const expected = expectedPairs(q.answer)
  const actual = Object.keys(resp.pairs).length ? resp.pairs : expectedPairs(resp.text)
  if (!Object.keys(expected).length) return base({ pending: true })
  const values = Object.values(actual)
  if (!values.length || new Set(values).size !== values.length) return base()
  const hit = Object.entries(expected).filter(([left, right]) => actual[left] === right).length
  return proportional(q, resp, scoreOf(q), hit, Object.keys(expected).length, policy.matchPartial === true)
}

function judgeOrder(q: Question, resp: ExamResponse, base: (patch?: Partial<ExamResult>) => ExamResult, policy: JudgePolicy): ExamResult {
  const expected = parseOrderIds(q.answer)
  const actual = resp.order.length ? resp.order : parseOrderIds(resp.text)
  if (!expected.length) return base({ pending: true })
  if (!actual.length || actual.some((x) => !x.trim()) || new Set(actual).size !== actual.length) return base()
  const hit = expected.filter((id, i) => actual[i] === id).length
  return proportional(q, resp, scoreOf(q), hit, expected.length, policy.orderPartial === true)
}

/** Pure bridge for shared contract vectors; production judgeExam keeps its historical defaults. */
export function judgeResponseForContract(q: Question, resp: ExamResponse, policy: JudgePolicy = {}): ExamResult {
  return judgeOne(q, resp, policy)
}

export function judgeExam(): { results: ExamResult[]; summary: ExamSummary } {
  const results = activeExamQuestions().map((q) => judgeOne(q, responseOf(q)))
  const scored = results.filter((r) => !r.pending)
  const answered = scored.filter((r) => isAnswered(r.question, r.response))
  const correct = scored.filter((r) => r.correct && !r.pendingReview).length
  const partial = scored.filter((r) => r.partial && !r.correct && !r.pendingReview).length
  const blank = scored.filter((r) => !isAnswered(r.question, r.response)).length
  const wrong = scored.filter((r) => !r.pendingReview && isAnswered(r.question, r.response) && !r.correct && !r.partial).length
  const pendingReview = results.filter((r) => r.pendingReview).length
  const score = scored.reduce((n, r) => n + r.earned, 0)
  const fullScore = scored.reduce((n, r) => n + r.full, 0)
  const denominator = correct + partial + wrong
  return {
    results,
    summary: {
      total: results.length,
      answered: answered.length,
      correct,
      partial,
      wrong,
      blank,
      pending: results.filter((r) => r.pending).length,
      pendingReview,
      score,
      fullScore,
      correctRate: denominator ? correct / denominator : 0,
    },
  }
}

/* ------------------------------------------------------------------ 交卷 */

export const userAnswerText = (q: Question, resp: ExamResponse): string => {
  if (q.type === 'fill') return fillAnswerText(fillResponseBlanks(resp))
  if (q.type === 'match') return Object.entries(Object.keys(resp.pairs).length ? resp.pairs : expectedPairs(resp.text)).filter(([l,r])=>l.trim()&&r.trim()).map(([l,r])=>`${l}=${r}`).join('；')
  if (q.type === 'order') return (resp.order.length ? resp.order : parseOrderIds(resp.text)).map(x=>x.trim()).filter(Boolean).join(',')
  return resp.text.trim()
}

/** 只用于本次新提交；冻结的历史记录不作回写。 */
export function normalizedSubmissionResponse(q:Question,resp:ExamResponse):ExamResponse {
  if(q.type==='fill') {const blanks=fillResponseBlanks(resp);return {...resp,blanks,text:fillAnswerText(blanks)}}
  return resp
}

/** 交卷：先本地判分出报告，再尝试把记录上行到服务端。 */
export async function submitExam(): Promise<void> {
  if (exam.submitted) return
  if (exam.settings.mode === 'recite') return
  const { results, summary } = judgeExam()
  exam.results = results
  exam.summary = summary
  exam.durationSec = Math.max(1, Math.round((Date.now() - exam.startedAt) / 1000))
  exam.submitted = true
  countAnsweredForToday()
  exam.saveError = ''
  exam.saved = false

  if (!serverMode() || !exam.paperGid) {
    exam.saveError = '当前不是服务端模式，本卷成绩只显示在页面上，没有写入记录。'
    void clearExamDraft()
    return
  }
  const unansweredGid = exam.questions.filter((q) => !q.serverGid)
  if (unansweredGid.length) {
    exam.saveError = '有题目还没有发布到服务端，本次成绩未写入记录。'
    return
  }

  const now = Date.now()
  try {
    const input: ServerRecordInput = {
      paperGid: exam.paperGid,
      paperName: exam.paperName,
      name: exam.title,
      mode: exam.settings.mode,
      status: 'done',
      scope: exam.wrongOnly ? 'wrong' : 'sheet',
      startedAt: exam.startedAt,
      submittedAt: now,
      durationSec: exam.durationSec,
      score: summary.score,
      fullScore: summary.fullScore,
      correctRate: summary.correctRate,
      markedJson: '',
      session: { ...sessionHeader(), lastSavedAt: now },
    }
    const answers = results.map((r, i) => ({
      questionGid: String(r.question.serverGid),
      position: i,
      userAnswer: userAnswerText(r.question, r.response),
      earned: r.earned,
      full: r.full,
      correct: r.correct,
      partial: r.partial,
      pending: r.pending,
      pendingReview: r.pendingReview,
      reviewStatus: r.pendingReview ? 'pending_review' : 'auto',
    }))
    // 开考时已建 ongoing 记录就复用；并发下 rev 落后一档时重试一次。
    const persist = (baseRev: number) => api.recordSave(
      input,
      answers,
      exam.recordGid ? { recordGid: exam.recordGid, baseRev } : {},
    )
    let saved
    try {
      saved = await persist(exam.recordRev)
    } catch (e) {
      if (!exam.recordGid) throw e
      saved = await persist(exam.recordRev + 1)
    }
    exam.recordGid = saved.recordGid
    exam.recordRev = saved.rev
    const recordGid = saved.recordGid
    exam.saved = true
    // 交卷同时写复习事件：未答、待评、缺答案和背题不产生事件（Task 9）。
    if (exam.settings.writesReview && recordGid) {
      recordExamResults(
        recordGid,
        exam.settings.sourceType,
        results.map((r) => ({
          questionGid: questionGidOf(r.question),
          correct: r.correct,
          partial: r.partial,
          pending: r.pending,
          pendingReview: r.pendingReview,
          answered: isAnswered(r.question, r.response),
          stem: r.question.stem,
          type: r.question.type,
          knowledge: r.question.knowledge,
        })),
        now,
        1,
        exam.paperName,
      )
    }
    forgetAnsweredForToday()
    void clearExamDraft()
    toast('已交卷，成绩已写入记录', 'ok')
    window.dispatchEvent(new CustomEvent('qbank:records-changed'))
  } catch (e) {
    exam.saveError = e instanceof Error ? e.message : '成绩写入记录失败'
  }
}

/** 报告页的「错题重练」：只收本次答错且作答过的题。 */
export function retryWrongFromResults(): void {
  const wrong = exam.results
    .filter((r) => !r.pending && !r.correct && !r.pendingReview && isAnswered(r.question, r.response))
    .map((r) => r.question)
  if (!wrong.length) {
    toast('本次没有错题', 'ok')
    return
  }
  startExam(wrong, `错题重练 · ${exam.title}`, { wrongOnly: true, recordSource: exam.recordSource })
}
