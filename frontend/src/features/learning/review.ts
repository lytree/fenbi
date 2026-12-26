import {webState} from '../../shared/api/web-state'
/**
 * Web 端复习投影：与 Android `ReviewScheduler`、`tools/contracts/review-vectors.json` 同口径。
 *
 * 浏览器没有本地 SQLite，复习事件落在 localStorage 的小 JSON 里：
 * - `result:<record>:<question>:<answerRev>` 由交卷 / 记录同步产生，重复写入不重复计数；
 * - `withdraw:<record>:<question>` 表示来源记录已删除，重放时整条记录的结果作废；
 * - 手动暂停 / 恢复 / 模糊 / 跳过用 `manual:<record>:<question>:<actionId>`。
 *
 * 投影永远从事件重放，不做“内存里改一下 box”的增量写：刷新、重复同步、撤回都能得到同一结果。
 * 未作答、待评、缺答案和背题不产生事件（Task 9 TR-9.2 / TR-9.4）。
 */
import { reactive } from 'vue'
import { api, serverMode } from '../../shared/api/api'
import type { RecordDetail, RecordInfo } from '../../shared/api/api'
import type { Question, Sheet } from '../../types'

export const REVIEW_INTERVALS = [1, 2, 4, 7, 15, 30] as const
export const REVIEW_DUE_SOURCE = 'review_due'
/** 没有成绩记录可挂载时，手动复习状态使用的保留 recordGid。 */
export const MANUAL_RECORD_GID = 'manual'

export type ReviewOutcome = 'correct' | 'partial' | 'wrong' | 'skipped'
export type ReviewAction = 'result' | 'manual_fuzzy' | 'skip_today' | 'suspend' | 'resume' | 'master' | 'restore'
export type ReviewStatus = 'active' | 'mastered' | 'suspended'
export type ReviewView = 'due' | 'weak' | 'favorite' | 'mastered' | 'suspended'

export interface ReviewEvent {
  /** 去重键，和共享契约一致 */
  key: string
  eventType: 'result' | 'withdraw'
  recordGid: string
  questionGid: string
  answerRev: number
  outcome: ReviewOutcome | ''
  sourceType: string
  action: ReviewAction
  occurredAt: number
  accountSeq: number
  /** 由 Web 从记录补建的临时事件：服务端已有事件后丢弃，不上行 */
  synthetic?: boolean
}

export interface ReviewState {
  questionGid: string
  box: number
  /** 0 = 不排期（已掌握，或普通试卷答对但从未进入复习） */
  dueAt: number
  status: ReviewStatus
  lastOutcome: string
  lastReviewedAt: number
  lastAnswerRev: number
  recordGid: string
  sourceType: string
  updatedAt: number
}

/** 题目摘要：复习列表不依赖当前打开的组也能显示题干。 */
export interface ReviewMeta {
  questionGid: string
  stem: string
  type: string
  knowledge: string
  paperName: string
  updatedAt: number
}

export interface ReviewData {
  version: 1
  nextSeq: number
  events: ReviewEvent[]
  favorites: string[]
  /** 收藏在服务端的 rev；本地新建的收藏为 0 */
  favoriteRevs: Record<string, number>
  metas: Record<string, ReviewMeta>
  /** 已同步过的记录：记录 id -> 交卷时间；同一条记录不重复拉明细 */
  synced: Record<string, number>
  preferences: { includePartialWrong: boolean }
}

export interface ReviewResultInput {
  questionGid: string
  correct: boolean
  partial: boolean
  pending: boolean
  pendingReview: boolean
  answered: boolean
  /** 题干摘要：复习中心不依赖当前打开的组也能显示 */
  stem?: string
  type?: string
  knowledge?: string
}

const STORAGE_KEY = 'qbank.review.v1'
const META_STEM_MAX = 180

/**
 * 与 `tools/contracts/index.mjs` 的 `reviewDedupeKey` 同口径。
 * 这里不直接 import 共享包：它的入口在模块顶层读 JSON 文件，浏览器打包会把
 * `node:fs` 外置成空模块，运行到这一步就会崩；键规则本身很短，逐字复刻并在
 * vitest 里与共享契约对拍即可。
 */
export function reviewDedupeKey(input: {
  eventType: 'result' | 'withdrawn' | 'manual_override'
  recordGid: string
  questionGid: string
  answerRev?: number
  actionId?: string
}): string {
  const { eventType, recordGid, questionGid, answerRev, actionId } = input
  if (!recordGid || !questionGid) throw new Error('recordGid and questionGid are required')
  if (eventType === 'withdrawn') return `withdraw:${recordGid}:${questionGid}`
  if (eventType === 'manual_override') {
    if (!actionId) throw new Error('actionId is required for manual_override')
    return `manual:${recordGid}:${questionGid}:${actionId}`
  }
  if (!Number.isInteger(answerRev) || (answerRev ?? 0) < 1) {
    throw new Error('answerRev must be positive')
  }
  return `result:${recordGid}:${questionGid}:${answerRev}`
}

let memoryFallback: ReviewData | null = null

export function emptyReviewData(): ReviewData {
  return {
    version: 1,
    nextSeq: 1,
    events: [],
    favorites: [],
    favoriteRevs: {},
    metas: {},
    synced: {},
    preferences: { includePartialWrong: true },
  }
}

function cleanData(raw: unknown): ReviewData {
  if (!raw || typeof raw !== 'object') return emptyReviewData()
  const src = raw as Partial<ReviewData>
  const data = emptyReviewData()
  data.nextSeq = Number.isInteger(src.nextSeq) && Number(src.nextSeq) > 0 ? Number(src.nextSeq) : 1
  data.events = Array.isArray(src.events)
    ? src.events.filter((e): e is ReviewEvent => !!e && typeof e === 'object' &&
      typeof (e as ReviewEvent).key === 'string' &&
      typeof (e as ReviewEvent).recordGid === 'string' &&
      typeof (e as ReviewEvent).questionGid === 'string')
    : []
  data.favorites = Array.isArray(src.favorites)
    ? [...new Set(src.favorites.filter((g): g is string => typeof g === 'string' && !!g))]
    : []
  data.favoriteRevs = src.favoriteRevs && typeof src.favoriteRevs === 'object'
    ? { ...src.favoriteRevs }
    : {}
  data.metas = src.metas && typeof src.metas === 'object' ? { ...src.metas } : {}
  data.synced = src.synced && typeof src.synced === 'object' ? { ...src.synced } : {}
  data.preferences = {
    includePartialWrong: src.preferences?.includePartialWrong !== false,
  }
  return data
}

export function loadReviewData(): ReviewData {
  try {
    const text = webState.getItem(STORAGE_KEY)
    return text ? cleanData(JSON.parse(text)) : emptyReviewData()
  } catch {
    return memoryFallback ? cleanData(memoryFallback) : emptyReviewData()
  }
}

export function saveReviewData(data: ReviewData): void {
  memoryFallback = data
  try {
    webState.setItem(STORAGE_KEY, JSON.stringify(data))
  } catch {
    // 隐私模式 / 配额满：本次仍可用内存里的数据，刷新后需重新同步记录。
  }
}

/** 测试与「清空本机复习数据」用。 */
export function clearReviewStorage(): void {
  memoryFallback = null
  try {
    webState.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
  refreshReviewUi()
}

/* ------------------------------------------------------------------ 纯投影 */

const DAY_MS = 24 * 60 * 60 * 1000

/** 按浏览器本地日历加天：跨夏令时保持同一墙体时间。 */
export function dueAfterDays(atMillis: number, days: number): number {
  const d = new Date(atMillis)
  d.setDate(d.getDate() + days)
  return d.getTime()
}

const blankState = (questionGid: string): ReviewState => ({
  questionGid,
  box: 0,
  dueAt: 0,
  status: 'active',
  lastOutcome: '',
  lastReviewedAt: 0,
  lastAnswerRev: 0,
  recordGid: '',
  sourceType: '',
  updatedAt: 0,
})

/**
 * 应用一条事件。与 Android `ReviewScheduler.apply` 一致：
 * 错误/模糊回 box 0，部分正确降一档，只有 `review_due` 的 correct 晋级，
 * box 5 的 review_due 答对进入 mastered；跳过保持计划，暂停/恢复只改状态。
 */
export function applyReviewEvent(state: ReviewState, event: ReviewEvent): ReviewState {
  const next: ReviewState = { ...state }
  if (event.action === 'suspend') next.status = 'suspended'
  else if (event.action === 'resume' || event.action === 'restore') next.status = 'active'
  else if (event.action === 'master') {
    next.status = 'mastered'
    next.dueAt = 0
  }

  if (event.action === 'skip_today' || event.action === 'suspend' || event.action === 'resume' ||
      event.action === 'master' || event.action === 'restore') {
    next.updatedAt = event.occurredAt
    return next
  }
  // 共享向量里的 blank / pending_review 等“不排期”结果原样返回。
  if (!event.outcome || !['correct', 'partial', 'wrong', 'skipped'].includes(event.outcome)) return next
  if (event.outcome === 'skipped') return next

  next.updatedAt = event.occurredAt
  next.lastReviewedAt = event.occurredAt
  next.recordGid = event.recordGid
  next.sourceType = event.sourceType
  next.lastAnswerRev = Math.max(next.lastAnswerRev, event.answerRev || 0)

  if (event.outcome === 'wrong' || event.action === 'manual_fuzzy') {
    next.box = 0
    next.dueAt = dueAfterDays(event.occurredAt, REVIEW_INTERVALS[0])
    next.lastOutcome = 'wrong'
    return next
  }
  if (event.outcome === 'partial') {
    next.box = Math.max(0, state.box - 1)
    next.dueAt = dueAfterDays(event.occurredAt, REVIEW_INTERVALS[next.box])
    next.lastOutcome = 'partial'
    return next
  }
  if (event.outcome === 'correct' && event.sourceType === REVIEW_DUE_SOURCE) {
    if (state.box >= REVIEW_INTERVALS.length - 1) {
      next.box = REVIEW_INTERVALS.length - 1
      next.dueAt = 0
      next.status = state.status === 'suspended' ? 'suspended' : 'mastered'
      next.lastOutcome = 'correct'
      return next
    }
    next.box = state.box + 1
    next.dueAt = dueAfterDays(event.occurredAt, REVIEW_INTERVALS[next.box])
    next.lastOutcome = 'correct'
    return next
  }
  // 普通试卷答对：记录最近结果，但不推进复习阶梯。
  next.lastOutcome = 'correct'
  return next
}

const pairKey = (recordGid: string, questionGid: string): string => `${recordGid}\u0000${questionGid}`

/**
 * 从全部事件重放投影。被 withdraw 的 (记录, 题目) 结果不参与重放；
 * 按 accountSeq 排序（同序号再按 key），occurredAt 只做展示。
 */
export function projectReviewStates(data: ReviewData): Map<string, ReviewState> {
  const withdrawn = new Set(
    data.events
      .filter((e) => e.eventType === 'withdraw')
      .map((e) => pairKey(e.recordGid, e.questionGid)),
  )
  const grouped = new Map<string, ReviewEvent[]>()
  for (const event of data.events) {
    // 本地的手动动作也以 eventType='result' 存储，真正区别在 action；
    // 服务端拉回的 manual_override 会经 fromServerEvent 转成同一结构。
    if (event.eventType === 'withdraw' || !event.questionGid) continue
    // 与 Android / 服务端一致：撤回该 record+question 的全部事件。
    if (withdrawn.has(pairKey(event.recordGid, event.questionGid))) continue
    const list = grouped.get(event.questionGid) ?? []
    list.push(event)
    grouped.set(event.questionGid, list)
  }
  const out = new Map<string, ReviewState>()
  for (const [questionGid, events] of grouped) {
    events.sort((a, b) => a.accountSeq - b.accountSeq || a.key.localeCompare(b.key))
    let state = blankState(questionGid)
    for (const event of events) state = applyReviewEvent(state, event)
    out.set(questionGid, state)
  }
  return out
}

export function reviewStatesOf(data: ReviewData, questionGids: string[]): ReviewState[] {
  const all = projectReviewStates(data)
  return questionGids.map((gid) => all.get(gid) ?? blankState(gid))
}

/* ------------------------------------------------------------------ 事件写入 */

function pushEvent(data: ReviewData, event: Omit<ReviewEvent, 'accountSeq'>): boolean {
  if (data.events.some((e) => e.key === event.key)) return false
  data.events.push({ ...event, accountSeq: data.nextSeq })
  data.nextSeq += 1
  return true
}

/**
 * 交卷后写本题结果事件。只收已判且确实作答过的题；返回写入条数。
 * `answerRev` 默认 1；人工改分时由调用方递增。
 */
export function recordExamResults(
  recordGid: string,
  sourceType: string,
  results: ReviewResultInput[],
  occurredAt = Date.now(),
  answerRev = 1,
  paperName = '',
): number {
  if (!recordGid) return 0
  const data = loadReviewData()
  let added = 0
  for (const result of results) {
    if (!result.questionGid) continue
    if (result.stem || result.type) {
      const prev = data.metas[result.questionGid]
      if (!prev || prev.updatedAt <= occurredAt) {
        data.metas[result.questionGid] = {
          questionGid: result.questionGid,
          stem: (result.stem ?? '').slice(0, META_STEM_MAX),
          type: result.type ?? '',
          knowledge: result.knowledge ?? '',
          paperName,
          updatedAt: occurredAt,
        }
      }
    }
    if (result.pending || result.pendingReview || !result.answered) continue
    const outcome: ReviewOutcome = result.correct ? 'correct' : result.partial ? 'partial' : 'wrong'
    const key = reviewDedupeKey({
      eventType: 'result',
      recordGid,
      questionGid: result.questionGid,
      answerRev,
    })
    if (pushEvent(data, {
      key,
      eventType: 'result',
      recordGid,
      questionGid: result.questionGid,
      answerRev,
      outcome,
      sourceType,
      action: 'result',
      occurredAt,
    })) added += 1
  }
  saveReviewData(data)
  refreshReviewUi()
  return added
}

/** 删除来源记录：写撤回事件，重放时这条记录的结果作废，其他记录的最新结果自动回退。 */
export function withdrawRecord(recordGid: string): number {
  const data = loadReviewData()
  const gids = [...new Set(
    data.events
      .filter((e) => e.eventType === 'result' && e.recordGid === recordGid)
      .map((e) => e.questionGid),
  )]
  let added = 0
  for (const questionGid of gids) {
    const key = reviewDedupeKey({
      eventType: 'withdrawn',
      recordGid,
      questionGid,
      answerRev: 1,
    })
    if (pushEvent(data, {
      key,
      eventType: 'withdraw',
      recordGid,
      questionGid,
      answerRev: 0,
      outcome: '',
      sourceType: '',
      action: 'result',
      occurredAt: Date.now(),
    })) added += 1
  }
  saveReviewData(data)
  refreshReviewUi()
  return added
}

/** 复习中心的手动动作：暂停 / 恢复 / 模糊 / 跳过。同一 actionId 重放不重复。 */
export function appendManualAction(
  questionGid: string,
  action: 'suspend' | 'resume' | 'manual_fuzzy' | 'skip_today' | 'master' | 'restore',
  actionId: string,
  fallbackRecordGid = '',
): boolean {
  const data = loadReviewData()
  const latest = [...data.events]
    .filter((e) => e.eventType === 'result' && e.action === 'result' && e.questionGid === questionGid)
    .sort((a, b) => b.accountSeq - a.accountSeq)[0]
  const candidateGid = latest?.recordGid || fallbackRecordGid || ''
  // rec:<本地ID> 只是 Web 本地成绩的临时键，不能冒充服务端 recordGid。
  const recordGid = candidateGid && !candidateGid.startsWith('rec:') && candidateGid !== 'web-manual'
    ? candidateGid
    : MANUAL_RECORD_GID
  const key = reviewDedupeKey({
    eventType: 'manual_override',
    recordGid,
    questionGid,
    actionId,
  })
  // 服务端契约要求 manual_override 也带合法 outcome；暂停/恢复用 skipped，投影会提前返回。
  const outcome: ReviewOutcome = action === 'manual_fuzzy' ? 'wrong' : 'skipped'
  const added = pushEvent(data, {
    key,
    eventType: 'result',
    recordGid,
    questionGid,
    answerRev: 0,
    outcome,
    sourceType: latest?.sourceType || 'manual',
    action,
    occurredAt: Date.now(),
  })
  if (added) {
    saveReviewData(data)
    refreshReviewUi()
  }
  return added
}

/* ------------------------------------------------------------------ 记录同步 */

/** 从服务端记录重建事件：记录本身没有 review event 时，Web 端据此得到同一份投影。 */
export async function syncReviewFromRecords(
  records: RecordInfo[],
  loadDetail: (id: number) => Promise<RecordDetail>,
  opts: { force?: boolean; limit?: number } = {},
): Promise<{ scanned: number; added: number; failed: number }> {
  const data = loadReviewData()
  if (opts.force) data.synced = {}
  const done = records
    .filter((r) => r.status === 'done' && r.startedAt > 0)
    .sort((a, b) => (a.submittedAt || a.startedAt) - (b.submittedAt || b.startedAt) || a.id - b.id)
    .slice(0, opts.limit ?? 100)
  let scanned = 0
  let added = 0
  let failed = 0
  for (const record of done) {
    const marker = record.submittedAt || record.startedAt
    if (!opts.force && data.synced[String(record.id)] === marker) continue
    scanned += 1
    try {
      const detail = await loadDetail(record.id)
      const sourceType = record.mode === 'review'
        ? REVIEW_DUE_SOURCE
        : record.mode === 'exam' ? 'exam' : 'paper'
      for (const answer of detail.answers) {
        const questionGid = answer.gid || (answer.id ? `local:${answer.id}` : '')
        if (!questionGid) continue
        if (answer.pending || answer.pendingReview || !answer.userAnswer.trim()) continue
        const outcome: ReviewOutcome = answer.correct ? 'correct' : answer.partial ? 'partial' : 'wrong'
        const answerRev = answer.rev && answer.rev > 0 ? answer.rev : 1
        const key = reviewDedupeKey({
          eventType: 'result',
          recordGid: `rec:${record.id}`,
          questionGid,
          answerRev,
        })
        if (pushEvent(data, {
          key,
          eventType: 'result',
          recordGid: `rec:${record.id}`,
          questionGid,
          answerRev,
          outcome,
          sourceType,
          action: 'result',
          occurredAt: record.submittedAt || record.startedAt,
          synthetic: true,
        })) added += 1
        const meta = data.metas[questionGid]
        if (!meta || meta.updatedAt < (record.submittedAt || record.startedAt)) {
          data.metas[questionGid] = {
            questionGid,
            stem: answer.stem.slice(0, META_STEM_MAX),
            type: answer.type,
            knowledge: answer.knowledge,
            paperName: record.paperName || record.name,
            updatedAt: record.submittedAt || record.startedAt,
          }
        }
      }
      data.synced[String(record.id)] = marker
    } catch {
      failed += 1
    }
  }
  saveReviewData(data)
  refreshReviewUi()
  return { scanned, added, failed }
}

/* ------------------------------------------------------------------ 服务端事件同步 */

interface ServerReviewEvent {
  eventId: string
  accountSeq: number
  dedupeKey: string
  eventType: string
  outcome: string
  recordGid: string
  questionGid: string
  recordAnswerRev: number
  actionId?: string
  occurredAt: number
  payload?: unknown
}

/** 服务端事件 -> 本地投影事件。`payload` 里的 action/source 决定暂停与是否推进阶梯。 */
function fromServerEvent(event: ServerReviewEvent): ReviewEvent {
  const payload = (event.payload && typeof event.payload === 'object'
    ? event.payload
    : {}) as Record<string, unknown>
  const action = typeof payload.action === 'string'
    ? payload.action as ReviewAction
    : event.eventType === 'manual_override' ? 'manual_fuzzy' : 'result'
  const sourceType = typeof payload.source === 'string' ? payload.source : 'paper'
  return {
    key: event.dedupeKey,
    eventType: event.eventType === 'withdrawn' ? 'withdraw' : 'result',
    recordGid: event.recordGid,
    questionGid: event.questionGid,
    answerRev: event.recordAnswerRev || 0,
    outcome: (event.outcome || '') as ReviewOutcome | '',
    sourceType,
    action,
    occurredAt: event.occurredAt,
    accountSeq: event.accountSeq,
  }
}

/**
 * Task 10：服务端事件是跨端权威。拉齐后重放，Web 本地的未上行事件排在后面。
 * 返回 usedServer=false 表示服务端还没有任何事件，调用方可回退到“从记录补建”。
 */
export async function syncReviewFromServer(): Promise<{
  pulled: number
  pushed: number
  failed: number
  usedServer: boolean
}> {
  if (!serverMode()) return { pulled: 0, pushed: 0, failed: 0, usedServer: false }

  const data = loadReviewData()
  let pulled = 0
  let pushed = 0
  let failed = 0
  try {
    const remote = await api.reviewEvents(0, 1000)
    pulled = remote.events.length
    if (pulled > 0) {
      // 服务端已有事件后，Web 从记录补建的临时事件全部作废，避免同一结果两份。
      data.events = data.events.filter((e) => !e.synthetic)
    }
    const serverKeys = new Set(remote.events.map((e) => e.dedupeKey))
    const merged = new Map<string, ReviewEvent>(data.events.map((e) => [e.key, e]))
    const pulledEvents = remote.events.map(fromServerEvent)
    for (const event of pulledEvents) merged.set(event.key, event)

    const maxServerSeq = pulledEvents.reduce((max, e) => Math.max(max, e.accountSeq), 0)
    const pending = [...merged.values()]
      .filter((e) => !serverKeys.has(e.key))
      .sort((a, b) => a.accountSeq - b.accountSeq)
    let seq = maxServerSeq + 1
    for (const event of pending) event.accountSeq = seq++

    data.events = [
      ...pulledEvents.sort((a, b) => a.accountSeq - b.accountSeq),
      ...pending,
    ]
    data.nextSeq = seq

    const toPush = pending.filter((e) => !e.synthetic).slice(0, 200)
    if (toPush.length) {
      const result = await api.syncPush(toPush.map((event) => ({
        entity: 'review_event',
        gid: event.key,
        op: 'upsert',
        baseRev: 0,
        payload: {
          eventId: event.key,
          dedupeKey: event.key,
          eventType: event.eventType === 'withdraw'
            ? 'withdrawn'
            : event.key.startsWith('manual:') ? 'manual_override' : 'result',
          outcome: event.outcome || 'skipped',
          recordGid: event.recordGid,
          questionGid: event.questionGid,
          recordAnswerRev: Math.max(1, event.answerRev),
          ...(event.key.startsWith('manual:')
            ? {
                actionId: event.key.startsWith(`manual:${event.recordGid}:${event.questionGid}:`)
                  ? event.key.slice(`manual:${event.recordGid}:${event.questionGid}:`.length)
                  : 'web',
              }
            : {}),
          occurredAt: event.occurredAt,
          payload: { action: event.action, source: event.sourceType },
        },
      })))
      result.results.forEach((row, index) => {
        if (row.status === 'applied' || row.status === 'merged') {
          const event = toPush[index]
          const serverSeq = row.value?.accountSeq
          if (event && serverSeq && serverSeq > 0) {
            event.accountSeq = serverSeq
            pushed += 1
          }
        } else {
          failed += 1
        }
      })
    }

    const prefs = await api.reviewPreferences()
    const include = prefs.preferences.includePartialWrong
    if (include === 'true' || include === 'false') {
      data.preferences.includePartialWrong = include !== 'false'
    }

    const favorites = await api.favorites()
    if (favorites.items.length || pulled > 0) {
      data.favorites = [...new Set(favorites.items.map((f) => f.questionGid).filter(Boolean))]
      data.favoriteRevs = Object.fromEntries(favorites.items.map((f) => [f.questionGid, f.rev]))
    }
  } catch (e) {
    failed += 1
    if (pulled === 0 && data.events.length === 0) {
      saveReviewData(data)
      refreshReviewUi()
      return { pulled, pushed, failed, usedServer: false }
    }
    if (e instanceof Error) {
      // 网络失败时保留本地投影；调用方会用 syncError 文案告知。
    }
  }

  saveReviewData(data)
  refreshReviewUi()
  return {
    pulled,
    pushed,
    failed,
    usedServer: pulled > 0 || data.events.some((e) => !e.synthetic),
  }
}

/* ------------------------------------------------------------------ 查询 */

export function queryReview(data: ReviewData, view: ReviewView, now = Date.now()): ReviewState[] {
  const includePartial = data.preferences.includePartialWrong
  const rows = [...projectReviewStates(data).values()]
  return rows
    .filter((s) => {
      switch (view) {
        case 'due':
          return s.status === 'active' && s.dueAt > 0 && s.dueAt <= now
        case 'weak':
          // 页签互斥：暂停题只出现在「不再复习」，已掌握题只出现在「已掌握」。
          return s.status === 'active' &&
            (s.lastOutcome === 'wrong' || (includePartial && s.lastOutcome === 'partial'))
        case 'mastered':
          return s.status === 'mastered'
        case 'suspended':
          return s.status === 'suspended'
        default:
          return false
      }
    })
    .sort((a, b) => {
      if (view === 'due') return a.dueAt - b.dueAt || b.updatedAt - a.updatedAt
      return b.updatedAt - a.updatedAt || a.questionGid.localeCompare(b.questionGid)
    })
}

export function favoriteQuestionGids(data: ReviewData): string[] {
  return [...data.favorites]
}

/**
 * 把动态题集（错题 / 收藏 / 交集）解析成可开考的题：
 * 按 gid 首次出现的顺序去重，停用题与不在当前组里的题计入 missing。
 * 顺序在开考时固化，之后新结果不会增删当次题集。
 */
export function collectReviewQuestions(
  questionGids: string[],
  sheets: Sheet[],
): { questions: Question[]; missing: number; order: string[] } {
  const seen = new Set<string>()
  const order: string[] = []
  const questions: Question[] = []
  let missing = 0
  for (const gid of questionGids) {
    if (!gid || seen.has(gid)) continue
    seen.add(gid)
    order.push(gid)
    let hit: Question | null = null
    for (const sheet of sheets) {
      hit = sheet.questions.find((q) => questionGidOf(q) === gid) ?? null
      if (hit) break
    }
    if (hit && !hit.disabled) questions.push(hit)
    else missing += 1
  }
  return { questions, missing, order }
}

/* ------------------------------------------------------------------ 收藏 / 偏好 */

export interface FavoriteQuestion {
  serverGid?: string
  id?: number
}

/** 收藏的身份：优先服务端 gid；局域网模式退回题目 id。两者都没有说明题还没落库。 */
export function questionGidOf(question: FavoriteQuestion): string {
  if (question.serverGid) return question.serverGid
  if (question.id) return `local:${question.id}`
  return ''
}

export function setFavorite(
  question: FavoriteQuestion,
  on: boolean,
  meta?: { stem?: string; type?: string; knowledge?: string; paperName?: string },
): boolean {
  return setFavoriteByGid(questionGidOf(question), on, meta)
}

/** 直接按 gid 收藏 / 取消：复习中心里列表已经是 gid，不必再伪造题目对象。 */
export function setFavoriteByGid(
  gid: string,
  on: boolean,
  meta?: { stem?: string; type?: string; knowledge?: string; paperName?: string },
): boolean {
  if (!gid) return false
  const data = loadReviewData()
  const has = data.favorites.includes(gid)
  if (on && !has) {
    data.favorites.push(gid)
    if (meta) {
      data.metas[gid] = {
        questionGid: gid,
        stem: (meta.stem ?? '').slice(0, META_STEM_MAX),
        type: meta.type ?? '',
        knowledge: meta.knowledge ?? '',
        paperName: meta.paperName ?? '',
        updatedAt: Date.now(),
      }
    }
  } else if (!on && has) {
    data.favorites = data.favorites.filter((g) => g !== gid)
  } else {
    return has === on
  }
  saveReviewData(data)
  refreshReviewUi()
  window.dispatchEvent(new CustomEvent('qbank:review-changed'))
  if (serverMode() && !gid.startsWith('local:') && !gid.startsWith('rec:')) {
    void pushFavorite(gid, on)
  }
  return true
}

/**
 * 清空全部收藏。先清本地再按 gid 逐个上行（服务端没有批量删除接口），
 * 返回清掉的条数；离线时本地已生效，下次同步以服务端列表为准。
 */
export function clearFavorites(): number {
  const data = loadReviewData()
  const gids = [...data.favorites]
  if (!gids.length) return 0
  data.favorites = []
  saveReviewData(data)
  refreshReviewUi()
  window.dispatchEvent(new CustomEvent('qbank:review-changed'))
  if (serverMode()) {
    gids.forEach((gid) => {
      if (!gid.startsWith('local:') && !gid.startsWith('rec:')) void pushFavorite(gid, false)
    })
  }
  return gids.length
}

/** 收藏也走服务端乐观锁；冲突时用服务端 rev 重试一次，失败留到下次打开复习页再拉。 */
async function pushFavorite(gid: string, on: boolean): Promise<void> {
  const baseRev = loadReviewData().favoriteRevs[gid] ?? 0
  const payload = { questionGid: gid, value: on }
  const send = (rev: number) => api.syncPush([{
    entity: 'favorite', gid, op: 'upsert', baseRev: rev, payload,
  }])
  try {
    let row = (await send(baseRev)).results[0]
    if (row?.status === 'conflict' && row.serverRev !== undefined) {
      row = (await send(row.serverRev)).results[0]
    }
    if (row && (row.status === 'applied' || row.status === 'merged')) {
      const data = loadReviewData()
      data.favoriteRevs[gid] = row.rev
      saveReviewData(data)
    }
  } catch {
    // 离线：本地已生效，下次同步会以服务端列表为准。
  }
}

export function isFavorite(question: FavoriteQuestion): boolean {
  const gid = questionGidOf(question)
  return !!gid && reviewUi.favoriteGids.includes(gid)
}

export function setIncludePartialWrong(on: boolean): void {
  const data = loadReviewData()
  data.preferences.includePartialWrong = on
  saveReviewData(data)
  refreshReviewUi()
  if (serverMode()) {
    void api.reviewPreferencesSave({ includePartialWrong: on ? 'true' : 'false' }).catch(() => {
      // 离线 / 未登录：本地已生效，下次打开复习中心会再拉取服务端偏好。
    })
  }
}

/* ------------------------------------------------------------------ 界面共享状态 */

/** 只放小状态：页签角标、收藏星标用它，重投影仍以 localStorage 为准。 */
export const reviewUi = reactive({
  favoriteGids: [] as string[],
  includePartialWrong: true,
  dueCount: 0,
  /** 记录页快捷入口指定的页签；复习面板挂载/切换时消费。 */
  requestedView: '' as ReviewView | '',
})

export function refreshReviewUi(): void {
  const data = loadReviewData()
  reviewUi.favoriteGids = [...data.favorites]
  reviewUi.includePartialWrong = data.preferences.includePartialWrong
  reviewUi.dueCount = queryReview(data, 'due').length
}

refreshReviewUi()

/** 供样式 / 调用方共用的天数格式化。 */
export function nextDueDays(dueAt: number, now = Date.now()): number {
  if (!dueAt) return 0
  return Math.max(1, Math.ceil((dueAt - now) / DAY_MS))
}
