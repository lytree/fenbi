import type {
  EditorPaper, LibraryCatalog, LibrarySaveResult, MindMapCatalog, MindMapSaveResult,
  MigrationReport, PaperSetInfo, PublishBase,
  ReciteCatalog, ReciteSaveResult, ReciteSubjectInfo, ResourceFile, Sheet, VersionInfo,
  WireSheet, WordItem, WordsResponse,
} from '../../types'
import type { LessonScript } from '../../features/lesson/lesson'
import {
  loadServerSession, serverDeleteFile, serverFavorites, serverFiles, serverLibrary, serverLibraryReset,
  serverLibrarySave, serverMindMap, serverMindMapReset, serverMindMapSave, serverReciteCatalog,
  serverReciteOffline, serverReciteReset, serverReciteSave, serverReciteSubjects, serverReviewEvents, serverReviewPreferences,
  serverReviewPreferencesSave, serverSyncPush, serverUploadFile, serverWordDelete, serverWordSave, serverWords, serverRenameWordTag,
} from './server-api'
import {
  createServerPaperVersion, deleteServerPaperVersion, listServerPaperVersions,
  loadServerLessonScript, loadServerLessonScriptByGid, loadServerPaper, loadServerSets, publishServer,
  restoreServerPaperVersion, saveServerLessonScript, saveServerNote, saveServerRecord, deleteServerSet, serverDedupeMapped,
  saveServerSetOrder, serverRecordDetail, serverRecordList, serverSearchMapped, setServerArchived,
} from '../../features/editor/server-edit'
import type { ServerRecordAnswerInput, ServerRecordInput } from '../../features/editor/server-edit'

/** 由中心服务端托管（/web）时，编辑器直接用服务器会话，不再找手机局域网接口。 */
export function serverMode(): boolean {
  return loadServerSession() !== null
}

function hostedOnServer(): boolean {
  return typeof window !== 'undefined' && window.location.pathname.startsWith('/web')
}

function requireServer(): void {
  if (hostedOnServer() && !loadServerSession()) {
    throw new ApiError('还没有登录服务器：先点工具条「服务器」登录，再刷新这个页面', 401)
  }
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'ApiError'
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init)
  const text = await res.text()
  let data: any = {}
  let isJson = true
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      isJson = false
      data = { error: text }
    }
  }
  if (res.status === 401) {
    // 没登录 / 会话过期（手机改了密码、服务重启过）：整页刷新会落到服务端的登录页。
    // 比在每个调用点弹「需要登录」干净，也不会把半截数据留在界面上。
    window.location.reload()
    throw new ApiError('需要登录', 401)
  }
  if (!res.ok) throw new ApiError(data?.error || `请求失败（${res.status}）`, res.status)
  // 开发服务器对 /api/* 会回落到 index.html：拿到 HTML 说明手机端接口没接上，
  // 不能当成「空题库」继续走下去
  if (!isJson) {
    throw new ApiError('接口返回的不是 JSON：手机端局域网服务可能没开', res.status)
  }
  return data as T
}

const jsonPost = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export interface SetsResponse {
  sets: PaperSetInfo[]
  questionTotal: number
  paperTotal: number
}

export interface PaperResponse {
  publishBase?: PublishBase
  id: number
  title: string
  sheets: Sheet[]
  questionCount: number
  missingAnswers: number
}

export interface PublishResponse {
  ok: boolean
  setId: number
  title: string
  questionCount: number
  /** 组里被禁用的题数（题还在，只是不参与卷面与统计） */
  disabledQuestions?: number
  replaced: boolean
  /** 覆盖发布时存下的旧版（第一次发布为 null） */
  version: VersionInfo | null
  papers: { name: string; questionCount: number }[]
}

/** GET /api/lesson/script：saved=null 表示还没有保存过，前端展示默认大纲草稿。 */
export interface LessonScriptResponse {
  script: (LessonScript & {
    currentContentVersion?: string
    invalidOptionReferences?: string[]
  }) | null
  currentContentVersion?: string
  invalidOptionReferences?: string[]
}

/** 保存讲解脚本的结果 */
export interface LessonSaveResult {
  ok: boolean
  script: LessonScript
}

export interface ResourcesResponse {
  setId: number
  /** 这一组的图片目录，形如 images/12 */
  dir: string
  files: ResourceFile[]
}

/** 一条作答记录（列表项，对应 App 的 records 表） */
export interface RecordInfo {
  id: number
  /** 负数 = 「整组作答」的虚拟卷（-setId） */
  paperId: number
  /** 这轮练习的名字（一般是卷名 / 组名） */
  name: string
  paperName: string
  mode: string
  /** done = 已交卷，ongoing = 进行中，abandoned = 已放弃 */
  status: string
  startedAt: number
  submittedAt: number
  durationSec: number
  total: number
  answered: number
  correct: number
  partial: number
  score: number
  fullScore: number
  /** 待评分 / 待补答案的题数（服务端记录才有） */
  pendingReview?: number
  pendingAnswer?: number
}

/** 逐题明细里的一道题：题面 + 这次作答的结果 */
export interface RecordAnswer {
  /** 题目 id：笔记按它落库（记录本身只读，笔记挂在题上） */
  id: number
  /** 服务端题目 gid：Web 讲解播放器按它读脚本 */
  gid?: string
  no: number
  type: string
  stem: string
  material: string
  options: { key: string; text: string }[]
  answer: string
  analysis: string
  knowledge: string
  /** 这道题的笔记（和 App 共用 notes 表）：解析页 / 记录详情点笔记行就能改 */
  note: string
  userAnswer: string
  /** 客观题判分结果；pending = 还没批（主观题） */
  correct: boolean
  partial: boolean
  pending: boolean
  /** 服务端记录里的待人工评分标记（与 pending 区分：待评是主观题已作答、未确认分） */
  pendingReview?: boolean
  /** 评分修订号：复习事件按它幂等，人工改分后递增 */
  rev?: number
  earned: number
  full: number
  comment?: string
  gradingSource?: string
  gradingVersion?: string
  gradedAt?: number
  answerStateJson?: unknown
  snapshot?: {
    content?: unknown
    contentFingerprint?: string
  } | null
  snapshotFingerprint?: string
}

export interface RecordDetail extends RecordInfo {
  /** Server 记录的稳定 gid；本地记录为空。用于导出作答包，不把数字映射当 gid。 */
  gid?: string
  paperGid?: string
  clientSessionId?: string
  submissionId?: string
  contentFingerprint?: string
  markedJson?: string
  gradingStatus?: string
  answers: RecordAnswer[]
}

/** 全库检索命中：题目本体摘要 + 首个关联卷位置 */
export interface SearchHit {
  id: number
  uid: string
  type: string
  subject: string
  difficulty: number
  stem: string
  snippet: string
  hasAnswer: boolean
  hasAnalysis: boolean
  disabled: boolean
  paperId: number
  paperName: string
  setId: number
  setTitle: string
  position: number
}

export interface SearchResponse {
  total: number
  offset: number
  limit: number
  hits: SearchHit[]
}

export interface DedupeHit {
  questionId: number
  stem: string
  paperId: number
  paperName: string
  position: number
}

export interface DedupeGroup {
  similarity: number
  items: DedupeHit[]
}

export interface DedupeResponse {
  scanned: number
  threshold: number
  groups: DedupeGroup[]
}

export interface SearchParams {
  q?: string
  type?: string
  profile?: string
  subject?: string
  difficulty?: number
  missing?: string
  includeDisabled?: boolean
  setId?: number
  paperId?: number
  offset?: number
  limit?: number
}

function searchQuery(params: SearchParams): string {
  const qs = new URLSearchParams()
  if (params.q) qs.set('q', params.q)
  if (params.type && params.type !== 'all') qs.set('type', params.type)
  if (params.profile && params.profile !== 'all') qs.set('profile', params.profile)
  if (params.subject) qs.set('subject', params.subject)
  if (params.difficulty !== undefined && params.difficulty > 0) qs.set('difficulty', String(params.difficulty))
  if (params.missing && params.missing !== 'all') qs.set('missing', params.missing)
  if (params.includeDisabled) qs.set('includeDisabled', '1')
  if (params.setId && params.setId > 0) qs.set('setId', String(params.setId))
  if (params.paperId && params.paperId > 0) qs.set('paperId', String(params.paperId))
  if (params.offset) qs.set('offset', String(params.offset))
  if (params.limit) qs.set('limit', String(params.limit))
  return qs.toString()
}

export const api = {
  sets: () => (serverMode() ? loadServerSets() : request<SetsResponse>('/api/papers')),

  /**
   * 套卷层级与顺序写服务端：数组次序 = 同级次序，parentId 决定挂在谁下面，
   * 换设备 / 换浏览器都看到同一个层级与次序。
   * 旧的非服务端模式没有地方存顺序，直接放过（拖动仍在本次会话里生效）。
   */
  setsOrder: async (items: { id: number; parentId: number }[]): Promise<void> => {
    if (!serverMode()) return
    await saveServerSetOrder(items)
  },

  paper: (id: number) => (
    serverMode() ? loadServerPaper(id) : request<PaperResponse>(`/api/paper?id=${id}`)
  ),

  publish: (title: string, replace: boolean, sheets: WireSheet[], parentId = 0, base?: PublishBase) => (
    serverMode()
      ? publishServer(title, replace, sheets, parentId, base)
      : request<PublishResponse>('/api/publish', jsonPost({ title, replace, sheets }))
  ),

  upload: async (file: File, setId: number, replacePath?: string): Promise<string> => {
    if (serverMode()) {
      // 服务端媒体按 gid 存放：题目里记下公开可读的 `/v1/files/<id>`，换端口也打得开
      const media = await serverUploadFile(loadServerSession()!, file)
      if (replacePath) {
        const old = mediaIdOf(replacePath)
        if (old) await serverDeleteFile(loadServerSession()!, old).catch(() => {})
      }
      return `/v1/files/${media.id}`
    }
    const name = file.name || `paste-${Date.now()}.png`
    const query = new URLSearchParams({ name, setId: String(setId) })
    if (replacePath) query.set('replace', replacePath)
    const res = await fetch(`/api/image?${query.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    })
    const data = await res.json().catch(() => ({}))
    if (res.status === 401) {
      window.location.reload()
      throw new ApiError('需要登录', 401)
    }
    if (!res.ok) throw new ApiError(data?.error || '图片上传失败', res.status)
    return data.path as string
  },

  imgUrl: (path: string) => {
    // 服务器模式里题目存的是 `/v1/files/<id>`（服务端静态地址），直接把服务地址拼上
    if (path.startsWith('/v1/') || /^https?:\/\//i.test(path)) {
      const s = loadServerSession()
      return /^https?:\/\//i.test(path) ? path : `${s?.baseUrl ?? ''}${path}`
    }
    return `/api/img?p=${encodeURIComponent(path)}`
  },

  /** 一组已上传的图片（服务器模式按账号列全部媒体） */
  resources: (setId: number) => (
    serverMode()
      ? serverFiles(loadServerSession()!, 'image').then((files) => ({
        setId,
        // 服务端媒体不按组切目录，资源面板只用来查看 / 删除
        dir: '服务端媒体',
        files: files.map((file) => ({
          path: `/v1/files/${file.id}`,
          name: file.name,
          size: file.bytes,
          mtime: file.createdAt,
        })),
      }))
      : request<ResourcesResponse>(`/api/resources?setId=${setId}`)
  ),

  deleteResource: async (path: string) => {
    if (serverMode()) {
      const id = mediaIdOf(path)
      if (id) await serverDeleteFile(loadServerSession()!, id)
      return { ok: true, path }
    }
    return request<{ ok: boolean; path: string }>(
      `/api/resource?p=${encodeURIComponent(path)}`,
      { method: 'DELETE' },
    )
  },

  /**
   * 把老的散图整理进 `images/<组编号>/`，改写题库里的图片路径并返回统计。
   * `setId = 0` 表示全库整理（MCP / 调试脚本用）。
   */
  migrateImages: (setId: number) => (
    serverMode()
      // 服务端媒体本就按账号集中存放，没有「散图目录」需要整理
      ? Promise.resolve({
        ok: true, sets: 0, questions: 0, updated: 0, moved: 0,
        reused: 0, missing: 0, orphans: 0,
      } as MigrationReport)
      : request<MigrationReport>('/api/images/migrate', jsonPost({ setId }))
  ),

  /**
   * 单卷版本存档：列表 / 手动存一版 / 恢复 / 删除。
   *
   * 存档挂在服务端 `paper_versions` 上，以卷为单位；本地模式没有快照，
   * 列表返回空，写操作直接报错，避免按钮点出假成功。
   */
  paperVersions: (paperGid: string, limit = 20) => (
    serverMode()
      ? listServerPaperVersions(paperGid, limit)
      : Promise.resolve({ versions: [] as VersionInfo[] })
  ),

  createPaperVersion: (paperGid: string) =>
    serverMode()
      ? createServerPaperVersion(paperGid)
      : Promise.reject(new ApiError('版本存档只在服务器模式下可用', 400)),

  restorePaperVersion: (paperGid: string, versionId: string) =>
    serverMode()
      ? restoreServerPaperVersion(paperGid, versionId)
      : Promise.reject(new ApiError('版本恢复只在服务器模式下可用', 400)),

  deletePaperVersion: (paperGid: string, versionId: string) =>
    serverMode()
      ? deleteServerPaperVersion(paperGid, versionId)
      : Promise.reject(new ApiError('版本删除只在服务器模式下可用', 400)),

  /** 某组的历史版本；服务器模式暂无整组版本存档（单卷版本走 paperVersions） */
  versions: (title?: string) => (
    serverMode()
      ? Promise.resolve({ versions: [] as VersionInfo[] })
      : request<{ versions: VersionInfo[] }>(
        '/api/versions' + (title ? `?title=${encodeURIComponent(title)}` : ''),
      )
  ),

  /**
   * 删一整组。登录会话本身就是写权限的边界，确认后直接删。
   */
  deleteSet: (setId: number) => {
    if (serverMode()) return deleteServerSet(setId)
    requireServer()
    return Promise.reject(new ApiError('删除题库组要先登录服务器', 401))
  },

  /**
   * 归档 / 恢复一整组。归档只是「收起来」：题目、作答记录都留着，
   * 随时能恢复，所以这一步不需要额外确认。
   */
  archiveSet: (setId: number, archived: boolean) => (
    serverMode()
      ? setServerArchived(setId, archived)
      : request<{ ok: boolean; setId: number; title: string; archived: boolean }>(
        '/api/archive/set',
        jsonPost({ setId, archived }),
      )
  ),

  /* ------------ 全库检索 / 查重 ------------ */

  /** 全库检索：手机模式走本机 SQL，服务器模式走 `/v1/search` */
  search: (params: SearchParams) => {
    requireServer()
    if (serverMode()) return serverSearchMapped(params)
    const qs = searchQuery(params)
    return request<SearchResponse>('/api/search' + (qs ? `?${qs}` : ''))
  },

  /** 题干查重：只返回疑似重复组，供人工确认，不自动合并 / 删除 */
  dedupe: (opts: {
    paperId?: number
    setId?: number
    threshold?: number
    includeDisabled?: boolean
  } = {}) => {
    requireServer()
    if (serverMode()) return serverDedupeMapped(opts)
    const qs = new URLSearchParams()
    if (opts.paperId && opts.paperId > 0) qs.set('paperId', String(opts.paperId))
    if (opts.setId && opts.setId > 0) qs.set('setId', String(opts.setId))
    if (opts.threshold) qs.set('threshold', String(opts.threshold))
    if (opts.includeDisabled) qs.set('includeDisabled', '1')
    const s = qs.toString()
    return request<DedupeResponse>('/api/dedupe' + (s ? `?${s}` : ''))
  },

  /* ------------ 作答记录（只读） ------------ */

  /** 全库最近的作答记录；服务器模式走 `/v1/records` */
  records: (setId?: number) =>
    serverMode()
      ? serverRecordList()
      : request<{ records: RecordInfo[]; total: number }>(
        '/api/records' + (setId && setId > 0 ? `?setId=${setId}` : ''),
      ),

  /** 一次作答的逐题明细：用户答案、标准答案、对错、得分，按卷面顺序 */
  record: (id: number) =>
    serverMode() ? serverRecordDetail(id) : request<RecordDetail>(`/api/record?id=${id}`),

  /* ------------ 复习事件 / 偏好（Task 10） ------------ */

  favorites: () => {
    requireServer()
    const session = loadServerSession()
    if (!session) return Promise.reject(new ApiError('当前不是服务端模式', 400))
    return serverFavorites(session)
  },

  reviewEvents: (sinceSeq = 0, limit = 1000) => {
    requireServer()
    const session = loadServerSession()
    if (!session) return Promise.reject(new ApiError('当前不是服务端模式', 400))
    return serverReviewEvents(session, sinceSeq, limit)
  },

  reviewPreferences: () => {
    requireServer()
    const session = loadServerSession()
    if (!session) return Promise.reject(new ApiError('当前不是服务端模式', 400))
    return serverReviewPreferences(session)
  },

  reviewPreferencesSave: (preferences: Record<string, string>) => {
    requireServer()
    const session = loadServerSession()
    if (!session) return Promise.reject(new ApiError('当前不是服务端模式', 400))
    return serverReviewPreferencesSave(session, preferences)
  },

  /** 通用同步上行：复习事件与后续跨端实体都走这里。 */
  syncPush: (items: {
    entity: string
    gid: string
    op: string
    baseRev: number
    payload: unknown
  }[]) => {
    requireServer()
    const session = loadServerSession()
    if (!session) return Promise.reject(new ApiError('当前不是服务端模式', 400))
    return serverSyncPush(session, items)
  },

  /** Web 练习交卷：把记录与逐题结果上行到服务端（只有服务端模式支持）。 */
  recordSave: (
    record: ServerRecordInput,
    answers: ServerRecordAnswerInput[],
    opts: { recordGid?: string; baseRev?: number } = {},
  ) => {
    requireServer()
    if (!serverMode()) return Promise.reject(new Error('当前不是服务端模式，无法写入作答记录'))
    return saveServerRecord(record, answers, opts)
  },

  /**
   * 写一道题的笔记。笔记挂在题目 id 上，和 App 答题页 / 解析页共用 `notes` 表；
   * 服务器模式走同步上行（按题目 gid 合并）。
   */
  note: (questionId: number, note: string) => {
    requireServer()
    return serverMode()
      ? saveServerNote(questionId, note)
      : request<{ ok: boolean; note: string }>('/api/note', jsonPost({ questionId, note }))
  },

  /* ------------ 单题人工讲解（只读共用脚本；个人状态 / 笔迹不经过这里） ------------ */

  lessonScript: (questionId: number) => (
    serverMode()
      ? loadServerLessonScript(questionId)
      : request<LessonScriptResponse>(`/api/lesson/script?questionId=${questionId}`)
  ),

  /** 按服务端 gid 读讲解脚本：记录详情 / 跨组题目用。 */
  lessonScriptByGid: (questionGid: string) => (
    serverMode()
      ? loadServerLessonScriptByGid(questionGid)
      : Promise.resolve({ script: null } as LessonScriptResponse)
  ),

  /** 保存讲解脚本：校验通过后直接写库。 */
  lessonScriptSave: (questionId: number, script: LessonScript) => (
    serverMode()
      ? saveServerLessonScript(questionId, script)
      : request<LessonSaveResult>('/api/lesson/script', jsonPost({ questionId, script }))
  ),

  /* ------------ 背诵词库（政治 / 常识） ------------ */

  reciteOffline: () => serverMode() ? serverReciteOffline(loadServerSession()!) : null,
  reciteSubjects: () => (
    serverMode()
      ? serverReciteSubjects(loadServerSession()!)
      : request<{ subjects: ReciteSubjectInfo[] }>('/api/recite/subjects')
  ),

  reciteCatalog: (subject: string) => (
    serverMode()
      ? serverReciteCatalog(loadServerSession()!, subject)
      : request<ReciteCatalog>(`/api/recite/catalog?subject=${encodeURIComponent(subject)}`)
  ),

  /** 整份保存背诵词库 */
  reciteSave: (payload: Partial<ReciteCatalog> & { subject: string }) => (
    serverMode()
      ? serverReciteSave(loadServerSession()!, payload)
      : request<ReciteSaveResult>('/api/recite/save', jsonPost(payload))
  ),

  reciteReset: (subject: string) => (
    serverMode()
      ? serverReciteReset(loadServerSession()!, subject)
      : request<ReciteSaveResult>('/api/recite/reset', jsonPost({ subject }))
  ),

  /* ------------ 思维导图（整份读、整份写） ------------ */

  mindmap: () => (
    serverMode()
      ? serverMindMap(loadServerSession()!)
      : request<MindMapCatalog>('/api/mindmap')
  ),

  /** 整份保存导图 */
  mindmapSave: (payload: MindMapCatalog) => (
    serverMode()
      ? serverMindMapSave(loadServerSession()!, payload)
      : request<MindMapSaveResult>('/api/mindmap/save', jsonPost(payload))
  ),

  mindmapReset: () => (
    serverMode()
      ? serverMindMapReset(loadServerSession()!)
      : request<MindMapSaveResult>('/api/mindmap/reset', jsonPost({}))
  ),

  /* ------------ 政治理论大纲（统一库，整份读整份写） ------------ */

  library: () => (
    serverMode()
      ? serverLibrary(loadServerSession()!)
      : request<LibraryCatalog>('/api/library')
  ),

  /** 整份保存大纲 */
  librarySave: (payload: LibraryCatalog) => (
    serverMode()
      ? serverLibrarySave(loadServerSession()!, payload)
      : request<LibrarySaveResult>('/api/library/save', jsonPost(payload))
  ),

  libraryReset: () => (
    serverMode()
      ? serverLibraryReset(loadServerSession()!)
      : request<LibrarySaveResult>('/api/library/reset', jsonPost({}))
  ),

  /* ------------ 词库（词条 CRUD） ------------ */

  words: (opts: { q?: string; category?: string; tag?: string } = {}) => {
    const qs = new URLSearchParams()
    if (opts.q) qs.set('q', opts.q)
    if (opts.category && opts.category !== 'all') qs.set('category', opts.category)
    if (opts.tag && opts.tag !== 'all') qs.set('tag', opts.tag)
    const s = qs.toString()
    return serverMode()
      ? serverWords(loadServerSession()!, opts)
      : request<WordsResponse>('/api/words' + (s ? `?${s}` : ''))
  },

  renameWordTag: (old: string, name: string) => serverRenameWordTag(loadServerSession()!, old, name),

  wordSave: (w: Partial<WordItem>) => (
    serverMode()
      ? serverWordSave(loadServerSession()!, w)
      : request<WordItem>('/api/word', jsonPost(w))
  ),

  wordDelete: (id: number) => (
    serverMode()
      ? serverWordDelete(loadServerSession()!, id)
      : request<{ ok: boolean; id: number }>(`/api/word?id=${id}`, { method: 'DELETE' })
  ),
}

export type { EditorPaper }

/** 从服务端媒体地址里取出文件 id：`/v1/files/<id>` 或完整 URL 都认。 */
function mediaIdOf(path: string): string {
  const match = /\/v1\/files\/([^/?#]+)/.exec(path)
  return match ? decodeURIComponent(match[1]) : ''
}
