/**
 * 离线内容包：版本检查、下载队列、校验与原子安装。
 *
 * 只负责「内容包」；成绩、草稿、复习事件等用户数据由 offline-db 的 records /
 * outbox / tombstones 独立保存。删除下载内容不会删除它们。
 */
import { reactive } from 'vue'
import { hasContentUpdate } from '@fenbi/contracts/offline'
import type { ContentVersion, OfflineManifest, OfflineResource } from '@fenbi/contracts/offline'
import {
  currentOfflineOwner, deletePaperContent, discardStagedPackage, getPackage, installStagedPackage,
  listPackagesByScope, manifestFromDetail, ownerKey, packageId, paperDeletionImpact,
  remoteVersionForUpdate, savePackage, stagePackage, updatePackage, OfflineDataError,
} from './offline-db'
import type { CachedMedia, OfflineOwner, OfflinePackage, OfflineScope } from './offline-db'
import { idOfGid, loadServerSession, serverPaper } from '../../shared/api/server-api'
import type { ServerPaper } from '../../shared/api/server-api'
import { mapServerQuestion } from '../editor/server-edit'
import type { Sheet } from '../../types'

export interface ContentVersionEntry extends ContentVersion {
  gid: string
  paperGid?: string
  setGid?: string
}

export interface ContentVersionsResponse {
  papers: ContentVersionEntry[]
  sets: ContentVersionEntry[]
  libraries: ContentVersionEntry[]
  serverTime?: number
  etag?: string
  notModified: boolean
}

export interface ContentVersionsQuery {
  paperGid?: string
  setGid?: string
  libraryGid?: string
  includeHash?: boolean
}

export interface OfflineContentProvider {
  paper(gid: string, signal?: AbortSignal): Promise<ServerPaper>
  version?(gid: string, scope: OfflineScope): Promise<ContentVersion | undefined>
  media?(url: string, signal?: AbortSignal): Promise<Blob>
}

export interface OfflineDownloadRequest {
  scope: OfflineScope
  gid: string
  setId?: number
  setGid?: string
  setTitle?: string
  title?: string
  /** 已从 /v1/content/versions 拿到的版本；缺省时下载后再由调用方检查更新。 */
  version?: ContentVersion
  /** 重新下载已安装内容（内容更新或修复）。 */
  force?: boolean
}

export type OfflineTaskStatus =
  | 'queued' | 'downloading' | 'verifying' | 'installing'
  | 'downloaded' | 'failed' | 'cancelled'

export interface OfflineDownloadTask {
  key: string
  owner: string
  request: OfflineDownloadRequest
  status: OfflineTaskStatus
  loaded: number
  total: number
  attempts: number
  error?: string
  errorCode?: string
  updatedAt: number
}

export const offlineDownloads = reactive({
  tasks: [] as OfflineDownloadTask[],
  running: false,
})

const queue = new Map<string, OfflineDownloadRequest>()
const cancelled = new Set<string>()
const controllers = new Map<string, AbortController>()

const VERSIONS_ETAG_KEY = 'qbank-offline-versions-etag'

function requireSession() {
  const session = loadServerSession()
  if (!session) throw new OfflineDataError('unauthorized', '离线内容需要先登录服务端')
  return session
}

/* ------------------------------------------------------------------ 版本检查 */

export async function fetchContentVersions(
  query: ContentVersionsQuery = {},
  opts: { etag?: string; signal?: AbortSignal } = {},
): Promise<ContentVersionsResponse> {
  const session = requireSession()
  const params = new URLSearchParams()
  if (query.paperGid) params.set('paperGid', query.paperGid)
  if (query.setGid) params.set('setGid', query.setGid)
  if (query.libraryGid) params.set('libraryGid', query.libraryGid)
  if (query.includeHash !== false) params.set('includeHash', 'true')
  const etag = opts.etag ?? (() => {
    try { return localStorage.getItem(VERSIONS_ETAG_KEY) || '' } catch { return '' }
  })()
  let response: Response
  try {
    response = await fetch(`${session.baseUrl}/v1/content/versions?${params.toString()}`, {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${session.token}`,
        ...(etag ? { 'if-none-match': etag } : {}),
      },
      signal: opts.signal,
    })
  } catch {
    throw new OfflineDataError('offline', '连不上服务器：无法检查内容版本')
  }
  if (response.status === 304) {
    return { papers: [], sets: [], libraries: [], etag, notModified: true }
  }
  const body = await response.json().catch(() => null) as {
    papers?: ContentVersionEntry[]
    sets?: ContentVersionEntry[]
    libraries?: ContentVersionEntry[]
    serverTime?: number
    error?: { message?: string }
  } | null
  if (!response.ok) {
    throw new OfflineDataError(
      response.status === 401 ? 'unauthorized' : 'server_unavailable',
      body?.error?.message || `读取内容版本失败（${response.status}）`,
    )
  }
  const nextEtag = response.headers.get('etag') || ''
  if (nextEtag) {
    try { localStorage.setItem(VERSIONS_ETAG_KEY, nextEtag) } catch { /* 非关键 */ }
  }
  return {
    papers: body?.papers ?? [],
    sets: body?.sets ?? [],
    libraries: body?.libraries ?? [],
    serverTime: body?.serverTime,
    etag: nextEtag || etag,
    notModified: false,
  }
}

export function versionEntryOf(
  versions: ContentVersionsResponse,
  gid: string,
): ContentVersionEntry | undefined {
  return versions.papers.find((row) => row.gid === gid)
    ?? versions.papers.find((row) => row.paperGid === gid)
}

/** 把轻量目录写到已安装包上，供首页显示「可更新」。 */
export async function markContentUpdates(
  owner: OfflineOwner | string = currentOfflineOwner(),
  versions?: ContentVersionsResponse,
): Promise<OfflinePackage[]> {
  const rows = await listPackagesByScope(owner, 'paper')
  // 304 的空数组表示没有新版本清单，不能据此清除上一次检查留下的更新提示。
  if (!versions || versions.notModified) return rows
  const changed: OfflinePackage[] = []
  for (const pkg of rows) {
    const remote = versionEntryOf(versions, pkg.gid)
    if (!remote) continue
    pkg.remoteVersion = remote
    if (hasContentUpdate(remote, remoteVersionForUpdate(pkg))) {
      pkg.updateStatus = 'available'
      changed.push(pkg)
    } else if (pkg.updateStatus === 'available') {
      pkg.updateStatus = undefined
    }
    await updatePackage(pkg)
  }
  return rows
}

export async function installedPackages(
  owner: OfflineOwner | string = currentOfflineOwner(),
  setId?: number,
): Promise<OfflinePackage[]> {
  return listPackagesByScope(owner, 'paper', setId)
}

export async function installedPackage(
  owner: OfflineOwner | string,
  gid: string,
): Promise<OfflinePackage | null> {
  return getPackage(owner, 'paper', gid)
}

/**
 * 删除离线试卷内容。默认保留成绩、草稿、复习事件与 outbox；
 * 调用方应先用 [removalImpact] 把未同步数量明确告知用户。
 */
export async function removeDownloadedPaper(
  paperGid: string,
  owner: OfflineOwner | string = currentOfflineOwner(),
): Promise<{ pendingOutbox: number }> {
  const pkg = await getPackage(owner, 'paper', paperGid)
  if (!pkg) return { pendingOutbox: 0 }
  const impact = await paperDeletionImpact(owner, pkg)
  await deletePaperContent(owner, paperGid, { acknowledgePending: true })
  return { pendingOutbox: impact.pendingOutbox }
}

export async function removalImpact(
  paperGid: string,
  owner: OfflineOwner | string = currentOfflineOwner(),
): Promise<{ records: number; pendingOutbox: number }> {
  const pkg = await getPackage(owner, 'paper', paperGid)
  if (!pkg) return { records: 0, pendingOutbox: 0 }
  return paperDeletionImpact(owner, pkg)
}

/* ------------------------------------------------------------------ 下载队列 */

function taskKey(owner: string, request: OfflineDownloadRequest): string {
  return packageId(owner, request.scope, request.gid)
}

function taskOf(key: string): OfflineDownloadTask | undefined {
  return offlineDownloads.tasks.find((task) => task.key === key)
}

function upsertTask(task: OfflineDownloadTask, index = -1): void {
  if (index < 0) index = offlineDownloads.tasks.findIndex((row) => row.key === task.key)
  if (index >= 0) offlineDownloads.tasks.splice(index, 1, task)
  else offlineDownloads.tasks.push(task)
}

/**
 * 入队单卷、分组、多选和背诵范围。重复 gid / 正在下载 / 已下载（未 force）
 * 的请求会被合并，不会产生第二份内容包。
 */
export async function enqueueDownloads(
  requests: OfflineDownloadRequest[],
  owner: OfflineOwner | string = currentOfflineOwner(),
  opts: { autoStart?: boolean } = {},
): Promise<OfflineDownloadTask[]> {
  const ownerId = typeof owner === 'string' ? owner : ownerKey(owner)
  const accepted: OfflineDownloadTask[] = []
  for (const request of requests) {
    if (!request.gid) continue
    const key = taskKey(ownerId, request)
    if (queue.has(key)) continue
    const running = taskOf(key)
    if (running && ['queued', 'downloading', 'verifying', 'installing'].includes(running.status)) continue
    const existing = await getPackage(ownerId, request.scope, request.gid)
    if (existing?.status === 'downloaded' && !request.force) continue
    const now = Date.now()
    const task: OfflineDownloadTask = {
      key,
      owner: ownerId,
      request,
      status: 'queued',
      loaded: 0,
      total: 0,
      attempts: existing?.attempts ?? 0,
      updatedAt: now,
    }
    queue.set(key, request)
    cancelled.delete(key)
    upsertTask(task)
    accepted.push(task)
  }
  if (accepted.length && opts.autoStart !== false) void runDownloadQueue(ownerId)
  return accepted
}

export async function enqueuePaperDownload(
  paperGid: string,
  opts: Omit<OfflineDownloadRequest, 'scope' | 'gid'> = {},
  owner: OfflineOwner | string = currentOfflineOwner(),
): Promise<OfflineDownloadTask[]> {
  return enqueueDownloads([{ scope: 'paper', gid: paperGid, ...opts }], owner)
}

/** 分组下载：逐卷入队，去重规则同单卷。 */
export async function enqueueGroupDownload(
  papers: { gid: string; title?: string; version?: ContentVersion }[],
  opts: { setId?: number; setGid?: string; setTitle?: string; force?: boolean } = {},
  owner: OfflineOwner | string = currentOfflineOwner(),
): Promise<OfflineDownloadTask[]> {
  return enqueueDownloads(papers.map((paper) => ({
    scope: 'paper' as const,
    gid: paper.gid,
    title: paper.title,
    version: paper.version,
    setId: opts.setId,
    setGid: opts.setGid,
    setTitle: opts.setTitle,
    force: opts.force,
  })), owner)
}

/**
 * 背诵范围沿用同一队列与安装事务；调用方需提供 recite 范围的 provider，
 * 避免在缺少背诵详情接口时静默下载空包。
 */
export async function enqueueReciteDownload(
  gid: string,
  opts: Omit<OfflineDownloadRequest, 'scope' | 'gid'> = {},
  owner: OfflineOwner | string = currentOfflineOwner(),
): Promise<OfflineDownloadTask[]> {
  return enqueueDownloads([{ scope: 'recite', gid, ...opts }], owner)
}

export function cancelDownload(key: string): void {
  cancelled.add(key)
  queue.delete(key)
  const controller = controllers.get(key)
  if (controller) controller.abort()
  const task = taskOf(key)
  if (task) {
    task.status = 'cancelled'
    task.updatedAt = Date.now()
  }
}

export async function retryDownload(
  key: string,
  owner: OfflineOwner | string = currentOfflineOwner(),
): Promise<OfflineDownloadTask | null> {
  const task = taskOf(key)
  if (!task) return null
  task.status = 'queued'
  task.error = undefined
  task.errorCode = undefined
  task.attempts += 1
  task.updatedAt = Date.now()
  cancelled.delete(key)
  queue.set(key, task.request)
  void runDownloadQueue(typeof owner === 'string' ? owner : ownerKey(owner))
  return task
}

export function downloadTaskOf(key: string): OfflineDownloadTask | undefined {
  return taskOf(key)
}

export function pendingDownloadCount(): number {
  return offlineDownloads.tasks.filter((task) =>
    ['queued', 'downloading', 'verifying', 'installing'].includes(task.status)).length
}

export async function runDownloadQueue(
  owner: OfflineOwner | string = currentOfflineOwner(),
  provider: OfflineContentProvider = defaultProvider(),
): Promise<void> {
  if (offlineDownloads.running) return
  const ownerId = typeof owner === 'string' ? owner : ownerKey(owner)
  offlineDownloads.running = true
  try {
    while (queue.size) {
      const first = queue.entries().next().value as [string, OfflineDownloadRequest] | undefined
      if (!first) break
      const [key, request] = first
      queue.delete(key)
      if (cancelled.has(key)) continue
      await downloadOne(ownerId, key, request, provider)
    }
  } finally {
    offlineDownloads.running = false
  }
}

function validateDetail(detail: ServerPaper, scope: OfflineScope): void {
  if (!detail || typeof detail !== 'object' || typeof detail.gid !== 'string' || !detail.gid) {
    throw new OfflineDataError('invalid_payload', '服务端返回的试卷缺少 gid')
  }
  if (!Array.isArray(detail.questions)) {
    throw new OfflineDataError('invalid_payload', `离线${scope === 'paper' ? '试卷' : '背诵内容'}缺少题目列表`)
  }
  for (const question of detail.questions) {
    if (!question || typeof question.gid !== 'string' || !question.gid) {
      throw new OfflineDataError('invalid_payload', '题目缺少稳定 gid，无法安装离线包')
    }
  }
}

async function downloadOne(
  owner: string,
  key: string,
  request: OfflineDownloadRequest,
  provider: OfflineContentProvider,
): Promise<void> {
  const index = offlineDownloads.tasks.findIndex((task) => task.key === key)
  const task = index >= 0 ? offlineDownloads.tasks[index] : null
  if (!task) return
  const controller = new AbortController()
  controllers.set(key, controller)
  const existing = await getPackage(owner, request.scope, request.gid)
  let stagingId = ''
  try {
    task.status = 'downloading'
    task.updatedAt = Date.now()
    const detail = await provider.paper(request.gid, controller.signal)
    if (cancelled.has(key) || controller.signal.aborted) throw cancelledError()
    validateDetail(detail, request.scope)

    task.status = 'verifying'
    task.updatedAt = Date.now()
    const version = request.version ?? await provider.version?.(request.gid, request.scope) ?? {
      contentRev: Number(detail.contentRev || 0),
      rev: Number(detail.rev || 0),
    }
    const cached = await cacheResources(owner, detail, provider, controller.signal)
    if (cancelled.has(key) || controller.signal.aborted) throw cancelledError()
    const sheet = sheetFromPaperDetail(detail)
    const manifest = manifestFromDetail({
      scope: request.scope,
      gid: request.gid,
      detail,
      version,
      resources: cached.resources,
      sizeBytes: cached.resources.reduce((sum, item) => sum + item.sizeBytes, 0),
      subject: detail.profile,
    })
    const pkg: OfflinePackage = {
      id: packageId(owner, request.scope, request.gid),
      owner,
      scope: request.scope,
      gid: request.gid,
      setId: request.setId ?? existing?.setId,
      setTitle: request.setTitle ?? existing?.setTitle,
      title: request.title || detail.name || request.gid,
      manifest,
      detail,
      sheet,
      status: 'verifying',
      progress: { loaded: manifest.sizeBytes ?? 0, total: manifest.sizeBytes ?? 0 },
      attempts: task.attempts,
      createdAt: existing?.createdAt ?? Date.now(),
      updatedAt: Date.now(),
      missingMedia: cached.missing.length ? cached.missing : undefined,
      remoteVersion: request.version,
      setGid: request.setGid ?? existing?.setGid,
    }
    stagingId = await stagePackage({ pkg, detail, sheet, manifest, media: cached.media })
    if (cancelled.has(key)) throw cancelledError()

    task.status = 'installing'
    task.updatedAt = Date.now()
    await installStagedPackage(stagingId)
    stagingId = ''
    task.status = 'downloaded'
    task.loaded = manifest.sizeBytes ?? 0
    task.total = manifest.sizeBytes ?? 0
    task.error = undefined
    task.errorCode = undefined
    task.updatedAt = Date.now()
  } catch (error) {
    if (stagingId) await discardStagedPackage(stagingId).catch(() => {})
    const code = error instanceof OfflineDataError ? error.code
      : controller.signal.aborted ? 'cancelled' : 'unknown'
    const message = error instanceof Error ? error.message : '下载失败'
    if (code === 'cancelled') {
      task.status = 'cancelled'
    } else {
      task.status = 'failed'
      task.error = message
      task.errorCode = code
      // 旧包保持 downloaded 不动；只记录更新失败，便于下次继续用旧内容。
      if (existing) {
        existing.updateStatus = 'failed'
        existing.lastError = message
        await updatePackage(existing).catch(() => {})
      }
    }
    task.updatedAt = Date.now()
  } finally {
    controllers.delete(key)
    cancelled.delete(key)
  }
}

function cancelledError(): OfflineDataError {
  return new OfflineDataError('cancelled', '下载已取消')
}

function defaultProvider(): OfflineContentProvider {
  return {
    async paper(gid, signal) {
      const session = requireSession()
      return serverPaperWithSignal(session, gid, signal)
    },
    media: defaultMediaFetcher,
  }
}

async function serverPaperWithSignal(
  session: ReturnType<typeof requireSession>,
  gid: string,
  signal?: AbortSignal,
): Promise<ServerPaper> {
  if (!signal) return serverPaper(session, gid, '/v1')
  const response = await fetch(`${session.baseUrl}/v1/papers/${encodeURIComponent(gid)}`, {
    headers: { accept: 'application/json', authorization: `Bearer ${session.token}` },
    signal,
  })
  if (!response.ok) {
    throw new OfflineDataError(
      response.status === 401 ? 'unauthorized' : 'server_unavailable',
      `读取试卷失败（${response.status}）`,
    )
  }
  return await response.json() as ServerPaper
}

/* ------------------------------------------------------------------ 内容映射 */

export function sheetFromPaperDetail(detail: ServerPaper): Sheet {
  return {
    id: idOfGid(detail.gid),
    name: detail.name,
    profile: detail.profile,
    configJson: detail.configJson as never,
    sourceKind: detail.sourceKind,
    examYear: detail.examYear,
    examRegion: detail.examRegion,
    contentRev: detail.contentRev,
    durationMin: detail.durationMin,
    totalScore: detail.totalScore,
    questions: detail.questions.map((question) => mapServerQuestion(question,detail.gid)),
    serverGid: detail.gid,
  } as Sheet
}

/**
 * paper-store 的断网兜底：按 setId 取已安装的卷。没有安装内容时返回 null，
 * 由调用方给出「未下载」的明确提示，而不是展示空卷。
 */
export async function offlinePaperResponse(
  setId: number,
  owner: OfflineOwner | string = currentOfflineOwner(),
): Promise<{ id: number; title: string; sheets: Sheet[]; questionCount: number; missingAnswers: number } | null> {
  const packages = (await listPackagesByScope(owner, 'paper', setId))
    .filter((pkg) => pkg.status === 'downloaded')
  if (!packages.length) return null
  const sheets: Sheet[] = []
  for (const pkg of packages) {
    const sheet = pkg.sheet as Sheet | undefined
    if (sheet) sheets.push(sheet)
  }
  if (!sheets.length) return null
  return {
    id: setId,
    title: packages[0].setTitle || sheets[0].name,
    sheets,
    questionCount: sheets.reduce((sum, sheet) =>
      sum + sheet.questions.filter((question) => !question.disabled).length, 0),
    missingAnswers: 0,
  }
}

/* ------------------------------------------------------------------ 媒体缓存 */

const URL_PATTERN = /(?:src|href)=["']([^"']+)["']|!\[[^\]]*\]\(([^)]+)\)/g

export function resourceUrlsOf(detail: unknown): string[] {
  const text = JSON.stringify(detail ?? '')
  const urls = new Set<string>()
  for (const match of text.matchAll(URL_PATTERN)) {
    const raw = String(match[1] || match[2] || '').trim()
    if (!raw || raw.startsWith('data:') || raw.startsWith('blob:')) continue
    if (!/^(https?:\/\/|\/)/i.test(raw)) continue
    urls.add(raw)
  }
  return [...urls]
}

function resourceKindOf(url: string): OfflineResource['kind'] {
  const path = url.split('?')[0].toLowerCase()
  if (/\.(mp3|wav|m4a|aac|ogg)$/.test(path)) return 'audio'
  if (/\.(mp4|webm|mov|m4v)$/.test(path)) return 'video'
  if (/\.(png|jpe?g|gif|webp|svg|bmp)$/.test(path)) return 'image'
  return 'file'
}

async function cacheResources(
  owner: string,
  detail: ServerPaper,
  provider: OfflineContentProvider,
  signal: AbortSignal,
): Promise<{ resources: OfflineResource[]; media: CachedMedia[]; missing: string[] }> {
  const resources: OfflineResource[] = []
  const media: CachedMedia[] = []
  const missing: string[] = []
  for (const url of resourceUrlsOf(detail)) {
    if (signal.aborted) throw cancelledError()
    try {
      const blob = provider.media
        ? await provider.media(url, signal)
        : await defaultMediaFetcher(url, signal)
      const sha256 = await sha256Blob(blob)
      if (!sha256) {
        missing.push(url)
        continue
      }
      resources.push({
        kind: resourceKindOf(url),
        url,
        sha256,
        sizeBytes: blob.size,
      })
      media.push({
        id: `${owner}::${sha256}`,
        owner,
        sha256,
        url,
        kind: resourceKindOf(url),
        blob,
        sizeBytes: blob.size,
        installedAt: Date.now(),
      })
    } catch {
      // 媒体失败不阻断纯文本学习；安装后由 missingMedia 提示。
      missing.push(url)
    }
  }
  return { resources, media, missing }
}

async function defaultMediaFetcher(url: string, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new OfflineDataError('server_unavailable', `媒体读取失败（${response.status}）`)
  return response.blob()
}

async function sha256Blob(blob: Blob): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return null
  const digest = await subtle.digest('SHA-256', await blob.arrayBuffer())
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export type { OfflineManifest, OfflineResource, ContentVersion }
