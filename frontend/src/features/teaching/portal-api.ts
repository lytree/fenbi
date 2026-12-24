import {
  clearServerSession,
  loadServerSession,
  normalizeBaseUrl,
  request,
  saveServerSession,
  serverLibraries,
  serverPapers,
  serverSets,
  type ServerLibrary,
  type ServerPaperSummary,
  type ServerSession,
  type ServerSet,
} from '../../shared/api/server-api'

export type Role = 'admin' | 'teacher' | 'student'

export interface Profile {
  accountId: string
  identifier: string
  role: Role
  displayName: string
  classId?: string | null
  className?: string | null
}

export interface AuthResponse extends Profile {
  accessToken: string
  expiresAt: number
}

export interface Session extends ServerSession {
  role?: Role
  displayName?: string
  accountId?: string
  classId?: string | null
  className?: string | null
}

export interface Overview {
  teachers: number
  students: number
  classes: number
  papers: number
  pendingReviews: number
}

export interface Teacher {
  accountId: string
  identifier: string
  displayName: string
  status: string
  createdAt?: number
  classCount?: number
}

export interface ClassRoom {
  id: string
  name: string
  teacherId: string
  teacherName: string
  status: string
  studentCount: number
  createdAt: number
}

export interface Student {
  accountId: string
  studentNo: string
  name: string
  classId: string
  className: string
  status: string
  createdAt: number
}

export interface BatchItem {
  line: number
  studentNo: string
  name: string
  ok: boolean
  error?: string
}

export interface RecordSummary {
  gid: string
  accountId: string
  studentNo: string
  studentName: string
  classId: string
  className: string
  paperGid: string
  paperName: string
  status: string
  submittedAt: number
  durationSec: number
  score: number
  fullScore: number
  correctRate: number
  pendingReviewCount: number
  rev: number
  updatedAt: number
  gradingStatus?: string
  teacherComment?: string
  gradedAt?: number
  gradedBy?: string
}

export interface QuestionSnapshot {
  stem?: string
  material?: string
  type?: string
  answer?: string
  analysis?: string
  options?: { key?: string; text?: string; k?: string; t?: string }[]
  score?: number
}

export interface RecordAnswer {
  questionGid: string
  position: number
  userAnswer: string
  earned: number
  full: number
  correct: boolean
  partial?: boolean
  pending: boolean
  pendingReview: boolean
  reviewStatus?: string
  teacherComment?: string
  type?: string
  stem?: string
  material?: string
  answer?: string
  analysis?: string
  options?: { key?: string; text?: string; k?: string; t?: string }[]
  question: QuestionSnapshot | null
}

export interface RecordDetail {
  record: RecordSummary
  answers: RecordAnswer[]
}

export interface AuditItem {
  id: number | string
  accountId?: string
  actorName?: string
  action: string
  entity: string
  gid: string
  result: string
  createdAt: number
}

export interface AuditPage {
  items: AuditItem[]
  nextCursor?: string | number
  hasMore: boolean
}

export interface ImportIssue {
  tempId?: string
  level?: string
  code?: string
  message?: string
  line?: number
}

export interface ImportCandidate {
  tempId?: string
  type?: string
  stem?: string
  answer?: string
  [key: string]: unknown
}

export interface ImportResult {
  id?: string
  importId?: string
  status: string
  fileName?: string
  error?: string | null
  candidates?: ImportCandidate[]
  issues?: ImportIssue[]
  candidateCount?: number
  issueCount?: number
}

export interface RecordQuery {
  classId?: string
  studentId?: string
  query?: string
  status?: string
  pendingReview?: boolean
  cursor?: string | number
  limit?: number
}

const UNAUTH_EVENT = 'qbank:unauthorized'
let handlingUnauthorized = false

export function portalSession(): Session | null {
  return loadServerSession() as Session | null
}

async function legacyRequest<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise
  } catch (error) {
    if (error instanceof Error && /登录已失效|401/.test(error.message)) unauthorized()
    throw error
  }
}

export function updateStoredProfile(profile: Profile): Session | null {
  const current = portalSession()
  if (!current) return null
  const next: Session = {
    ...current,
    accountId: profile.accountId,
    identifier: profile.identifier,
    role: profile.role,
    displayName: profile.displayName,
    classId: profile.classId,
    className: profile.className,
  }
  saveServerSession(next)
  return next
}

export function onUnauthorized(listener: () => void): () => void {
  const handler = () => listener()
  window.addEventListener(UNAUTH_EVENT, handler)
  return () => window.removeEventListener(UNAUTH_EVENT, handler)
}

function unauthorized(): void {
  clearServerSession()
  if (handlingUnauthorized) return
  handlingUnauthorized = true
  window.dispatchEvent(new CustomEvent(UNAUTH_EVENT))
  window.setTimeout(() => { handlingUnauthorized = false }, 1000)
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const session = portalSession()
  if (!session) {
    unauthorized()
    throw new Error('登录已失效，请重新登录')
  }
  try {
    return await request<T>(session, path, init)
  } catch (error) {
    if (error instanceof Error && /登录已失效|401/.test(error.message)) unauthorized()
    throw error
  }
}

function json<T>(method: 'POST' | 'PUT', body: unknown): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }
}

export async function portalLogin(baseUrl: string, identifier: string, password: string): Promise<AuthResponse> {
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
  let body: Record<string, unknown> = {}
  try { body = text ? JSON.parse(text) as Record<string, unknown> : {} } catch { body = {} }
  if (!response.ok) {
    const message = (body.error as { message?: string } | undefined)?.message
    throw new Error(message || `登录失败（${response.status}）`)
  }
  const auth = body as unknown as AuthResponse
  if (!auth.accessToken) throw new Error('服务端未返回登录令牌')
  const session: Session = {
    baseUrl: base,
    identifier: auth.identifier || identifier.trim(),
    token: auth.accessToken,
    expiresAt: Number(auth.expiresAt) || Date.now() + 24 * 60 * 60 * 1000,
    accountId: auth.accountId,
    role: auth.role,
    displayName: auth.displayName || auth.identifier,
    classId: auth.classId,
    className: auth.className,
  }
  saveServerSession(session)
  return auth
}

export async function loadMe(): Promise<Profile> {
  const profile = await api<Profile>('/v1/me')
  updateStoredProfile(profile)
  return profile
}

export async function changeOwnPassword(oldPassword: string, newPassword: string): Promise<void> {
  await api('/v1/auth/password', json('POST', { oldPassword, newPassword }))
}

export const portalApi = {
  overview: () => api<Overview>('/v1/admin/overview'),
  teachers: async () => (await api<{ teachers: Teacher[] }>('/v1/admin/teachers')).teachers ?? [],
  createTeacher: (body: { identifier: string; displayName: string; password: string }) =>
    api<Teacher>('/v1/admin/teachers', json('POST', body)),
  updateTeacher: (id: string, body: { displayName: string; status: string }) =>
    api<Teacher>(`/v1/admin/teachers/${encodeURIComponent(id)}`, json('PUT', body)),
  resetTeacherPassword: (id: string, newPassword: string) =>
    api<{ ok: boolean }>(`/v1/admin/teachers/${encodeURIComponent(id)}/reset-password`,
      json('POST', { newPassword })),

  classes: async () => (await api<{ classes: ClassRoom[] }>('/v1/classes')).classes ?? [],
  createClass: (body: { name: string; teacherId: string }) =>
    api<ClassRoom>('/v1/classes', json('POST', body)),
  updateClass: (id: string, body: { name: string; teacherId: string; status?: string }) =>
    api<ClassRoom>(`/v1/classes/${encodeURIComponent(id)}`, json('PUT', body)),

  students: async (classId = '', query = '') => {
    const params = new URLSearchParams()
    if (classId) params.set('classId', classId)
    if (query.trim()) params.set('query', query.trim())
    const data = await api<{ students: Student[] }>(`/v1/students?${params}`)
    return data.students ?? []
  },
  createStudent: (body: { studentNo: string; name: string; password: string; classId: string }) =>
    api<Student>('/v1/students', json('POST', body)),
  batchStudents: (body: { classId: string; text: string; password: string }) =>
    api<{ createdCount: number; items: BatchItem[] }>('/v1/students/batch', json('POST', body)),
  updateStudent: (id: string, body: { name: string; classId: string; status: string }) =>
    api<Student>(`/v1/students/${encodeURIComponent(id)}`, json('PUT', body)),
  resetStudentPassword: (id: string, newPassword: string) =>
    api<{ ok: boolean }>(`/v1/students/${encodeURIComponent(id)}/reset-password`,
      json('POST', { newPassword })),

  records: async (query: RecordQuery = {}) => {
    const params = new URLSearchParams()
    if (query.classId) params.set('classId', query.classId)
    if (query.studentId) params.set('studentId', query.studentId)
    if (query.query?.trim()) params.set('query', query.query.trim())
    if (query.status) params.set('status', query.status)
    if (query.pendingReview) params.set('pendingReview', 'true')
    if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', String(query.cursor))
    params.set('limit', String(query.limit ?? 50))
    return api<{ records: RecordSummary[]; nextCursor?: string | number; hasMore?: boolean }>(
      `/v1/records?${params}`,
    )
  },
  record: async (gid: string) => {
    const data = await api<RecordDetail | (RecordSummary & { answers: RecordAnswer[] })>(
      `/v1/records/${encodeURIComponent(gid)}`,
    )
    return normalizeRecordDetail(data)
  },
  grade: (gid: string, body: {
    comment?: string
    finalize: boolean
    answers: {
      questionGid: string
      earned: number
      correct: boolean
      pendingReview: boolean
      reviewStatus?: string
      teacherComment?: string
    }[]
  }) => api<{ record: RecordSummary; answers: RecordAnswer[] }>(
    `/v1/records/${encodeURIComponent(gid)}/grading`,
    json('PUT', body),
  ),

  audit: async (params: { cursor?: string; limit?: number; entity?: string; action?: string } = {}) => {
    const query = new URLSearchParams()
    if (params.cursor) query.set('cursor', params.cursor)
    if (params.entity) query.set('entity', params.entity)
    if (params.action) query.set('action', params.action)
    query.set('limit', String(params.limit ?? 50))
    return api<AuditPage>(`/v1/audit?${query}`)
  },

  setTeachingVisibility: (gid: string, visibility: 'private' | 'teaching') => api(`/v1/libraries/${encodeURIComponent(gid)}/teaching-visibility`, json('PUT', {visibility})),
  createTeachingLibrary: (name: string) => api<{gid:string; name:string}>("/v1/libraries", json("POST", {name, visibility: "teaching"})),
  libraries: async (): Promise<ServerLibrary[]> => {
    const session = portalSession()
    return session ? legacyRequest(serverLibraries(session)) : []
  },
  sets: async (libraryGid: string): Promise<ServerSet[]> => {
    const session = portalSession()
    return session ? legacyRequest(serverSets(session, libraryGid)) : []
  },
  papers: async (setGid: string): Promise<ServerPaperSummary[]> => {
    const session = portalSession()
    return session ? legacyRequest(serverPapers(session, setGid)) : []
  },
  importText: (fileName: string, text: string) =>
    api<ImportResult>('/v1/imports', json('POST', { fileName, text })),
  importFile: (file: File) => {
    const form = new FormData()
    form.append('file', file, file.name)
    return api<ImportResult>('/v1/imports', { method: 'POST', body: form })
  },
  importStatus: (id: string) => api<ImportResult>(`/v1/imports/${encodeURIComponent(id)}`),
}

export function normalizeRecordDetail(
  data: RecordDetail | (RecordSummary & { answers: RecordAnswer[] }),
): RecordDetail {
  if ('record' in data && data.record) {
    return { record: data.record, answers: data.answers ?? [] }
  }
  const flat = data as RecordSummary & { answers: RecordAnswer[] }
  const { answers, ...record } = flat
  return { record: record as RecordSummary, answers: answers ?? [] }
}

/** PUT 响应的 answer 不含题干；按 questionGid 合并回刚加载的题目快照。 */
export function mergeGradedAnswers(current: RecordAnswer[], incoming: RecordAnswer[]): RecordAnswer[] {
  if (!incoming.length) return current
  const old = new Map(current.map((answer) => [answer.questionGid, answer]))
  return incoming.map((answer) => {
    const previous = old.get(answer.questionGid)
    return {
      ...previous,
      ...answer,
      question: answer.question ?? previous?.question ?? null,
    } as RecordAnswer
  })
}

export function formatDateTime(value?: number | string | null): string {
  if (!value) return '—'
  const date = new Date(typeof value === 'number' ? value : Number(value) || value)
  if (Number.isNaN(date.getTime())) return String(value)
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(date)
}

export function formatDuration(seconds?: number): string {
  const value = Math.max(0, Math.round(Number(seconds) || 0))
  if (value < 60) return `${value} 秒`
  const minutes = Math.floor(value / 60)
  return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`
}

export function statusLabel(status?: string): string {
  const value = (status || '').toLowerCase()
  const labels: Record<string, string> = {
    active: '正常', disabled: '已停用', archived: '已归档',
    pending: '待批改', pending_review: "待批改", complete: "已批改", confirmed: "已复核", graded: '已完成', reviewed: '已复核',
    submitted: '已提交', done: '已完成', finished: '已完成', ongoing: '进行中',
    parsing: '解析中', ready: '待检查', failed: '解析失败', success: '成功', error: '失败',
  }
  return labels[value] || (status || '未标注')
}

export function statusTone(status?: string): 'ok' | 'warn' | 'bad' | 'neutral' {
  const value = (status || '').toLowerCase()
  if (['active', 'graded', 'reviewed', 'ready', 'success', 'done', 'submitted', 'finished'].includes(value)) return 'ok'
  if (['pending', 'parsing', 'ongoing'].includes(value)) return 'warn'
  if (['disabled', 'archived', 'failed', 'error'].includes(value)) return 'bad'
  return 'neutral'
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '请求失败，请稍后重试'
}
