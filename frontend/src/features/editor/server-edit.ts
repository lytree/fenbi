/**
 * Web 编辑器的「服务器模式」适配层。
 *
 * 手机端的局域网编辑器已下线，题库编辑统一走中心服务端：
 * - 读：服务器 `/v1/libraries|sets|papers` 映射成编辑器原来的数字 id 模型；
 * - 写：编辑器「发布」直接走 `/v1/sync/push`（组 / 卷 / 题 upsert，去掉的题软删）。
 *
 * 数字 id 用 gid 的稳定哈希生成，刷新页面不会变；真正的 gid / rev 在内存表里维护。
 */
import {
  idOfGid, loadServerSession, request, serverDedupe, serverDeleteSet, serverLibraries, serverPaper, serverPapers,
  serverRecord, serverRecords, serverReorderSets, serverSearch, serverSets, serverCatalogSnapshot,
} from '../../shared/api/server-api'
import type { ServerPaperSummary, ServerQuestion, ServerSession } from '../../shared/api/server-api'
import type { LessonScript } from '../lesson/lesson'
import type {
  PaperProfile, PaperSetInfo, PublishBase, Question, QuestionType, SetPaperInfo, Sheet, VersionInfo, WireSheet, WireQuestion,
} from '../../types'
import type {
  DedupeResponse, PaperResponse, PublishResponse, RecordDetail, RecordInfo, SearchParams, SearchResponse,
  SetsResponse,
} from '../../shared/api/api'

const DIFFICULTY_TEXT = ['', '易', '中', '难']

interface SetMeta {
  gid: string
  libraryGid: string
  /** 父套卷 gid；空串 = 顶层 */
  parentGid: string
  rev: number
  title: string
  source: string
  archived: boolean
}

const setMeta = new Map<number, SetMeta>()
const setGidById = new Map<number, string>()
const paperGidById = new Map<number, string>()
const paperRev = new Map<string, number>()
const questionRev = new Map<string, number>()
const questionGidById = new Map<number, string>()
const recordGidById = new Map<number, string>()

function session(): ServerSession {
  const s = loadServerSession()
  if (!s) throw new Error('还没有登录服务器：先点工具条「服务器」登录，再刷新这个页面')
  return s
}

function difficultyOf(value: string | number | undefined): number {
  if (typeof value === 'number') return value
  const text = (value ?? '').trim()
  if (text === '易') return 1
  if (text === '中') return 2
  if (text === '难') return 3
  const n = Number(text)
  return Number.isFinite(n) ? n : 0
}

function mapQuestion(q: ServerQuestion, enclosingPaperGid?:string): Question {
  const id = idOfGid(q.gid)
  questionGidById.set(id, q.gid)
  return {
    id,
    _uid: 0,
    _issues: null,
    type: q.type as QuestionType,
    subject: q.subject ?? '',
    material: q.material ?? '',
    images: '',
    stem: q.stem ?? '',
    options: (q.options ?? []).map((raw, index) => {
      // /v1 题库可能返回 ["A 文本", ...]，也可能返回 {key,text} / {k,t}。
      const o = raw as unknown as string | { key?: string; text?: string; k?: string; t?: string }
      const text = typeof o === 'string' ? o : (o.text ?? o.t ?? '')
      const key = typeof o === 'string' ? String.fromCharCode(65 + index) : (o.key ?? o.k ?? '')
      return { key: key || String.fromCharCode(65 + index), text }
    }),
    answer: q.answer ?? '',
    analysis: q.analysis ?? '',
    knowledge: q.knowledge ?? '',
    difficulty: DIFFICULTY_TEXT[q.difficulty] ?? '',
    region: q.region ?? '',
    source: q.source ?? '',
    year: q.year ?? '',
    score: q.score ?? 0,
    keywords: q.keywords ?? '',
    optionLayout: q.optionLayout ?? '',
    responseSpec: (q.responseJson ?? null) as never,
    gradingSpec: (q.gradingJson ?? null) as never,
    disabled: !!q.disabled,
    note: '',
    serverGid: q.gid,
    ...(Number.isSafeInteger(q.rev)&&q.rev>0&&(q.paperGid||enclosingPaperGid)&&(!q.paperGid||!enclosingPaperGid||q.paperGid===enclosingPaperGid)?{serverQuestionRev:q.rev,serverQuestionPaperGid:q.paperGid||enclosingPaperGid}:{}),
  } as Question
}

/** 离线包安装时复用同一套服务端题面映射，避免在线/离线题型解释不一致。 */
export function mapServerQuestion(q: ServerQuestion, enclosingPaperGid?:string): Question {
  return mapQuestion(q,enclosingPaperGid)
}

function mapPaperSummary(p: ServerPaperSummary): SetPaperInfo {
  return { id: idOfGid(p.gid), serverGid: p.gid, name: p.name, questionCount: p.questionCount,
    missingAnswers: p.missingAnswers, subjectiveCount: p.subjectiveCount, sourceKind: p.sourceKind,
    durationMin: p.durationMin, totalScore: p.totalScore, published: p.published }
}

/** 拉全部题库 → 组列表（编辑器左栏）。次序由服务端 sort_order 决定，跨设备 / 跨题库都一致。 */
export async function loadServerSets(): Promise<SetsResponse> {
  const s = session()
  // 一次拿全账号的组：按库逐个拼会把跨库的整体次序打乱（每库的 sort_order 都从 0 起）
  const catalog = await serverCatalogSnapshot(s)
  const sets = catalog?.sets ?? await serverSets(s)
  const out: PaperSetInfo[] = []
  let questionTotal = 0
  let paperTotal = 0
  for (const set of sets) {
    const papers = catalog ? catalog.papers.filter(p => p.setGid === set.gid) : await serverPapers(s, set.gid)
    const id = idOfGid(set.gid)
    papers.forEach((p) => {
      paperGidById.set(idOfGid(p.gid), p.gid)
      paperRev.set(p.gid, p.rev)
    })
    setMeta.set(id, {
      gid: set.gid,
      libraryGid: set.libraryGid,
      parentGid: set.parentGid ?? '',
      rev: set.rev,
      title: set.title,
      source: set.source,
      archived: set.archived,
    })
    setGidById.set(id, set.gid)
    questionTotal += set.questionCount
    paperTotal += papers.length
    out.push({
      id,
      serverGid: set.gid,
      title: set.title,
      source: set.source,
      paperCount: papers.length,
      questionCount: set.questionCount,
      missingAnswers: papers.reduce((n, p) => n + p.missingAnswers, 0),
      disabledQuestions: 0,
      editable: true,
      archived: set.archived,
      sortOrder: set.sortOrder,
      parentId: set.parentGid ? idOfGid(set.parentGid) : 0,
      papers: papers.map(mapPaperSummary),
    })
  }
  return { sets: out, questionTotal, paperTotal }
}

/**
 * 套卷层级与顺序写服务端：数字 id 换成 gid 后整串上传，服务端按同级重编号。
 * 还没发布到服务端的组没有 gid，跳过——它本来也只存在于这台编辑器的草稿里。
 */
export async function saveServerSetOrder(items: { id: number; parentId: number }[]): Promise<void> {
  const placements = items
    .map((item) => {
      const gid = setGidById.get(item.id)
      if (!gid) return null
      const parentGid = item.parentId ? setGidById.get(item.parentId) ?? '' : ''
      return { gid, parentGid }
    })
    .filter((item): item is { gid: string; parentGid: string } => item !== null)
  if (!placements.length) return
  await serverReorderSets(session(), placements)
}

export async function moveServerPaper(gid: string, baseRev: number, targetId: number) {
  const setGid = setGidById.get(targetId)
  if (!setGid) throw new Error('请刷新后重新选择分组')
  await request(session(), `/v1/papers/${encodeURIComponent(gid)}/set`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setGid, baseRev }),
  })
}

/** 打开一组：组里每份卷一个 sheet。 */
export async function loadServerPaper(setId: number): Promise<PaperResponse> {
  const s = session()
  const meta = setMeta.get(setId)
  const gid = meta?.gid ?? setGidById.get(setId)
  if (!gid) throw new Error('找不到这个题库组，刷新列表后再试')
  const summaries = await serverPapers(s, gid)
  const publishBase: PublishBase | undefined = meta
    ? { gid, rev: meta.rev, libraryGid: meta.libraryGid, papers: [] } : undefined
  const sheets: Sheet[] = []
  let questionCount = 0
  let missing = 0
  for (const summary of summaries) {
    const detail = await serverPaper(s, summary.gid)
    const published = detail.published ?? summary.published
    const download = detail.allowDownload ?? summary.allowDownload
    publishBase?.papers.push({
      gid: summary.gid, rev: detail.rev,
      publication: published === undefined || download === undefined ? undefined
        : !published ? 'draft' : download ? 'download' : 'locked',
      questions: detail.questions.map(q => ({ gid: q.gid, rev: q.rev })),
    })
    paperGidById.set(idOfGid(summary.gid), summary.gid)
    paperRev.set(summary.gid, detail.rev)
    for (const q of detail.questions) questionRev.set(q.gid, q.rev ?? 0)
    questionCount += detail.questions.filter((q) => !q.disabled).length
    missing += detail.questions.filter((q) => !q.disabled && q.type !== 'subjective' && !q.answer.trim()).length
    sheets.push({
      id: idOfGid(summary.gid),
      name: detail.name,
      profile: detail.profile as PaperProfile,
      configJson: detail.configJson as never,
      sourceKind: detail.sourceKind,
      examYear: detail.examYear,
      examRegion: detail.examRegion,
      contentRev: detail.contentRev,
      durationMin: detail.durationMin,
      totalScore: detail.totalScore,
      questions: detail.questions.map(q=>mapQuestion(q,detail.gid)),
      serverGid: summary.gid,
    } as Sheet)
  }
  return { id: setId, title: meta?.title ?? '', sheets, questionCount, missingAnswers: missing, publishBase }
}

/**
 * 删一整组：服务端直接删，不再回手机上等确认。
 *
 * 组里的卷、题一起删；练习记录保留（记录里有题面快照，删题之后成绩仍能回看）。
 */
export async function deleteServerSet(
  setId: number,
): Promise<{ ok: boolean; title: string; deletedPapers: number; deletedQuestions: number }> {
  const s = session()
  const meta = setMeta.get(setId)
  const gid = meta?.gid ?? setGidById.get(setId)
  if (!gid) throw new Error('找不到这个题库组，刷新列表后再试')
  const r = await serverDeleteSet(s, gid)
  setMeta.delete(setId)
  setGidById.delete(setId)
  return { ok: r.ok, title: r.title || meta?.title || '', deletedPapers: r.deletedPapers, deletedQuestions: r.deletedQuestions }
}

/** 归档 / 恢复一组。 */
export async function setServerArchived(setId: number, archived: boolean): Promise<{ ok: boolean; setId: number; title: string; archived: boolean }> {
  const s = session()
  const meta = setMeta.get(setId)
  if (!meta) throw new Error('找不到这个题库组，刷新列表后再试')
  await push(s, [{
    entity: 'set',
    gid: meta.gid,
    baseRev: meta.rev,
    payload: { libraryGid: meta.libraryGid, title: meta.title, source: meta.source, archived },
  }])
  meta.rev += 1
  meta.archived = archived
  return { ok: true, setId, title: meta.title, archived }
}

interface PushItem {
  entity: 'set' | 'paper' | 'question' | 'note' | 'record' | 'record_answer'
  gid: string
  baseRev: number
  op?: 'upsert' | 'disable' | 'enable'
  payload: Record<string, unknown>
  clientUpdatedAt?: number
}

/** 写一道题的笔记：按题目 gid 合并，冲突取较新。 */
export async function saveServerNote(questionId: number, note: string): Promise<{ ok: boolean; note: string }> {
  const gid = questionGidById.get(questionId)
  if (!gid) throw new Error('这道题还没有发布到服务器，先发布题目再写笔记')
  await push(session(), [{
    entity: 'note',
    gid,
    baseRev: 0,
    clientUpdatedAt: Date.now(),
    payload: { text: note },
  }])
  return { ok: true, note }
}

export async function listServerPaperVersions(paperGid: string, limit = 20): Promise<{ versions: VersionInfo[] }> {
  const query = limit > 0 ? `?limit=${encodeURIComponent(String(limit))}` : ''
  return request<{ versions: VersionInfo[] }>(session(), `/v1/papers/${encodeURIComponent(paperGid)}/versions${query}`)
}

export async function createServerPaperVersion(paperGid: string): Promise<{ ok: boolean; version: VersionInfo | null }> {
  return request<{ ok: boolean; version: VersionInfo | null }>(
    session(),
    `/v1/papers/${encodeURIComponent(paperGid)}/versions`,
    {
      method: 'POST',
      headers: { 'x-qbank-device': 'web' },
    },
  )
}

export async function restoreServerPaperVersion(paperGid: string, versionId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    session(),
    `/v1/papers/${encodeURIComponent(paperGid)}/versions/${encodeURIComponent(versionId)}/restore`,
    {
      method: 'POST',
      headers: { 'x-qbank-device': 'web' },
    },
  )
}

export async function deleteServerPaperVersion(paperGid: string, versionId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    session(),
    `/v1/papers/${encodeURIComponent(paperGid)}/versions/${encodeURIComponent(versionId)}`,
    { method: 'DELETE' },
  )
}

async function requestJson<T>(s: ServerSession, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${s.baseUrl}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${s.token}`,
      ...(init?.headers ?? {}),
    },
  })
  const text = await res.text()
  let body: any = null
  try { body = text ? JSON.parse(text) : null } catch { body = null }
  if (!res.ok) throw new Error(body?.error?.message || `服务端返回 ${res.status}`)
  return body as T
}

/* ---------------------------------------------------------------- 人工讲解 */

/** 读取某题在服务端保存的讲解脚本。 */
export async function loadServerLessonScript(questionId: number): Promise<{
  script: (LessonScript & {
    currentContentVersion?: string
    invalidOptionReferences?: string[]
  }) | null
  currentContentVersion?: string
  invalidOptionReferences?: string[]
}> {
  const gid = questionGidById.get(questionId)
  if (!gid) return { script: null }
  const data = await requestJson<any>(session(), `/v1/lessons/${encodeURIComponent(gid)}`)
  return {
    script: (data?.script ?? data?.saved ?? null) as (LessonScript & {
      currentContentVersion?: string
      invalidOptionReferences?: string[]
    }) | null,
    currentContentVersion: data?.currentContentVersion ?? data?.script?.currentContentVersion,
    invalidOptionReferences: data?.invalidOptionRefs ?? [],
  }
}

/** 保存讲解脚本；服务端按当前题目重新校验 contentVersion。 */
export async function saveServerLessonScript(
  questionId: number,
  script: LessonScript,
): Promise<{ ok: boolean; script: LessonScript }> {
  const gid = questionGidById.get(questionId)
  if (!gid) throw new Error('这道题还没有发布到服务器，先发布题目再保存讲解')
  await requestJson(session(), `/v1/lessons/${encodeURIComponent(gid)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ script }),
  })
  return { ok: true, script }
}

/** 按题目 gid 读讲解脚本（记录详情里没有数字 id 映射时用）。 */
export async function loadServerLessonScriptByGid(questionGid: string): Promise<{
  script: (LessonScript & {
    currentContentVersion?: string
    invalidOptionReferences?: string[]
  }) | null
  currentContentVersion?: string
  invalidOptionReferences?: string[]
}> {
  if (!questionGid) return { script: null }
  const data = await requestJson<any>(session(), `/v1/lessons/${encodeURIComponent(questionGid)}`)
  return {
    script: (data?.script ?? data?.saved ?? null) as (LessonScript & {
      currentContentVersion?: string
      invalidOptionReferences?: string[]
    }) | null,
    currentContentVersion: data?.currentContentVersion ?? data?.script?.currentContentVersion,
    invalidOptionReferences: data?.invalidOptionRefs ?? [],
  }
}

export interface ServerRecordInput {
  paperGid: string
  paperName: string
  name: string
  mode: string
  status: string
  scope: string
  startedAt: number
  submittedAt: number
  durationSec: number
  score: number
  fullScore: number
  correctRate: number
  markedJson: string
  /** 会话头：与 Android 共用 clientSessionId / 设置 / 题序快照。 */
  session?: {
    clientSessionId: string
    sessionMode: string
    sourceType: string
    preset: string
    settingsJson: string
    selectionJson: string
    /** /v1 会话合同：schemaVersion=1，settings 必须是对象。 */
    schemaVersion?: number
    settings?: Record<string, unknown>
    selection?: { questionGids: string[] }
    contentFingerprint?: string
    paperKindSnapshot?: string
    profileSnapshot?: string
    lastPosition?: number
    lastSavedAt?: number
  }
}

export interface ServerRecordAnswerInput {
  questionGid: string
  position: number
  userAnswer: string
  earned: number
  full: number
  correct: boolean
  partial: boolean
  pending: boolean
  pendingReview: boolean
  reviewStatus: string
}

/**
 * 把一次 Web 练习写成服务端记录。
 *
 * 记录走 `/v1/sync/push` 的 record / record_answer 实体，和 Android 上行同一条链路：
 * 记录首次写入 baseRev=0，之后不可变（评分修订才递增 rev）。
 */
export async function saveServerRecord(
  record: ServerRecordInput,
  answers: ServerRecordAnswerInput[],
  opts: { recordGid?: string; baseRev?: number } = {},
): Promise<{ recordGid: string; rev: number; conflictRev?: number }> {
  const recordGid = opts.recordGid || uuid()
  const baseRev = opts.baseRev ?? 0
  const items: PushItem[] = [{
    entity: 'record',
    gid: recordGid,
    baseRev,
    payload: { ...record },
  }]
  for (const answer of answers) {
    items.push({
      entity: 'record_answer',
      gid: answer.questionGid,
      baseRev: 0,
      payload: { ...answer, recordGid },
    })
  }
  const body = await push(session(), items, true)
  const results = body?.results ?? []
  // SyncPush 的结果只有 index/status/rev；record 固定放在 items[0]。
  const rec = results.find((r: any) =>
    r.index === 0 && (r.status === 'applied' || r.status === 'merged'))
  const conflict = results.find((r: any) => r.index === 0 && r.status === 'conflict')
  if (conflict) return { recordGid, rev: baseRev, conflictRev: Number(conflict.serverRev ?? 0) }
  return { recordGid, rev: Number(rec?.rev ?? baseRev + 1) }
}

async function push(s: ServerSession, items: PushItem[], allowResultConflict = false): Promise<any> {
  if (!items.length) return null
  const res = await fetch(`${s.baseUrl}/v1/sync/push`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${s.token}`,
    },
    body: JSON.stringify({ items }),
  })
  const text = await res.text()
  let body: any = null
  try { body = text ? JSON.parse(text) : null } catch { body = null }
  if (!res.ok) {
    throw new Error(body?.error?.message || `发布失败（${res.status}）`)
  }
  const bad = (body?.results ?? []).find((r: any) =>
    r.status !== 'applied' && r.status !== 'merged'
    && !(allowResultConflict && r.index === 0 && r.status === 'conflict'))
  if (bad) {
    const why = bad.error?.message || (bad.status === 'conflict' ? '服务端内容已被别人改过，刷新后再发' : '服务端拒绝了这次发布')
    throw new Error(why)
  }
  return body
}

function uuid(): string {
  const c = (globalThis as any).crypto
  if (c?.randomUUID) return c.randomUUID()
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function assertUnchanged(
  before: { gid: string; rev: number }[], now: { gid: string; rev: number }[], label: string,
) {
  const revisions = new Map(before.map(x => [x.gid, x.rev]))
  if (before.length !== now.length || now.some(x => !revisions.has(x.gid) || revisions.get(x.gid) !== x.rev)) {
    throw new Error(`${label}已在服务器变更，发布已停止。本地修改仍在，请先备份草稿再重新打开核对。`)
  }
}

/**
 * 发布：把编辑器里的组 / 卷 / 题写回服务端。
 *
 * 同名组已存在且没勾「覆盖」时抛出带「确认覆盖」的错误，交给 store 弹确认框；
 * 去掉的题只发 disable，不删数据。
 */
export async function publishServer(
  title: string,
  replace: boolean,
  sheets: WireSheet[],
  parentId = 0,
  base?: PublishBase,
): Promise<PublishResponse> {
  const s = session()
  const libraries = await serverLibraries(s)
  let library = base ? libraries.find(l => l.gid === base.libraryGid) : libraries[0]
  if (base && !library) throw new Error('原题库不可用，请检查登录账号')
  if (!library) {
    const created = await fetch(`${s.baseUrl}/v1/libraries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${s.token}` },
      body: JSON.stringify({ name: '默认题库' }),
    }).then(async (r) => {
      if (!r.ok) throw new Error(`新建题库失败（${r.status}）`)
      return r.json()
    })
    library = { gid: created.gid, name: created.name, setCount: 0, paperCount: 0, questionCount: 0, updatedAt: created.updatedAt }
  }

  // 同名组：只在「同一层级」里认同名，子套卷可以放心在不同父套卷下复用标题。
  // 存在但没确认覆盖就抛回给 store。
  const sets = await serverSets(s, library.gid)
  const wantedParentGid = parentId > 0 ? setGidById.get(parentId) ?? '' : ''
  const sameName = sets.find((x) => x.title === title && (x.parentGid ?? '') === wantedParentGid)
  const existingSet = base ? sets.find(x => x.gid === base.gid) : sameName
  if (base) {
    assertUnchanged([base], existingSet ? [existingSet] : [], '题库组')
    if (sameName && sameName.gid !== base.gid) throw new Error('当前层级已有另一同名组，请修改组名')
  }
  if (existingSet && !replace) {
    throw new Error('同一层级下已经有同名的一组，确认覆盖吗？')
  }

  const items: PushItem[] = []
  const setGid = existingSet?.gid ?? uuid()
  const setRev = existingSet?.rev ?? 0
  // 已存在的组保持原父级；新建的组按编辑器里的「新建子套卷」挂到父级下。
  const parentGid = existingSet?.parentGid ?? wantedParentGid
  const archived = existingSet?.archived ?? false
  const updateSet = !existingSet || existingSet.title !== title
  if (updateSet) items.push({
    entity: 'set',
    gid: setGid,
    baseRev: setRev,
    payload: { libraryGid: library.gid, parentGid, title, source: existingSet?.source ?? '', archived },
  })

  const existingPapers = existingSet ? await serverPapers(s, setGid) : []
  if (base) assertUnchanged(base.papers, existingPapers, '试卷列表')
  // 即使本地已移除整卷，也要检查卷内是否出现了别人的新题。
  const checked = new Map<string, Awaited<ReturnType<typeof serverPaper>>>()
  for (const original of base?.papers ?? []) {
    const remote = await serverPaper(s, original.gid)
    assertUnchanged([original], [remote], remote.name)
    assertUnchanged(original.questions, remote.questions, `「${remote.name}」中的题目`)
    checked.set(original.gid, remote)
  }
  const keptPaperGids = new Set<string>()
  const samePaperOrder = sheets.every((sheet, i) => sheet.serverGid && sheet.serverGid === existingPapers[i]?.gid)
  let questionCount = 0
  let disabledQuestions = 0

  for (const [sortOrder, sheet] of sheets.entries()) {
    const byGid = existingPapers.find((p) => p.gid === (sheet.serverGid as string | undefined))
    const byName = existingPapers.find((p) => p.name === sheet.name)
    const existing = byGid ?? (base ? undefined : byName)
    const paperGid = existing?.gid ?? uuid()
    keptPaperGids.add(paperGid)
    const detail = existing ? checked.get(paperGid) ?? await serverPaper(s, paperGid) : null
    const paperBaseRev = detail?.rev ?? 0
    const knownQuestions = new Map((detail?.questions ?? []).map((q, index) => [q.gid, { q, index }]))

    function paperPayload(sheet: WireSheet | NonNullable<typeof detail>, sortOrder: number) {
      return {
        setGid,
        sortOrder,
        name: sheet.name,
        durationMin: (sheet as any).durationMin ?? 0,
        totalScore: (sheet as any).totalScore ?? 0,
        profile: typeof sheet.profile === 'string' ? sheet.profile : 'GENERAL',
        configJson: sheet.configJson ?? ('config' in sheet ? sheet.config : null) ?? {},
        sourceKind: typeof sheet.sourceKind === 'string' ? sheet.sourceKind : 'other',
        examYear: typeof sheet.examYear === 'string' ? sheet.examYear : '',
        examRegion: typeof sheet.examRegion === 'string' ? sheet.examRegion : '',
      }
    }
    const oldOrder = existing?.sortOrder ?? detail?.sortOrder ?? (existing ? existingPapers.indexOf(existing) : sortOrder)
    const paper = paperPayload(sheet, samePaperOrder ? oldOrder : sortOrder)
    let paperChanged = !detail || !!detail.disabled || JSON.stringify(paper) !== JSON.stringify(
      paperPayload(detail, oldOrder),
    )
    const questionItems: PushItem[] = []

    function questionPayload(q: WireQuestion | Question, index: number) {
      return {
        paperGid,
        position: index,
        type: q.type,
        stem: q.stem,
        material: q.material,
        options: q.options,
        answer: q.answer,
        analysis: q.analysis,
        knowledge: q.knowledge,
        difficulty: difficultyOf(q.difficulty),
        region: q.region,
        source: q.source,
        year: q.year,
        score: Number(q.score) || 0,
        keywords: q.keywords,
        optionLayout: q.optionLayout ?? '',
        responseJson: (q as any).responseSpec ?? (q as any).responseJson ?? null,
        gradingJson: (q as any).gradingSpec ?? (q as any).gradingJson ?? null,
        disabled: q.disabled === true,
      }
    }
    const seen = new Set<string>()
    // 停用题可能留下序号空缺，卷面顺序没变时保留原序号。
    const sameQuestionOrder = sheet.questions.every((q, i) => q.serverGid && q.serverGid === detail?.questions[i]?.gid)
    sheet.questions.forEach((q, index) => {
      const gid = (q.serverGid as string | undefined) ?? uuid()
      seen.add(gid)
      const entry = knownQuestions.get(gid)
      const known = entry?.q
      const payload = questionPayload(q, sameQuestionOrder ? known?.position ?? index : index)
      if (q.disabled !== true) questionCount += 1
      else disabledQuestions += 1
      if (!paperChanged && (!entry || JSON.stringify(payload) !== JSON.stringify(
        questionPayload(mapQuestion(entry.q), entry.q.position ?? entry.index),
      ))) paperChanged = true
      questionItems.push({
        entity: 'question',
        gid,
        baseRev: known?.rev ?? 0,
        payload,
      })
      if (known) questionRev.set(gid, known.rev)
    })

    // 卷面上已经去掉的题：软删，保留历史记录
    for (const old of detail?.questions ?? []) {
      if (seen.has(old.gid) || old.disabled) continue
      paperChanged = true
      questionItems.push({ entity: 'question', gid: old.gid, baseRev: old.rev, op: 'disable', payload: {} })
      disabledQuestions += 1
    }
    // 同步协议分别处理卷和题，按整卷决定是否加入本次发布。
    if (paperChanged) {
      items.push({ entity: 'paper', gid: paperGid, baseRev: paperBaseRev, payload: paper })
      for (const item of questionItems) items.push(item)
    }
  }

  // 编辑器里删掉的卷：软删
  for (const old of existingPapers) {
    if (keptPaperGids.has(old.gid)) continue
    items.push({
      entity: 'paper',
      gid: old.gid,
      baseRev: old.rev,
      op: 'disable',
      payload: {},
    })
  }

  if (items.length) await push(s, items)

  // 发布后刷新内存里的 gid / rev 表，下次打开稳定命中
  setMeta.set(idOfGid(setGid), {
    gid: setGid,
    libraryGid: library.gid,
    parentGid,
    rev: updateSet ? setRev + 1 : setRev,
    title,
    source: existingSet?.source ?? '',
    archived,
  })
  setGidById.set(idOfGid(setGid), setGid)
  await loadServerSets()

  return {
    ok: true,
    setId: idOfGid(setGid),
    title,
    questionCount,
    disabledQuestions,
    replaced: !!existingSet,
    version: null,
    papers: sheets.map((sh) => ({
      name: sh.name,
      questionCount: sh.questions.filter((q) => q.disabled !== true).length,
    })),
  }
}

/* ---------------------------------------------------------------- 检索 / 查重 / 记录 */

/** 全库检索：把编辑器里的数字 id 换回服务端 gid，再把结果映射回数字 id。 */
export async function serverSearchMapped(params: SearchParams): Promise<SearchResponse> {
  const s = session()
  const qs = new URLSearchParams()
  if (params.q) qs.set('q', params.q)
  if (params.type && params.type !== 'all') qs.set('type', params.type)
  if (params.profile && params.profile !== 'all') qs.set('profile', params.profile)
  if (params.subject) qs.set('subject', params.subject)
  if (params.difficulty !== undefined && params.difficulty > 0) qs.set('difficulty', String(params.difficulty))
  if (params.missing && params.missing !== 'all') qs.set('missing', params.missing)
  if (params.includeDisabled) qs.set('includeDisabled', '1')
  if (params.setId && params.setId > 0) {
    const gid = setGidById.get(params.setId)
    if (gid) qs.set('setId', gid)
  }
  if (params.paperId && params.paperId > 0) {
    const gid = paperGidById.get(params.paperId)
    if (gid) qs.set('paperId', gid)
  }
  if (params.offset) qs.set('offset', String(params.offset))
  if (params.limit) qs.set('limit', String(params.limit))

  const data = await serverSearch(s, qs)
  return {
    total: data.total,
    offset: params.offset ?? 0,
    limit: params.limit ?? 50,
    hits: data.items.map((item) => ({
      id: idOfGid(item.questionGid),
      uid: item.questionGid,
      type: item.type,
      subject: item.subject,
      difficulty: item.difficulty,
      stem: item.stem,
      snippet: item.snippet,
      hasAnswer: item.hasAnswer,
      hasAnalysis: item.hasAnalysis,
      disabled: item.disabled,
      paperId: idOfGid(item.paperGid),
      paperName: item.paperName,
      setId: idOfGid(item.setGid),
      setTitle: item.setTitle,
      position: item.position,
    })),
  }
}

/** 查重：范围用编辑器数字 id 表达，服务端按 gid 扫描。 */
export async function serverDedupeMapped(opts: {
  paperId?: number
  setId?: number
  threshold?: number
  includeDisabled?: boolean
} = {}): Promise<DedupeResponse> {
  const s = session()
  const qs = new URLSearchParams()
  if (opts.paperId && opts.paperId > 0) {
    const gid = paperGidById.get(opts.paperId)
    if (gid) qs.set('paperGid', gid)
  } else if (opts.setId && opts.setId > 0) {
    const gid = setGidById.get(opts.setId)
    if (gid) qs.set('setId', gid)
  }
  qs.set('threshold', String(opts.threshold ?? 0.82))
  if (opts.includeDisabled) qs.set('includeDisabled', '1')

  const data = await serverDedupe(s, qs)
  return {
    scanned: data.scanned,
    threshold: data.threshold,
    groups: data.groups.map((group) => ({
      similarity: group.similarity,
      items: group.items.map((item) => ({
        questionId: idOfGid(item.questionGid),
        stem: item.stem,
        paperId: idOfGid(item.paperGid),
        paperName: item.paperName,
        position: item.position,
      })),
    })),
  }
}

/** 记录列表：只读，记录里保存 gid ↔ 数字 id 以便打开明细。 */
export async function serverRecordList(): Promise<{ records: RecordInfo[]; total: number }> {
  const s = session()
  const data = await serverRecords(s)
  const records = data.records.map((r) => {
    const id = idOfGid(r.gid)
    recordGidById.set(id, r.gid)
    return {
      id,
      paperId: idOfGid(r.paperGid),
      name: r.name,
      paperName: r.paperName,
      mode: r.mode,
      status: r.status,
      startedAt: r.startedAt,
      submittedAt: r.submittedAt,
      durationSec: r.durationSec,
      total: r.total,
      answered: r.answered,
      correct: r.correct,
      partial: r.partial,
      score: r.score,
      fullScore: r.fullScore,
      pendingReview: r.pendingReviewCount,
      pendingAnswer: r.pendingAnswerCount,
    }
  })
  return { records, total: data.total }
}

/** 一条记录的逐题明细。 */
export async function serverRecordDetail(id: number): Promise<RecordDetail> {
  const gid = recordGidById.get(id)
  if (!gid) throw new Error('找不到这条记录，回到列表刷新后再试')
  const s = session()
  const detail = await serverRecord(s, gid)
  const answers = detail.answers.map((a) => ({
    id: idOfGid(a.questionGid),
    gid: a.questionGid,
    no: a.position + 1,
    type: a.type,
    stem: a.stem,
    material: a.material,
    options: (a.options ?? []).map((o) => ({
      key: o.key ?? o.k ?? '',
      text: o.text ?? o.t ?? '',
    })),
    answer: a.answer,
    analysis: a.analysis,
    knowledge: a.knowledge,
    note: a.note,
    userAnswer: a.userAnswer,
    correct: a.correct,
    partial: a.partial,
    pending: a.pending,
    pendingReview: a.pendingReview,
    rev: a.rev,
    earned: a.earned,
    full: a.full,
    comment: a.comment,
    gradingSource: a.gradingSource,
    gradingVersion: a.gradingVersion,
    gradedAt: a.gradedAt,
    answerStateJson: a.answerStateJson,
    snapshot: a.snapshot,
  }))
  return {
    id,
    gid: detail.gid,
    paperGid: detail.paperGid,
    clientSessionId: detail.clientSessionId,
    submissionId: detail.submissionId,
    contentFingerprint: detail.contentFingerprint,
    markedJson: detail.markedJson,
    gradingStatus: detail.gradingStatus,
    paperId: idOfGid(detail.paperGid),
    name: detail.name,
    paperName: detail.paperName,
    mode: detail.mode,
    status: detail.status,
    startedAt: detail.startedAt,
    submittedAt: detail.submittedAt,
    durationSec: detail.durationSec,
    total: answers.length,
    answered: answers.filter((a) => a.userAnswer.trim().length > 0).length,
    correct: answers.filter((a) => a.correct).length,
    partial: answers.filter((a) => a.partial).length,
    score: detail.score,
    fullScore: detail.fullScore,
    answers,
  }
}
