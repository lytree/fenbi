/**
 * 中心服务端（docs/20 P3）只读客户端。
 *
 * 与手机局域网接口分开：这里直接用绝对地址 + Bearer 令牌，
 * 只做题库 / 组 / 卷 / 题浏览，不参与编辑与发布。
 */

import { clientEnd } from '../core/platform'
import type {
  LibraryCatalog, LibrarySaveResult, MindMapCatalog, MindMapSaveResult,
  ReciteCatalog, ReciteSaveResult, ReciteSubjectInfo, WordItem, WordsResponse,
} from '../../types'

export interface ServerSession {
  baseUrl: string
  identifier: string
  accountId?: string
  localSpaceId?: string
  unverifiedStudyId?: string
  token: string
  expiresAt: number
}

export interface ServerLibrary {
  gid: string
  name: string
  setCount: number
  paperCount: number
  questionCount: number
  updatedAt: number
}

export interface ServerSet {
  gid: string
  libraryGid: string
  /** 父套卷 gid；空串 = 顶层 */
  parentGid?: string
  title: string
  source: string
  archived: boolean
  /** 列表次序：越小越靠前；没排过是 0，同值按 updatedAt 倒序 */
  sortOrder?: number
  rev: number
  updatedAt: number
  paperCount: number
  questionCount: number
}

export function contentPrefix(): string {
  return clientEnd.value ? '/v1' : '/v1/editor'
}

export interface ServerPaperSummary {
  subjectiveCount?: number
  disabled?: boolean
  sortOrder?: number
  published?: boolean
  allowDownload?: boolean
  gid: string
  setGid: string
  name: string
  profile: string
  /** 来源卷种：real / mock / section / exercise / other。 */
  sourceKind?: string
  examYear?: string
  examRegion?: string
  contentRev?: number
  durationMin: number
  totalScore: number
  rev: number
  questionCount: number
  missingAnswers: number
}

export interface ServerQuestion {
  gid: string
  paperGid?: string
  position: number
  type: string
  stem: string
  material: string
  options: ({ key?: string; text?: string; k?: string; t?: string } | string)[]
  answer: string
  analysis: string
  knowledge: string
  difficulty: number
  region?: string
  subject: string
  source?: string
  year?: string
  score?: number
  keywords?: string
  optionLayout?: string
  responseJson: unknown
  gradingJson: unknown
  disabled: boolean
  rev: number
  updatedAt?: number
}

export interface ServerPaper extends ServerPaperSummary {
  description: string
  mode?: string
  configJson?: string
  rev: number
  questions: ServerQuestion[]
}

/* -------------------------------------------------------- 试卷完整度 / 单题保存 */

export interface CompletenessIssue {
  code?: string
  field?: string
  message?: string
  severity?: string
}

export interface CompletenessItem {
  questionGid: string
  position: number
  type: string
  contentComplete: boolean
  answerReady: boolean
  autoGradable: boolean
  analysisMissing: boolean
  rubricMissing: boolean
  scoreValid: boolean
  scoreManual?: boolean
  typeManual?: boolean
  issues: CompletenessIssue[]
}

export interface PaperCompleteness {
  paperGid: string
  total: number
  contentComplete: number
  answerReady: number
  autoGradable: number
  analysisMissing: number
  rubricMissing: number
  errors: number
  warnings: number
  items: CompletenessItem[]
}

export interface QuestionSaveResult {
  gid: string
  rev: number
  updatedAt?: number
}

/** PUT /v1/questions/{gid}：整题覆盖写，payload 必须带齐原题字段和最新 rev。 */
export async function serverSaveQuestion(
  session: ServerSession,
  gid: string,
  baseRev: number,
  payload: Record<string, unknown>,
): Promise<QuestionSaveResult> {
  return request<QuestionSaveResult>(session, `/v1/questions/${encodeURIComponent(gid)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ baseRev, payload }),
  })
}

export interface QuestionBatchResult {
  paperGid: string
  batchId: string | null
  updated: { gid: string; rev: number; updatedAt: number }[]
  skipped: string[]
  totalScore: number
}
export interface QuestionBatchHistory {
  batchId: string
  action: 'set_score' | 'set_type'
  valueText: string
  createdAt: number
  undoneAt: number
}
export async function serverBatchQuestions(
  session: ServerSession,
  paperGid: string,
  input: { action: 'set_score' | 'set_type'; score?: number; type?: string; overrideManual?: boolean; questions: { gid: string; baseRev: number }[] },
): Promise<QuestionBatchResult> {
  return request(session, `/v1/papers/${encodeURIComponent(paperGid)}/questions/batch`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
}
export async function serverPreviewQuestionBatch(
  session: ServerSession,
  paperGid: string,
  input: { action: 'set_score' | 'set_type'; score?: number; type?: string; overrideManual?: boolean; questions: { gid: string; baseRev: number }[] },
): Promise<QuestionBatchResult> {
  return request(session, `/v1/papers/${encodeURIComponent(paperGid)}/questions/batch/preview`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  })
}
export async function serverQuestionBatchHistory(session: ServerSession, paperGid: string): Promise<{ batches: QuestionBatchHistory[] }> {
  return request(session, `/v1/papers/${encodeURIComponent(paperGid)}/questions/batch/history`)
}
export async function serverUndoQuestionBatch(session: ServerSession, paperGid: string, batchId: string): Promise<QuestionBatchResult> {
  return request(session, `/v1/papers/${encodeURIComponent(paperGid)}/questions/batch/${encodeURIComponent(batchId)}/undo`, {
    method: 'POST',
  })
}
export async function serverPaperCompleteness(
  session: ServerSession,
  paperGid: string,
): Promise<PaperCompleteness> {
  return request<PaperCompleteness>(
    session,
    `/v1/papers/${encodeURIComponent(paperGid)}/completeness`,
  )
}

/* ---------------------------------------------------------------- 试卷导入 */

export type ImportDuplicateStrategy = 'ask' | 'skip' | 'new' | 'overwrite'
export type ImportDuplicateAction = 'new' | 'skip' | 'overwrite' | 'needs_choice'

export interface ImportIssueDto {
  tempId?: string | null
  level?: string
  severity?: string
  code?: string
  field?: string
  message?: string
}

export interface ImportCommitResultDto {
  tempId?: string
  questionGid?: string
  action?: string
  position?: number
  issues?: ImportIssueDto[]
}

export interface ImportCommitResponse {
  importId: string
  status: string
  confirmedAt?: number
  targetPaperGid?: string
  results?: ImportCommitResultDto[]
}

export interface ImportCandidateQuestionDto {
  cloze?: boolean
  tempId?: string
  type?: string
  stem?: string
  material?: string
  options?: ({ key?: string; text?: string } | string)[] | string
  answer?: string
  analysis?: string
  knowledge?: string
  difficulty?: string | number
  region?: string
  subject?: string
  source?: string
  year?: string
  score?: string | number
  keywords?: string
}

export interface ImportCandidateDto {
  strategy?: string
  score?: number
  questionCount?: number
  issues?: number
  questions?: ImportCandidateQuestionDto[]
}

export interface ImportDetailResponse {
  importId: string
  status: string
  fileName: string
  error?: string | null
  createdAt?: number
  updatedAt?: number
  candidates?: ImportCandidateDto[]
  issues?: ImportIssueDto[]
}

export interface ImportUploadResponse {
  importId: string
  status: string
  fileName: string
  error?: string | null
  candidateCount?: number
  issueCount?: number
}

export interface ImportDuplicateMatch {
  tempId: string
  duplicateOf: string
  baseRev: number
  position?: number
  stem?: string
}

export interface ImportCommitQuestion extends Record<string, unknown> {
  tempId: string
  selected: boolean
  action?: ImportDuplicateAction | 'skip'
  duplicateOf?: string
  baseRev?: number
}

export interface ImportCommitPayload {
  target: { paperGid: string } | { paperName: string }
  duplicateStrategy: ImportDuplicateStrategy
  questions: ImportCommitQuestion[]
}

/** 中心服务端的媒体文件（图片 / 音频 / 视频）。 */
export interface ServerMedia {
  id: string
  name: string
  contentType: string
  kind: string
  bytes: number
  sha256: string
  /** 服务端相对地址，如 /v1/files/<id> */
  url: string
  createdAt: number
}

/** 稳定数字 id：同一 gid 每次算出来一样，方便草稿 / 打开记录跨刷新复用。 */
export function idOfGid(gid: string): number {
  let h = 2166136261
  for (let i = 0; i < gid.length; i += 1) {
    h ^= gid.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return ((h >>> 0) % 1_000_000_000) + 1
}

let serviceOrigin:string|undefined
export function bindCurrentService(){
  serviceOrigin=window.location.origin
}

const SESSION_KEY = 'qbank-server-session'

export function normalizeBaseUrl(raw: string): string {
  const text = raw.trim().replace(/\/+$/, '')
  if (!text) return ''
  const withScheme = /^https?:\/\//i.test(text) ? text : `http://${text}`
  try {
    const url = new URL(withScheme)
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return ''
  }
}

export function loadServerSession(): ServerSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const session = JSON.parse(raw) as ServerSession
    if (!session?.baseUrl || !session?.token) return null
    if (serviceOrigin && session.baseUrl !== serviceOrigin) return null
    if (session.expiresAt && session.expiresAt < Date.now()) return null
    return session
  } catch {
    return null
  }
}

export function saveServerSession(session: ServerSession): void {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
  } catch {
    // 隐私模式下 localStorage 可能不可写；本次会话照样能用
  }
}

export function clearServerSession(): void {
  try {
    localStorage.removeItem(SESSION_KEY)
  } catch {
    // ignore
  }
}

export class ServerRequestError extends Error {
  status: number
  code?: string
  details?: { results?: ImportCommitResultDto[] } & Record<string, unknown>

  constructor(message: string, status: number, code?: string, details?: unknown) {
    super(message)
    this.name = 'ServerRequestError'
    this.status = status
    this.code = code
    this.details = details && typeof details === 'object'
      ? details as ServerRequestError['details']
      : undefined
  }
}

export async function request<T>(session: ServerSession, path: string, init?: RequestInit): Promise<T> {
  if((serviceOrigin && session.baseUrl!==serviceOrigin) || !path.startsWith("/"))throw new Error("仅允许访问当前服务")
  let recoveryComplete:((body:unknown,httpStatus?:number)=>void)|undefined
  if(session.accountId&&init?.method?.toUpperCase()==='POST'&&path.startsWith('/v1/study/exports/')&&path.endsWith('/cancel')){
    const recovery=await import('../../features/learning/study-recovery')
    if(recovery.recoveryWitness(session))await recovery.assertStudyRecovery(session)
  }
  if(session.accountId&&init?.method?.toUpperCase()==='POST'&&typeof init.body==='string'&&(path==="/v1/sync/push"||path==="/v1/study/exports"||path==="/v1/web-state"||path==="/v1/editor/study/contrast/save"||path==="/v1/learning-package?apply=true"||path.startsWith("/v1/study/exports/"))){
    const recovery=await import('../../features/learning/study-recovery')
    recoveryComplete=await recovery.beginTrackedStudyWrite(session,path,init)
  }
  let response: Response
  try {
    response = await fetch(`${session.baseUrl}${path}`, {
      ...init,
      redirect:'error',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${session.token}`,
        ...(init?.headers ?? {}),
      },
    })
  } catch {
    throw new Error('连不上服务器：检查地址、端口与网络')
  }
  const text = await response.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }
  if (!response.ok) {
    recoveryComplete?.(body,response.status)
    const apiError = (body as {
      error?: { message?: string; code?: string; details?: unknown }
    } | null)?.error
    const message = apiError?.message
    if (response.status === 401) throw new ServerRequestError('登录已失效，请重新登录', 401, apiError?.code)
    throw new ServerRequestError(
      message || `服务端返回 ${response.status}`,
      response.status,
      apiError?.code,
      apiError?.details,
    )
  }
  if(path==="/v1/sync/status"&&session.accountId){const recovery=await import('../../features/learning/study-recovery');recovery.observeStudyGeneration(session,body)}
  recoveryComplete?.(body)
  return body as T
}

export async function serverLogin(baseUrl: string, identifier: string, password: string): Promise<ServerSession> {
  const base = normalizeBaseUrl(baseUrl)
  if(serviceOrigin && base!==serviceOrigin)throw new Error('仅允许登录当前服务')
  if (!base) throw new Error('服务地址不对，例：http://192.168.1.10:8787')
  let response: Response
  try {
    response = await fetch(`${base}/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ identifier: identifier.trim(), password }),
    })
  } catch {
    throw new Error('连不上服务器：检查地址、端口与网络')
  }
  const text = await response.text()
  const body = text ? JSON.parse(text) : {}
  if (!response.ok) {
    throw new Error(body?.error?.message || `登录失败（${response.status}）`)
  }
  const session: ServerSession = {
    baseUrl: base,
    identifier: body.identifier || identifier.trim(),
    accountId: body.accountId,
    token: body.accessToken,
    expiresAt: body.expiresAt || Date.now() + 24 * 60 * 60 * 1000,
  }
  saveServerSession(session)
  return session
}

/**
 * 本机（QBank.Web）→ 中心服务端：显式上传本机题库快照并恢复。
 * 仅当 QBank.Web 本地服务提供 /v1/client/remote/upload 时可用。
 */
export async function serverUploadLocalToRemote(
  session: ServerSession,
  target: { baseUrl: string; identifier: string; password: string },
): Promise<{ ok: boolean; snapshotId: string; restored: unknown }> {
  return request(session, '/v1/client/remote/upload', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(target),
  })
}

/* ------------------------------------------------------------------ 背诵内容（服务端存储） */

export async function serverReciteOffline(session: ServerSession) {
  try {
    return await request<{ library: LibraryCatalog; mindmap: MindMapCatalog; common: ReciteCatalog; words: { words: WordItem[] } }>(
      session, '/v1/recite/offline')
  } catch (error) {
    if (!(error instanceof ServerRequestError) || error.status !== 404) throw error
    const [library, mindmap, common, words] = await Promise.all([
      serverLibrary(session), serverMindMap(session), serverReciteCatalog(session, 'common'), serverWords(session),
    ])
    return { library, mindmap, common, words }
  }
}

export async function serverReciteSubjects(session: ServerSession): Promise<{ subjects: ReciteSubjectInfo[] }> {
  return request<{ subjects: ReciteSubjectInfo[] }>(session, '/v1/recite/subjects')
}

export async function serverReciteCatalog(session: ServerSession, subject: string): Promise<ReciteCatalog> {
  return request<ReciteCatalog>(session, `/v1/recite/catalog?subject=${encodeURIComponent(subject)}`)
}

export async function serverReciteSave(
  session: ServerSession,
  payload: Partial<ReciteCatalog> & { subject: string },
): Promise<ReciteSaveResult> {
  return request<ReciteSaveResult>(session, '/v1/recite/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function serverReciteReset(session: ServerSession, subject: string): Promise<ReciteSaveResult> {
  return request<ReciteSaveResult>(session, '/v1/recite/reset', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ subject }),
  })
}

export async function serverLibrary(session: ServerSession): Promise<LibraryCatalog> {
  return request<LibraryCatalog>(session, '/v1/library')
}

export async function serverLibrarySave(session: ServerSession, payload: LibraryCatalog): Promise<LibrarySaveResult> {
  return request<LibrarySaveResult>(session, '/v1/library/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function serverLibraryReset(session: ServerSession): Promise<LibrarySaveResult> {
  return request<LibrarySaveResult>(session, '/v1/library/reset', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
}

export async function serverMindMap(session: ServerSession): Promise<MindMapCatalog> {
  return request<MindMapCatalog>(session, '/v1/mindmap')
}

export async function serverMindMapSave(session: ServerSession, payload: MindMapCatalog): Promise<MindMapSaveResult> {
  return request<MindMapSaveResult>(session, '/v1/mindmap/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function serverMindMapReset(session: ServerSession): Promise<MindMapSaveResult> {
  return request<MindMapSaveResult>(session, '/v1/mindmap/reset', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
}

export async function serverWords(
  session: ServerSession,
  opts: { q?: string; category?: string; tag?: string } = {},
): Promise<WordsResponse> {
  const qs = new URLSearchParams()
  if (opts.q) qs.set('q', opts.q)
  if (opts.category && opts.category !== 'all') qs.set('category', opts.category)
  if (opts.tag !== undefined && opts.tag !== 'all') qs.set('tag', opts.tag)
  const suffix = qs.toString()
  return request<WordsResponse>(session, '/v1/words' + (suffix ? `?${suffix}` : ''))
}

export async function serverRenameWordTag(session: ServerSession, old: string, name: string) {
  return request<{ changed: number }>(session, '/v1/words/rename-tag', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ old, name }),
  })
}

export async function serverWordSave(session: ServerSession, word: Partial<WordItem>): Promise<WordItem> {
  return request<WordItem>(session, '/v1/word', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(word),
  })
}

export async function serverWordDelete(session: ServerSession, id: number): Promise<{ ok: boolean; id: number }> {
  return request<{ ok: boolean; id: number }>(session, `/v1/word?id=${id}`, { method: 'DELETE' })
}

export async function serverLibraries(session: ServerSession): Promise<ServerLibrary[]> {
  const data = await request<{ libraries: ServerLibrary[] }>(session, `${contentPrefix()}/libraries`)
  return data.libraries ?? []
}

/**
 * 组列表。服务端已经按 sort_order 排好（没排过的按更新时间倒序），
 * 不传 libraryGid 就一次拿全账号的组——跨题库的整体次序才走得通。
 */
/** V2 目录同时读取组和卷，旧服务端不存在接口时仍用 V1。鉴权/网络故障不隐瞒。 */
export async function serverCatalogSnapshot(session: ServerSession): Promise<{sets:ServerSet[];papers:ServerPaperSummary[]} | null> {
  const prefix = clientEnd.value ? '/v2/client' : '/v2/editor'
  try {
    const result = await request<{schemaVersion:number;sets:ServerSet[];papers:ServerPaperSummary[]}>(session, prefix + '/catalog')
    return result && result.schemaVersion === 2 && Array.isArray(result.sets) && Array.isArray(result.papers) ? result : null
  } catch (error) {
    if (error instanceof ServerRequestError && (error.status === 404 || error.status === 405)) return null
    throw error
  }
}
export async function serverSets(session: ServerSession, libraryGid?: string): Promise<ServerSet[]> {
  const path = libraryGid
    ? `${contentPrefix()}/sets?libraryGid=${encodeURIComponent(libraryGid)}`
    : `${contentPrefix()}/sets`
  const data = await request<{ sets: ServerSet[] }>(session, path)
  return data.sets ?? []
}

export interface ServerSetPlacement {
  gid: string
  /** 挂到哪个父套卷；空串 / 不传 = 顶层 */
  parentGid?: string
}

/**
 * 套卷层级与顺序写服务端：数组次序 = 同级次序，parentGid 决定挂在谁下面。
 * 只动 parent_gid / sort_order，不动 rev / contentRev，所以 App 不会因为拖了一下就重下内容。
 */
export async function serverReorderSets(
  session: ServerSession,
  items: ServerSetPlacement[],
): Promise<{ ok: boolean; updated: number }> {
  return request<{ ok: boolean; updated: number }>(session, '/v1/sets/order', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ items }),
  })
}

export interface ServerSetDeleteResult {
  ok: boolean
  gid: string
  title: string
  deletedPapers: number
  deletedQuestions: number
  deletedAt: number
}

/** 删一整组：组、卷、题一起删；练习记录保留。 */
export async function serverDeleteSet(
  session: ServerSession,
  setGid: string,
): Promise<ServerSetDeleteResult> {
  return request<ServerSetDeleteResult>(
    session,
    `/v1/sets/${encodeURIComponent(setGid)}`,
    { method: 'DELETE' },
  )
}

export async function serverPapers(
  session: ServerSession,
  setGid: string | null,
  filter: {
    sourceKind?: string
    examYear?: string
    examRegion?: string
    profile?: string
    subject?: string
    includeDisabled?: boolean
  } = {},
): Promise<ServerPaperSummary[]> {
  const qs = new URLSearchParams(setGid === null ? {} : { setGid })
  if (filter.sourceKind && filter.sourceKind !== 'all') qs.set('sourceKind', filter.sourceKind)
  if (filter.examYear?.trim()) qs.set('examYear', filter.examYear.trim())
  if (filter.examRegion?.trim()) qs.set('examRegion', filter.examRegion.trim())
  if (filter.profile && filter.profile !== 'all') qs.set('profile', filter.profile)
  if (filter.subject?.trim()) qs.set('subject', filter.subject.trim())
  if (filter.includeDisabled) qs.set('includeDisabled', 'true')
  const data = await request<{ papers: ServerPaperSummary[] }>(
    session,
    `${contentPrefix()}/papers?${qs.toString()}`,
  )
  return data.papers ?? []
}

/** 只改卷级元数据（来源卷种 / 年份 / 地区），不碰题目与历史记录。 */
export async function serverUpdatePaperMetadata(
  session: ServerSession,
  paperGid: string,
  baseRev: number,
  payload: { sourceKind?: string; examYear?: string; examRegion?: string } | { published: boolean; allowDownload: boolean },
): Promise<{ gid: string; rev: number }> {
  return request<{ gid: string; rev: number }>(
    session,
    `${contentPrefix()}/papers/${encodeURIComponent(paperGid)}/config`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseRev, payload }),
    },
  )
}

export async function serverPaper(session: ServerSession, paperGid: string, prefix = contentPrefix()): Promise<ServerPaper> {
  return request<ServerPaper>(session, `${prefix}/papers/${encodeURIComponent(paperGid)}`)
}

/* ---------------------------------------------------------------- 试卷导入 */

export async function serverUploadImport(session: ServerSession, file: File): Promise<ImportUploadResponse> {
  const form = new FormData()
  form.append('file', file, file.name)
  return request<ImportUploadResponse>(session, '/v1/imports', { method: 'POST', body: form })
}

export async function serverImport(session: ServerSession, importId: string): Promise<ImportDetailResponse> {
  return request<ImportDetailResponse>(session, `/v1/imports/${encodeURIComponent(importId)}`)
}

export async function serverImportDuplicates(
  session: ServerSession,
  importId: string,
  paperGid: string,
): Promise<{ paperGid: string; matches: ImportDuplicateMatch[] }> {
  const query = new URLSearchParams({ paperGid })
  const data = await request<{ paperGid: string; matches?: ImportDuplicateMatch[] }>(
    session,
    `/v1/imports/${encodeURIComponent(importId)}/duplicates?${query.toString()}`,
  )
  return { paperGid: data.paperGid, matches: data.matches ?? [] }
}

export async function serverCommitImport(
  session: ServerSession,
  importId: string,
  payload: ImportCommitPayload,
): Promise<ImportCommitResponse> {
  return request<ImportCommitResponse>(session, `/v1/imports/${encodeURIComponent(importId)}/commit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

/* ---------------------------------------------------------------- 批改工作台 */

export interface GradingSnapshotDto {
  recordGid?: string
  questionGid?: string
  position?: number
  content?: {
    type?: string
    stem?: string
    material?: string
    options?: unknown
    answer?: string
    analysis?: string
    score?: number
    keywords?: string
    gradingJson?: unknown
    responseJson?: unknown
  } | null
  contentFingerprint?: string
  frozenAt?: number
}

export interface GradingQueueItem {
  recordGid: string
  paperGid?: string
  paperName?: string
  submittedAt?: number
  gradingStatus?: string
  questionGid: string
  position: number
  userAnswer?: string
  answerStateJson?: unknown
  earned: number
  full: number
  pending: boolean
  pendingReview: boolean
  reviewStatus?: string
  selfEarned?: number | null
  comment?: string
  aiSuggestionJson?: unknown
  rev: number
  snapshot?: GradingSnapshotDto | null
  /** 旧记录无快照时的当前题目兜底；不得当作交卷时冻结内容。 */
  currentQuestion?: GradingSnapshotDto['content'] | null
  evidenceSource?: 'snapshot' | 'current' | 'missing'
}

export interface GradingRecordDetail {
  record: Record<string, unknown>
  answers: Record<string, unknown>[]
  revisions: Record<string, unknown>[]
  aiConfigured: boolean
}

export async function serverGradingQueue(
  session: ServerSession,
  filter: { paperGid?: string; recordGid?: string; status?: 'pending' | 'confirmed' | 'pending_key'; limit?: number; offset?: number } = {},
): Promise<{ total: number; offset: number; limit: number; items: GradingQueueItem[] }> {
  const query = new URLSearchParams()
  if (filter.paperGid) query.set('paperGid', filter.paperGid)
  if (filter.recordGid) query.set('recordGid', filter.recordGid)
  if (filter.status) query.set('status', filter.status)
  if (filter.limit) query.set('limit', String(filter.limit))
  if (filter.offset) query.set('offset', String(filter.offset))
  const suffix = query.size ? `?${query}` : ''
  return request(session, `/v1/grading/queue${suffix}`)
}

export async function serverGradingRecord(session: ServerSession, recordGid: string): Promise<GradingRecordDetail> {
  return request(session, `/v1/grading/records/${encodeURIComponent(recordGid)}`)
}

export async function serverConfirmGrade(
  session: ServerSession,
  recordGid: string,
  questionGid: string,
  payload: { score: number; comment?: string; rubricScoresJson?: string; baseRev: number },
): Promise<{ answer: Record<string, unknown> }> {
  return request(session, `/v1/grading/records/${encodeURIComponent(recordGid)}/questions/${encodeURIComponent(questionGid)}/confirm`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export type GradeReportMode = 'simple' | 'standard' | 'deep'
export interface GradeRequestOptions {
  includeMaterial?: boolean
  reportMode?: GradeReportMode
  previewToken?: string
}
export interface GradeBatchItem { recordGid:string; questionGid:string; baseRev:number }
export interface GradeDispatchPreview {
  previewToken:string
  recordGid?:string
  questionGid?:string
  baseRev?:number
  targetService:string
  model:string
  reportMode?:GradeReportMode | 'mixed'
  expiresAt:number
  items?:Array<GradeBatchItem & {reportMode:GradeReportMode; includeMaterial?:boolean; pageCount?:number;imageCount?:number;materialCount?:number;evidenceSource?:'snapshot'|'current';imagePageOrders?:number[]}>
  includeMaterial?:boolean
  pageCount?:number
  imageCount?:number
  materialCount?:number
  evidenceSource?:'snapshot'|'current'
  imagePageOrders?:number[]
}
function suggestPath(recordGid:string,questionGid:string,learner=false):string {
  const suffix = '/records/'+encodeURIComponent(recordGid)+'/questions/'+encodeURIComponent(questionGid)
  return learner ? '/v1'+suffix+'/ai-suggestion' : '/v1/grading'+suffix+'/suggest'
}
export async function serverPreviewGrade(session:ServerSession,recordGid:string,questionGid:string,baseRev:number,options:GradeRequestOptions,learner=false):Promise<GradeDispatchPreview> {
  return request(session,suggestPath(recordGid,questionGid,learner)+'/preview',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({baseRev,...options})})
}
export async function serverSuggestGrade(session:ServerSession,recordGid:string,questionGid:string,baseRev:number,options:GradeRequestOptions):Promise<{answer:Record<string,unknown>}> {
  if(!options.previewToken) throw new Error('须先预览并确认本次 AI 请求')
  return request(session,suggestPath(recordGid,questionGid),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({baseRev,...options})})
}
export async function learnerSuggestGrade(session:ServerSession,recordGid:string,questionGid:string,baseRev:number,options:GradeRequestOptions):Promise<{answer:Record<string,unknown>}> {
  if(!options.previewToken) throw new Error('须先预览并确认本次 AI 请求')
  return request(session,suggestPath(recordGid,questionGid,true),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({baseRev,...options})})
}
export async function learnerConfirmGrade(session:ServerSession,recordGid:string,questionGid:string,payload:{score:number;comment:string;baseRev:number;rubricScoresJson?:string}):Promise<{answer:Record<string,unknown>}> {
  return request(session,`/v1/records/${encodeURIComponent(recordGid)}/questions/${encodeURIComponent(questionGid)}/self-grade`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)})
}
export interface AiJobItem { id:string; recordGid:string; questionGid:string; state:string; attempts:number; errorCode:string; createdAt:number; updatedAt:number; baseRev?:number; reportMode?:GradeReportMode; includeMaterial?:boolean|0|1 }
export interface AiJob { jobId:string; created:number; items:AiJobItem[] }
export async function serverPreviewAiJob(session:ServerSession,items:GradeBatchItem[],options:GradeRequestOptions):Promise<GradeDispatchPreview> {
  return request(session,'/v2/grading/jobs/preview',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({items,...options})})
}
export async function serverCreateAiJob(session:ServerSession,items:GradeBatchItem[],options:GradeRequestOptions):Promise<{jobId:string;total:number;skipped:number}> {
  if(!options.previewToken)throw new Error('须先预览并确认本次 AI 请求')
  return request(session,'/v2/grading/jobs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({items,...options})})
}
export async function serverAiJobs(session:ServerSession):Promise<AiJob[]> { return request(session,'/v2/grading/jobs') }
export async function serverAiJobAction(session:ServerSession,jobId:string,action:'cancel'):Promise<Record<string,number>> {
  return request(session,'/v2/grading/jobs/'+encodeURIComponent(jobId)+'/'+action,{method:'POST'})
}
export interface PrivateAnswerPage {pageId:string; order:number; sha256:string; contentType:'image/jpeg'|'image/png'; byteLength:number; receivedAt:number}
export interface PrivateAnswerManifest {
  revision:number;expectedPages:number;missingPages:number[]|number;frozenAt:number;frozenAnswerRev:number;answerFingerprint:string;questionFingerprint:string;pages:PrivateAnswerPage[]
}
function privatePagesPath(r:string,q:string){return '/v1/records/'+encodeURIComponent(r)+'/questions/'+encodeURIComponent(q)+'/private-pages'}
export interface PrivateAnswerCapability {enabled:boolean;maxPageBytes:number;maxPagesPerAttempt:number;maxBytesPerAttempt:number;sessionModes:string[];timed:boolean;authoritativeSnapshotVersion?:number;privateSnapshotVersion?:number;authoritativeSnapshotQuestionTypes?:string[]}
export async function privateAnswerStatus(session:ServerSession):Promise<PrivateAnswerCapability> {
  return request(session,'/v1/private-answer-pages/status',{cache:'no-store'})
}
async function checkPrivateWrite(session:ServerSession){
  const cur=loadServerSession()
  if(!cur||cur.token!==session.token||cur.baseUrl!==session.baseUrl||cur.accountId!==session.accountId)throw new Error('学习空间已切换')
  const recovery=await import('../../features/learning/study-recovery')
  if(recovery.recoveryWitness(session))await recovery.assertStudyRecovery(session)
}
export async function uploadPrivatePage(session:ServerSession,r:string,q:string,pageId:string,baseRev:number,order:number,expectedPages:number,file:File):Promise<PrivateAnswerManifest>{
  await checkPrivateWrite(session)
  return request(session,privatePagesPath(r,q)+'/'+encodeURIComponent(pageId)+'?'+new URLSearchParams({baseRev:String(baseRev),order:String(order),expectedPages:String(expectedPages)}),{method:'PUT',headers:{'content-type':file.type},body:file,cache:'no-store'})
}
export async function deletePrivatePage(session:ServerSession,r:string,q:string,pageId:string,baseRev:number):Promise<PrivateAnswerManifest>{
  await checkPrivateWrite(session)
  return request(session,privatePagesPath(r,q)+'/'+encodeURIComponent(pageId)+'?baseRev='+baseRev,{method:'DELETE',cache:'no-store'})
}
export async function reorderPrivatePages(session:ServerSession,r:string,q:string,manifest:PrivateAnswerManifest,pages:{pageId:string;order:number}[],expectedPages:number):Promise<PrivateAnswerManifest>{
  await checkPrivateWrite(session)
  return request(session,privatePagesPath(r,q)+'/order',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({baseRev:manifest.revision,expectedPages,pages}),cache:'no-store'})
}
export async function privateAnswerManifest(session:ServerSession,r:string,q:string):Promise<PrivateAnswerManifest>{
  return request(session,privatePagesPath(r,q),{cache:'no-store'})
}
export async function privateAnswerBlob(session:ServerSession,r:string,q:string,page:PrivateAnswerPage,signal?:AbortSignal):Promise<Blob>{
  const current=loadServerSession()
  if(!current||current.baseUrl!==session.baseUrl||current.token!==session.token||current.accountId!==session.accountId||(serviceOrigin&&session.baseUrl!==serviceOrigin))throw new Error('学习空间已切换')
  if(!['image/png','image/jpeg'].includes(page.contentType)||!Number.isSafeInteger(page.byteLength)||page.byteLength<=0||page.byteLength>10*1024*1024||!page.pageId)throw new Error('原稿清单无效')
  const response=await fetch(session.baseUrl+privatePagesPath(r,q)+'/'+encodeURIComponent(page.pageId),{signal,cache:'no-store',redirect:'error',headers:{accept:page.contentType,authorization:'Bearer '+session.token}})
  if(!response.ok)throw new Error(response.status===401?'登录已失效':'原稿读取失败（'+response.status+'）')
  const type=response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if(type!==page.contentType)throw new Error('原稿类型不一致')
  const data=await response.arrayBuffer()
  if(data.byteLength!==page.byteLength)throw new Error('原稿长度不一致，请重新读取清单')
  if(crypto.subtle&&/^[0-9a-f]{64}$/i.test(page.sha256)){
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('')
    if(hash!==page.sha256.toLowerCase())throw new Error('原稿内容与清单不一致，请重新读取')
  }
  const latest=loadServerSession()
  if(latest?.token!==session.token||latest?.baseUrl!==session.baseUrl||latest?.accountId!==session.accountId)throw new Error('学习空间已切换')
  return new Blob([data],{type:page.contentType})
}

/* ---------------------------------------------------------------- 媒体文件 */

/** 题目只存媒体路径，避免把编辑器所在机器的地址带到其他设备。 */
export function serverFilePath(file: ServerMedia): string {
  return `/v1/files/${encodeURIComponent(file.id)}`
}

export function normalizeMediaPath(path: string): string {
  if (!/^https?:\/\//i.test(path)) return path
  const base = loadServerSession()?.baseUrl
  if (!base) return path
  if (path.startsWith(base + '/v1/files/')) return path.slice(base.length)
  return path.replace(/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?=\/v1\/files\/)/i, '')
}

/** 已上传的媒体列表（默认只看图片）。 */
export async function serverFiles(session: ServerSession, kind = 'image'): Promise<ServerMedia[]> {
  const data = await request<{ files: ServerMedia[] }>(
    session,
    `/v1/files?kind=${encodeURIComponent(kind)}`,
  )
  return data.files ?? []
}

/** 上传一张图 / 一段音视频，走 multipart，字段名 file。 */
export async function serverUploadFile(
  session: ServerSession,
  file: File,
  name?: string,
): Promise<ServerMedia> {
  const form = new FormData()
  form.append('file', file, file.name || `upload-${Date.now()}`)
  if (name) form.append('name', name)
  return request<ServerMedia>(session, '/v1/files', { method: 'POST', body: form })
}

export async function serverDeleteFile(session: ServerSession, id: string): Promise<void> {
  await request<{ ok: boolean }>(session, `/v1/files/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

/* ---------------------------------------------------------------- 检索 / 查重 / 记录 */

export interface ServerSearchItem {
  questionGid: string
  paperGid: string
  paperName: string
  setGid: string
  setTitle: string
  type: string
  subject: string
  difficulty: number
  stem: string
  snippet: string
  position: number
  missingAnswer: boolean
  missingAnalysis: boolean
  missingKnowledge: boolean
  hasAnswer: boolean
  hasAnalysis: boolean
  disabled: boolean
  rev: number
  updatedAt: number
}

export interface ServerDedupeItem {
  questionGid: string
  stem: string
  paperGid: string
  paperName: string
  position: number
}

export interface ServerDedupeGroup {
  similarity: number
  items: ServerDedupeItem[]
}

export interface ServerRecordSummary {
  gid: string
  paperGid: string
  paperName: string
  name: string
  mode: string
  status: string
  scope: string
  startedAt: number
  submittedAt: number
  durationSec: number
  total: number
  answered: number
  correct: number
  partial: number
  pendingReviewCount: number
  pendingAnswerCount: number
  score: number
  fullScore: number
  correctRate: number
  rev: number
  updatedAt: number
}

export interface ServerRecordAnswer {
  questionGid: string
  position: number
  type: string
  stem: string
  material: string
  options: { key?: string; text?: string; k?: string; t?: string }[]
  answer: string
  analysis: string
  knowledge: string
  note: string
  userAnswer: string
  correct: boolean
  partial: boolean
  pending: boolean
  pendingReview?: boolean
  reviewStatus?: string
  /** 评分修订号：人工改分后递增，复习事件按它幂等 */
  rev?: number
  earned: number
  full: number
  answerStateJson?: unknown
  answerState?: unknown
  spentSec?: number
  gradingSource?: string
  gradingVersion?: string
  gradedAt?: number
  comment?: string
  snapshot?: GradingSnapshotDto | null
  snapshotFingerprint?: string
}

export interface ServerRecordDetail extends ServerRecordSummary {
  clientSessionId?: string
  submissionId?: string
  contentFingerprint?: string
  gradingStatus?: string
  markedJson?: string
  answers: ServerRecordAnswer[]
}

export async function serverPreviewAttempt(session: ServerSession, file: File): Promise<unknown> {
  const form = new FormData()
  form.append('file', file)
  return request(session, '/v1/attempts/preview', { method: 'POST', body: form })
}

export async function serverConfirmAttempt(session: ServerSession, file: File): Promise<{
  recordGid: string
  status: string
  submissionId?: string
  duplicate: boolean
  gradingRequired?: boolean
}> {
  const form = new FormData()
  form.append('file', file)
  return request(session, '/v1/attempts/confirm', { method: 'POST', body: form })
}

/** 全库检索：过滤与分页都在服务端做。 */
export async function serverSearch(session: ServerSession, query: URLSearchParams): Promise<{
  total: number
  items: ServerSearchItem[]
}> {
  const data = await request<{ total: number; items: ServerSearchItem[] }>(
    session,
    `${contentPrefix()}/search?${query.toString()}`,
  )
  return { total: data.total ?? 0, items: data.items ?? [] }
}

/** 题干查重：只返回疑似重复组。 */
export async function serverDedupe(session: ServerSession, query: URLSearchParams): Promise<{
  scanned: number
  threshold: number
  groups: ServerDedupeGroup[]
}> {
  const data = await request<{ scanned: number; threshold: number; groups: ServerDedupeGroup[] }>(
    session,
    `/v1/dedupe?${query.toString()}`,
  )
  return { scanned: data.scanned ?? 0, threshold: data.threshold ?? 0, groups: data.groups ?? [] }
}

/** 作答记录列表（只读）。 */
export async function serverRecords(session: ServerSession, setGid?: string): Promise<{
  records: ServerRecordSummary[]
  total: number
}> {
  const query = setGid ? `?setId=${encodeURIComponent(setGid)}` : ''
  const data = await request<{ records: ServerRecordSummary[]; total: number }>(
    session,
    `/v1/records${query}`,
  )
  return { records: data.records ?? [], total: data.total ?? 0 }
}

/** 一条作答记录的逐题明细（只读）。 */
export async function serverRecord(session: ServerSession, recordGid: string): Promise<ServerRecordDetail> {
  return request<ServerRecordDetail>(session, `/v1/records/${encodeURIComponent(recordGid)}`)
}

/* ------------ 复习事件 / 偏好 / 通用同步上行（Task 10） ------------ */

export interface ServerReviewEvent {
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
  deviceId?: string
  payload?: unknown
}

export async function serverFavorites(session: ServerSession): Promise<{
  items: { questionGid: string; rev: number; updatedAt: number }[]
}> {
  return request(session, '/v1/favorites')
}

export async function serverReviewEvents(
  session: ServerSession,
  sinceSeq = 0,
  limit = 1000,
): Promise<{ events: ServerReviewEvent[]; nextSeq: number; hasMore: boolean }> {
  return request(session, `/v1/review/events?sinceSeq=${sinceSeq}&limit=${limit}`)
}

export async function serverReviewPreferences(session: ServerSession): Promise<{
  preferences: Record<string, string>
  items: { key: string; value: string; rev: number; updatedAt: number }[]
}> {
  return request(session, '/v1/review/preferences')
}

export async function serverReviewPreferencesSave(
  session: ServerSession,
  preferences: Record<string, string>,
): Promise<{
  preferences: Record<string, string>
  items: { key: string; value: string; rev: number; updatedAt: number }[]
}> {
  return request(session, '/v1/review/preferences', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ preferences, deviceId: 'web' }),
  })
}

export async function serverSyncPush(
  session: ServerSession,
  items: { entity: string; gid: string; op: string; baseRev: number; payload: unknown }[],
): Promise<{
  results: {
    index: number
    status: 'applied' | 'merged' | 'conflict' | 'rejected'
    rev: number
    seq: number
    serverRev?: number
    serverPayload?: unknown
    error?: { code: string; message?: string }
    value?: { accountSeq?: number; dedupeKey?: string }
  }[]
  serverTime: number
}> {
  return request(session, '/v1/sync/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-qbank-device': 'web' },
    body: JSON.stringify({ batchId: `web-${Date.now()}`, items }),
  })
}
