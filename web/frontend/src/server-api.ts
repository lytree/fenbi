/**
 * 中心服务端（docs/20 P3）只读客户端。
 *
 * 与手机局域网接口分开：这里直接用绝对地址 + Bearer 令牌，
 * 只做题库 / 组 / 卷 / 题浏览，不参与编辑与发布。
 */

import type {
  LibraryCatalog, LibrarySaveResult, MindMapCatalog, MindMapSaveResult,
  ReciteCatalog, ReciteSaveResult, ReciteSubjectInfo, WordItem, WordsResponse,
} from './types'

export interface ServerSession {
  baseUrl: string
  identifier: string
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
  title: string
  source: string
  archived: boolean
  rev: number
  updatedAt: number
  paperCount: number
  questionCount: number
}

export interface ServerPaperSummary {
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

export async function request<T>(session: ServerSession, path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${session.baseUrl}${path}`, {
      ...init,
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
    const message = (body as { error?: { message?: string } } | null)?.error?.message
    if (response.status === 401) throw new Error('登录已失效，请重新登录')
    throw new Error(message || `服务端返回 ${response.status}`)
  }
  return body as T
}

export async function serverLogin(baseUrl: string, identifier: string, password: string): Promise<ServerSession> {
  const base = normalizeBaseUrl(baseUrl)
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
  if (opts.tag && opts.tag !== 'all') qs.set('tag', opts.tag)
  const suffix = qs.toString()
  return request<WordsResponse>(session, '/v1/words' + (suffix ? `?${suffix}` : ''))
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
  const data = await request<{ libraries: ServerLibrary[] }>(session, '/v1/libraries')
  return data.libraries ?? []
}

export async function serverSets(session: ServerSession, libraryGid: string): Promise<ServerSet[]> {
  const data = await request<{ sets: ServerSet[] }>(
    session,
    `/v1/sets?libraryGid=${encodeURIComponent(libraryGid)}`,
  )
  return data.sets ?? []
}

export async function serverPapers(
  session: ServerSession,
  setGid: string,
  filter: {
    sourceKind?: string
    examYear?: string
    examRegion?: string
    profile?: string
    subject?: string
    includeDisabled?: boolean
  } = {},
): Promise<ServerPaperSummary[]> {
  const qs = new URLSearchParams({ setGid })
  if (filter.sourceKind && filter.sourceKind !== 'all') qs.set('sourceKind', filter.sourceKind)
  if (filter.examYear?.trim()) qs.set('examYear', filter.examYear.trim())
  if (filter.examRegion?.trim()) qs.set('examRegion', filter.examRegion.trim())
  if (filter.profile && filter.profile !== 'all') qs.set('profile', filter.profile)
  if (filter.subject?.trim()) qs.set('subject', filter.subject.trim())
  if (filter.includeDisabled) qs.set('includeDisabled', 'true')
  const data = await request<{ papers: ServerPaperSummary[] }>(
    session,
    `/v1/papers?${qs.toString()}`,
  )
  return data.papers ?? []
}

/** 只改卷级元数据（来源卷种 / 年份 / 地区），不碰题目与历史记录。 */
export async function serverUpdatePaperMetadata(
  session: ServerSession,
  paperGid: string,
  baseRev: number,
  payload: { sourceKind?: string; examYear?: string; examRegion?: string },
): Promise<{ gid: string; rev: number }> {
  return request<{ gid: string; rev: number }>(
    session,
    `/v1/papers/${encodeURIComponent(paperGid)}/config`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseRev, payload }),
    },
  )
}

export async function serverPaper(session: ServerSession, paperGid: string): Promise<ServerPaper> {
  return request<ServerPaper>(session, `/v1/papers/${encodeURIComponent(paperGid)}`)
}

/* ---------------------------------------------------------------- 媒体文件 */

/** 绝对地址：题目里引用的是完整 URL，换设备 / 换端口也能打开。 */
export function serverFileUrl(session: ServerSession, file: ServerMedia): string {
  return /^https?:\/\//i.test(file.url) ? file.url : `${session.baseUrl}${file.url}`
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
}

export interface ServerRecordDetail extends ServerRecordSummary {
  clientSessionId?: string
  answers: ServerRecordAnswer[]
}

/** 全库检索：过滤与分页都在服务端做。 */
export async function serverSearch(session: ServerSession, query: URLSearchParams): Promise<{
  total: number
  items: ServerSearchItem[]
}> {
  const data = await request<{ total: number; items: ServerSearchItem[] }>(
    session,
    `/v1/search?${query.toString()}`,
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
