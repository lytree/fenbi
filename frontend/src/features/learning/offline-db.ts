import {backendStorage} from '../../shared/api/web-state'
/**
 * Web/桌面离线数据的唯一 IndexedDB 事实源。
 *
 * 独立于既有 `qbank-exam` 草稿库：升级或删除内容包都不会触碰草稿、复习
 * localStorage、收藏或笔记。试卷正文先写 staging，校验完成后在同一个事务里
 * 切换 packages 并写入 media；outbox 与本地成绩也使用确定性 gid 去重。
 */
import {
  OFFLINE_SCHEMA_VERSION, OFFLINE_CONTRACT_VERSION, assertOfflineManifest,
  fingerprintContent,
} from '@fenbi/contracts/offline'
import type { OfflineManifest, OfflineResource, ContentVersion } from '@fenbi/contracts/offline'

export const OFFLINE_DB_NAME = 'qbank-offline'
export const OFFLINE_DB_VERSION = 2
export const OFFLINE_STORES = [
  'packages', 'media', 'staging', 'catalogs', 'records', 'outbox', 'tombstones',
  'studySessions', 'studyOutbox', 'studyMeta',
] as const

export type OfflineScope = 'paper' | 'recite'
export type OutboxStatus = 'pending' | 'syncing' | 'failed' | 'conflict' | 'synced'
export type LocalSyncState = 'local-only' | 'pending' | 'syncing' | 'failed' | 'conflict' | 'synced'

export interface OfflineOwner {
  baseUrl: string
  account: string
}

export interface PackageProgress {
  loaded: number
  total: number
}

export interface OfflinePackage {
  /** owner::scope::gid */
  id: string
  owner: string
  scope: OfflineScope
  gid: string
  setId?: number
  setTitle?: string
  title: string
  manifest: OfflineManifest
  /** 原始详情，供审计/重新映射；不包含 Vue reactive 代理。 */
  detail: unknown
  /** 映射成现有 Sheet 的可直接打开版本。 */
  sheet?: unknown
  status: 'queued' | 'downloading' | 'verifying' | 'installing' | 'downloaded' | 'failed' | 'cancelled' | 'incomplete'
  progress: PackageProgress
  errorCode?: string
  errorMessage?: string
  attempts: number
  createdAt: number
  updatedAt: number
  /** 轻量目录最近一次看到的远端版本，不代表已安装。 */
  remoteVersion?: ContentVersion
  setGid?: string
  updateStatus?: 'available' | 'failed'
  lastError?: string
  /** 本次安装时未取到的媒体；纯文本仍可学习，但必须显式提示。 */
  missingMedia?: string[]
}

export interface StagedPackage {
  id: string
  packageId: string
  owner: string
  scope: OfflineScope
  gid: string
  setId?: number
  setTitle?: string
  title: string
  manifest: OfflineManifest
  detail: unknown
  sheet?: unknown
  media: CachedMedia[]
  createdAt: number
}

export interface CachedMedia {
  /** owner::sha256 */
  id: string
  owner: string
  sha256: string
  url: string
  kind: OfflineResource['kind']
  blob: Blob
  sizeBytes: number
  installedAt: number
}

export interface OfflineRecord {
  /** owner::recordGid */
  id: string
  owner: string
  gid: string
  clientSessionId: string
  paperGid: string
  status: string
  syncState: LocalSyncState
  rev: number
  updatedAt: number
  localCreatedAt: number
  localUpdatedAt: number
  answers: Record<string, unknown>[]
  [key: string]: unknown
}

export interface OutboxSeed {
  id?: string
  kind: 'record_submit' | 'review_event' | 'favorite' | 'mastery' | 'draft' | 'tombstone' | 'other'
  entity: string
  gid: string
  op?: string
  baseRev?: number
  payload: Record<string, unknown>
  clientSessionId?: string
  recordGid?: string
  idempotencyKey?: string
}

export interface OutboxItem extends OutboxSeed {
  id: string
  owner: string
  op: string
  baseRev: number
  status: OutboxStatus
  attempts: number
  createdAt: number
  updatedAt: number
  nextAttemptAt: number
  lastError?: string
  serverRev?: number
}

export interface RecordTombstone {
  id: string
  owner: string
  gid: string
  clientSessionId: string
  deletedAt: number
  rev: number
}

export interface CatalogCache {
  id: string
  owner: string
  kind: string
  items: unknown[]
  updatedAt: number
}

export class OfflineDataError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'OfflineDataError'
    this.code = code
  }
}

export function normalizeBaseUrl(value: string): string {
  return String(value || '').trim().replace(/\/+$/, '')
}

export function ownerKey(owner: OfflineOwner): string {
  return `${normalizeBaseUrl(owner.baseUrl) || 'local'}::${owner.account || 'local'}`
}

const SESSION_KEY = 'qbank-server-session'
const LAST_OWNER_KEY = 'qbank-offline-last-owner'

/** 会话过期时仍读取原始身份，避免已下载内容突然换了 owner。 */
type StoredSession = Partial<OfflineOwner & { identifier?: string }>

export function currentOfflineOwner(): OfflineOwner {
  let raw: StoredSession | null = null
  try {
    raw = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null') as StoredSession | null
  } catch { /* ignore */ }
  if (raw?.baseUrl) {
    const owner = { baseUrl: normalizeBaseUrl(raw.baseUrl), account: raw.identifier || 'local' }
    rememberOwner(owner)
    return owner
  }
  try {
    const last = JSON.parse(localStorage.getItem(LAST_OWNER_KEY) || 'null') as OfflineOwner | null
    if (last?.baseUrl) return { baseUrl: last.baseUrl, account: last.account || 'local' }
  } catch { /* ignore */ }
  return { baseUrl: 'local', account: 'local' }
}

function rememberOwner(owner: OfflineOwner): void {
  if(backendStorage())return
  try { localStorage.setItem(LAST_OWNER_KEY, JSON.stringify(owner)) } catch { /* 非关键 */ }
}

export function packageId(owner: string | OfflineOwner, scope: OfflineScope, gid: string): string {
  return `${typeof owner === 'string' ? owner : ownerKey(owner)}::${scope}:${gid}`
}

export function recordId(owner: string | OfflineOwner, gid: string): string {
  return `${typeof owner === 'string' ? owner : ownerKey(owner)}::record:${gid}`
}

export function outboxId(owner: string | OfflineOwner, id: string): string {
  return `${typeof owner === 'string' ? owner : ownerKey(owner)}::outbox:${id}`
}

let dbPromise: Promise<IDBDatabase> | null = null

export function openOfflineDb(): Promise<IDBDatabase> {
  if(backendStorage())return Promise.reject(new Error('当前学习端由后端保存数据'))
  if (dbPromise) return dbPromise
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new OfflineDataError('storage_failure', '当前环境不支持 IndexedDB'))
      return
    }
    const req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('packages')) {
        const store = db.createObjectStore('packages', { keyPath: 'id' })
        store.createIndex('owner', 'owner')
        store.createIndex('setId', 'setId')
      }
      if (!db.objectStoreNames.contains('media')) {
        const store = db.createObjectStore('media', { keyPath: 'id' })
        store.createIndex('owner', 'owner')
        store.createIndex('ownerUrl', ['owner', 'url'])
      }
      if (!db.objectStoreNames.contains('staging')) db.createObjectStore('staging', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('catalogs')) {
        const store = db.createObjectStore('catalogs', { keyPath: 'id' })
        store.createIndex('owner', 'owner')
      }
      if (!db.objectStoreNames.contains('records')) {
        const store = db.createObjectStore('records', { keyPath: 'id' })
        store.createIndex('owner', 'owner')
        store.createIndex('paperGid', 'paperGid')
        store.createIndex('clientSessionId', 'clientSessionId')
      }
      if (!db.objectStoreNames.contains('outbox')) {
        const store = db.createObjectStore('outbox', { keyPath: 'id' })
        store.createIndex('owner', 'owner')
        store.createIndex('status', 'status')
        store.createIndex('clientSessionId', 'clientSessionId')
        store.createIndex('recordGid', 'recordGid')
      }
      if (!db.objectStoreNames.contains('tombstones')) {
        const store = db.createObjectStore('tombstones', { keyPath: 'id' })
        store.createIndex('owner', 'owner')
        store.createIndex('gid', 'gid')
      }
      for (const name of ['studySessions', 'studyOutbox']) {
        if (!db.objectStoreNames.contains(name)) {
          const store = db.createObjectStore(name, { keyPath: 'id' })
          store.createIndex('owner', 'owner')
        }
      }
      if (!db.objectStoreNames.contains('studyMeta')) db.createObjectStore('studyMeta', { keyPath:'id' })
    }
    let blocked = false
    req.onsuccess = () => {
      const db = req.result
      if (blocked) { db.close(); return }
      db.onversionchange = () => { db.close(); dbPromise = null }
      resolve(db)
    }
    req.onerror = () => reject(new OfflineDataError('storage_failure', '打开离线数据库失败'))
    req.onblocked = () => { blocked = true; reject(new OfflineDataError('storage_failure', '离线数据库被其他标签页占用，请关闭旧标签页后重试')) }
  }).catch(error => { dbPromise = null; throw error })
  return dbPromise
}

/** 测试与极端恢复场景使用；正常业务不要关闭共享连接。 */
export async function closeOfflineDatabase(): Promise<void> {
  if (!dbPromise) return
  const db = await dbPromise.catch(() => null)
  db?.close()
  dbPromise = null
}

export async function deleteOfflineDatabase(): Promise<void> {
  await closeOfflineDatabase()
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(OFFLINE_DB_NAME)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('delete database blocked'))
  })
}

function requestResult<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'))
  })
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
}

function cloneJson<T>(value: T): T {
  if (value === undefined) return value
  return JSON.parse(JSON.stringify(value)) as T
}

async function getAll<T>(store: string, query?: IDBValidKey | IDBKeyRange, index?: string): Promise<T[]> {
  const db = await openOfflineDb()
  const tx = db.transaction(store, 'readonly')
  const source = index ? tx.objectStore(store).index(index) : tx.objectStore(store)
  return requestResult(source.getAll(query)) as Promise<T[]>
}

async function get<T>(store: string, id: string): Promise<T | undefined> {
  const db = await openOfflineDb()
  const tx = db.transaction(store, 'readonly')
  return requestResult(tx.objectStore(store).get(id)) as Promise<T | undefined>
}

async function put(store: string, value: unknown): Promise<void> {
  const db = await openOfflineDb()
  const tx = db.transaction(store, 'readwrite')
  tx.objectStore(store).put(value)
  await transactionDone(tx)
}

export async function getPackage(owner: string | OfflineOwner, scope: OfflineScope, gid: string): Promise<OfflinePackage | null> {
  return (await get<OfflinePackage>('packages', packageId(owner, scope, gid))) ?? null
}

export async function listPackages(owner: string | OfflineOwner, setId?: number): Promise<OfflinePackage[]> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  const rows = await getAll<OfflinePackage>('packages', key, 'owner')
  return rows.filter((p) => p.scope === 'paper' && (setId === undefined || p.setId === setId))
    .sort((a, b) => a.gid.localeCompare(b.gid))
}

export async function saveCatalog(owner: string | OfflineOwner, kind: string, items: unknown[]): Promise<void> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  if(backendStorage())return
  await put('catalogs', {
    id: `${key}::${kind}`, owner: key, kind, items: cloneJson(items), updatedAt: Date.now(),
  } satisfies CatalogCache)
}

export async function loadCatalog<T = unknown>(owner: string | OfflineOwner, kind: string): Promise<CatalogCache | null> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  if(backendStorage())return null
  return (await get<CatalogCache>('catalogs', `${key}::${kind}`)) ?? null
}

export async function updatePackage(pkg: OfflinePackage): Promise<void> {
  pkg.updatedAt = Date.now()
  await put('packages', pkg)
}

/** 下载队列在下载前/失败后写入状态；不会改变已安装内容本身。 */
export async function savePackage(pkg: OfflinePackage): Promise<void> {
  pkg.updatedAt = Date.now()
  await put('packages', pkg)
}

export async function listPackagesByScope(
  owner: string | OfflineOwner,
  scope: OfflineScope,
  setId?: number,
): Promise<OfflinePackage[]> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  const rows = await getAll<OfflinePackage>('packages', key, 'owner')
  return rows.filter((p) => p.scope === scope && (setId === undefined || p.setId === setId))
    .sort((a, b) => a.gid.localeCompare(b.gid))
}

export function manifestFromDetail(input: {
  scope: OfflineScope
  gid: string
  detail: unknown
  questionCount?: number
  version?: ContentVersion
  resources?: OfflineResource[]
  installedAt?: number
  subject?: string
  sizeBytes?: number
}): OfflineManifest {
  const version = input.version ?? {}
  const now = input.installedAt ?? Date.now()
  const rawQuestions = (input.detail as { questions?: unknown[] } | null)?.questions
  const updatedRaw = version.updatedAt ?? 0
  const updatedAt = typeof updatedRaw === 'string' ? (Date.parse(updatedRaw) || 0) : Number(updatedRaw || 0)
  const manifest = {
    schemaVersion: OFFLINE_SCHEMA_VERSION,
    contractVersion: OFFLINE_CONTRACT_VERSION,
    scope: input.scope,
    gid: input.gid,
    subject: input.subject,
    contentRev: Math.max(0, Math.trunc(Number(version.contentRev || 0))),
    rev: Math.max(0, Math.trunc(Number(version.rev || 0))),
    updatedAt,
    contentHash: fingerprintContent(input.detail),
    sourceContentHash: version.contentHash || '',
    questionCount: Math.max(0, Math.trunc(Number(
      input.questionCount ?? (Array.isArray(rawQuestions) ? rawQuestions.length : 0),
    ))),
    installedAt: now,
    sizeBytes: Math.max(0, Math.trunc(Number(input.sizeBytes || 0))),
    resources: input.resources ?? [],
  } satisfies OfflineManifest
  return assertOfflineManifest(manifest)
}

export async function stagePackage(input: {
  pkg: OfflinePackage
  detail: unknown
  sheet?: unknown
  manifest: OfflineManifest
  media?: CachedMedia[]
}): Promise<string> {
  const id = `${input.pkg.id}::${Date.now()}::${Math.random().toString(36).slice(2, 8)}`
  const staged: StagedPackage = {
    id,
    packageId: input.pkg.id,
    owner: input.pkg.owner,
    scope: input.pkg.scope,
    gid: input.pkg.gid,
    setId: input.pkg.setId,
    setTitle: input.pkg.setTitle,
    title: input.pkg.title,
    manifest: input.manifest,
    detail: cloneJson(input.detail),
    sheet: input.sheet === undefined ? undefined : cloneJson(input.sheet),
    media: input.media ?? [],
    createdAt: Date.now(),
  }
  assertOfflineManifest(staged.manifest)
  await put('staging', staged)
  return id
}

/** 原子切换：旧 package 在本事务提交前始终可读；失败不会清理旧包。 */
export async function installStagedPackage(stagingId: string): Promise<OfflinePackage> {
  const staged = await get<StagedPackage>('staging', stagingId)
  if (!staged) throw new OfflineDataError('incomplete_package', '临时下载包不存在或已被清理')
  assertOfflineManifest(staged.manifest)
  const old = await get<OfflinePackage>('packages', staged.packageId)
  const now = Date.now()
  const pkg: OfflinePackage = {
    id: staged.packageId,
    owner: staged.owner,
    scope: staged.scope,
    gid: staged.gid,
    setId: staged.setId ?? old?.setId,
    setTitle: staged.setTitle ?? old?.setTitle,
    title: staged.title,
    manifest: staged.manifest,
    detail: staged.detail,
    sheet: staged.sheet,
    status: 'downloaded',
    progress: { loaded: staged.manifest.sizeBytes ?? 0, total: staged.manifest.sizeBytes ?? 0 },
    attempts: 0,
    createdAt: old?.createdAt ?? now,
    updatedAt: now,
  }
  const db = await openOfflineDb()
  const stores = ['packages', 'media', 'staging']
  const tx = db.transaction(stores, 'readwrite')
  tx.objectStore('packages').put(pkg)
  for (const media of staged.media) tx.objectStore('media').put(media)
  tx.objectStore('staging').delete(stagingId)
  await transactionDone(tx)
  return pkg
}

export async function discardStagedPackage(stagingId: string): Promise<void> {
  const db = await openOfflineDb()
  const tx = db.transaction('staging', 'readwrite')
  tx.objectStore('staging').delete(stagingId)
  await transactionDone(tx)
}

export async function findMedia(owner: string | OfflineOwner, url: string): Promise<CachedMedia | null> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  const rows = await getAll<CachedMedia>('media', IDBKeyRange.only([key, url]), 'ownerUrl')
  return rows.sort((a, b) => b.installedAt - a.installedAt)[0] ?? null
}

export async function deletePaperContent(
  owner: string | OfflineOwner,
  gid: string,
  opts: { acknowledgePending?: boolean } = {},
): Promise<void> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  const pkg = await getPackage(key, 'paper', gid)
  if (!pkg) return
  const impact = await paperDeletionImpact(key, pkg)
  if (impact.pendingOutbox > 0 && !opts.acknowledgePending) {
    throw new OfflineDataError(
      'pending_data_warning',
      `本卷有 ${impact.pendingOutbox} 项未同步数据；仅删除下载内容不会删除它们，请确认后继续`,
    )
  }
  const db = await openOfflineDb()
  const tx = db.transaction(['packages', 'media'], 'readwrite')
  const packageStore = tx.objectStore('packages')
  const mediaStore = tx.objectStore('media')
  packageStore.delete(pkg.id)
  const allReq = packageStore.index('owner').getAll(key)
  allReq.onsuccess = () => {
    const remaining = allReq.result as OfflinePackage[]
    const used = new Set<string>()
    for (const item of remaining) {
      for (const resource of item.manifest?.resources ?? []) used.add(resource.sha256)
    }
    const mediaReq = mediaStore.index('owner').getAll(key)
    mediaReq.onsuccess = () => {
      for (const media of mediaReq.result as CachedMedia[]) {
        if (!used.has(media.sha256)) mediaStore.delete(media.id)
      }
    }
  }
  await transactionDone(tx)
}

export async function paperDeletionImpact(
  owner: string | OfflineOwner,
  pkg: OfflinePackage,
): Promise<{ records: number; pendingOutbox: number }> {
  const key = pkg.owner
  const records = await listLocalRecords(key)
  const linked = records.filter((r) => r.paperGid === pkg.gid
    || (pkg.setId !== undefined && r.paperGid === String(pkg.setId)))
  const pending = linked.filter((r) => r.syncState === 'pending' || r.syncState === 'failed'
    || r.syncState === 'syncing' || r.syncState === 'conflict').length
  const outbox = await listOutbox(key)
  const recordGids = new Set(linked.map((r) => r.gid))
  const pendingOutbox = outbox.filter((o) => o.status !== 'synced'
    && (recordGids.has(o.recordGid || '') || recordGids.has(o.gid))).length
  return { records: linked.length, pendingOutbox: pending + pendingOutbox }
}

/* ------------------------------------------------------------- 本地成绩 / outbox */

export async function saveSubmittedRecord(
  owner: string | OfflineOwner,
  input: {
    clientSessionId: string
    recordGid?: string
    record: Record<string, unknown>
    answers: Record<string, unknown>[]
  },
  opts: { enqueueSync?: boolean; outbox?: OutboxSeed[] } = {},
): Promise<{ gid: string; created: boolean }> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  const gid = input.recordGid || `web-${input.clientSessionId.replace(/[^A-Za-z0-9_-]/g, '-')}`
  const id = recordId(key, gid)
  const existing = await get<OfflineRecord>('records', id)
  if (existing?.status === 'done' && existing.syncState === 'synced') return { gid, created: false }
  const now = Date.now()
  const enqueueSync = opts.enqueueSync !== false
  const record: OfflineRecord = {
    ...(existing ?? {}),
    ...cloneJson(input.record),
    id,
    owner: key,
    gid,
    recordGid: gid,
    clientSessionId: input.clientSessionId,
    submissionId: input.clientSessionId,
    answers: cloneJson(input.answers),
    status: String(input.record.status || 'done'),
    paperGid: String(input.record.paperGid || ''),
    syncState: existing?.syncState ?? (enqueueSync ? 'pending' : 'local-only'),
    rev: existing?.rev ?? 0,
    updatedAt: existing?.updatedAt ?? now,
    localCreatedAt: existing?.localCreatedAt ?? now,
    localUpdatedAt: now,
  }
  const recordSeed: OutboxSeed = {
    id: `record:${gid}`,
    kind: 'record_submit',
    entity: 'record',
    gid,
    op: 'upsert',
    baseRev: existing?.rev ?? 0,
    clientSessionId: input.clientSessionId,
    recordGid: gid,
    payload: {
      clientSessionId: input.clientSessionId,
      recordGid: gid,
      record: cloneJson(input.record),
      answers: cloneJson(input.answers),
    },
    idempotencyKey: `web-submit:${gid}:${existing?.rev ?? 0}`,
  }
  const seeds = [...(opts.outbox ?? []), ...(enqueueSync ? [recordSeed] : [])]
  const db = await openOfflineDb()
  const tx = db.transaction(['records', 'outbox'], 'readwrite')
  tx.objectStore('records').put(record)
  const outboxStore = tx.objectStore('outbox')
  for (const seed of seeds) {
    const oid = outboxId(key, seed.id || `${seed.kind}:${seed.entity}:${seed.gid}`)
    const previousReq = outboxStore.get(oid)
    previousReq.onsuccess = () => {
      const previous = previousReq.result as OutboxItem | undefined
      const payloadChanged = previous && JSON.stringify(previous.payload) !== JSON.stringify(seed.payload)
      const item: OutboxItem = {
        ...previous,
        ...seed,
        id: oid,
        owner: key,
        op: seed.op || 'upsert',
        baseRev: seed.baseRev ?? previous?.baseRev ?? 0,
        status: payloadChanged || !previous ? 'pending' : previous.status,
        attempts: previous?.attempts ?? 0,
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
        nextAttemptAt: previous?.nextAttemptAt ?? 0,
      }
      outboxStore.put(item)
    }
  }
  // 最终成绩已包含全部答案；同一会话尚未上行的草稿不再覆盖 done 记录。
  const draftIndex = outboxStore.index('clientSessionId')
  const draftRowsReq = draftIndex.getAll(IDBKeyRange.only(input.clientSessionId))
  draftRowsReq.onsuccess = () => {
    for (const row of draftRowsReq.result as OutboxItem[]) {
      if (row.kind === 'draft') outboxStore.delete(row.id)
    }
  }
  await transactionDone(tx)
  return { gid, created: !existing }
}

export async function cacheRemoteRecord(owner: string | OfflineOwner, raw: Record<string, unknown>): Promise<void> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  const gid = String(raw.gid || raw.recordGid || '')
  if (!gid) return
  const existing = await get<OfflineRecord>('records', recordId(key, gid))
  if (existing && existing.syncState !== 'synced') return
  const now = Date.now()
  await put('records', {
    ...cloneJson(raw),
    id: recordId(key, gid),
    owner: key,
    gid,
    clientSessionId: String(raw.clientSessionId || ''),
    paperGid: String(raw.paperGid || ''),
    status: String(raw.status || 'done'),
    answers: Array.isArray(raw.answers) ? cloneJson(raw.answers as Record<string, unknown>[]) : [],
    syncState: 'synced',
    rev: Number(raw.rev || 0),
    updatedAt: Number(raw.updatedAt || now),
    localCreatedAt: existing?.localCreatedAt ?? now,
    localUpdatedAt: now,
  } satisfies OfflineRecord)
}

export async function getLocalRecord(owner: string | OfflineOwner, gid: string): Promise<OfflineRecord | null> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  if (await get<RecordTombstone>('tombstones', `${key}::tombstone:${gid}`)) return null
  return (await get<OfflineRecord>('records', recordId(owner, gid))) ?? null
}

export async function replaceLocalRecords(
  owner: OfflineOwner, target: OfflineRecord[], previous: OfflineRecord[], hidden: RecordTombstone[],
  remoteGids: string[],
) {
  const key = ownerKey(owner)
  const db = await openOfflineDb()
  const tx = db.transaction(['records', 'outbox', 'tombstones'], 'readwrite')
  const done = transactionDone(tx)
  const records = tx.objectStore('records')
  const tombstones = tx.objectStore('tombstones')
  const outbox = tx.objectStore('outbox')
  const [current, deleted, queue] = await Promise.all([
    requestResult<OfflineRecord[]>(records.index('owner').getAll(key)),
    requestResult<RecordTombstone[]>(tombstones.index('owner').getAll(key)),
    requestResult<OutboxItem[]>(outbox.index('owner').getAll(key)),
  ])
  const archived = new Map(previous.map(row => [row.gid, row]))
  const removed = new Set(deleted.map(row => row.gid))
  const visible = current.filter(row => !removed.has(row.gid))
  const changes = queue.filter(row => row.kind === 'record_submit' || row.kind === 'tombstone')
  if (changes.some(row => row.status === 'syncing') || JSON.stringify(hidden) !== JSON.stringify(deleted)
    || visible.length !== archived.size || visible.some(row => JSON.stringify(row) !== JSON.stringify(archived.get(row.gid)))) {
    await done
    throw new Error('备份期间记录发生变化或正在同步，请稍后重新恢复')
  }
  const restored = new Set(target.map(row => row.gid))
  const now = Date.now()
  for (const row of changes) outbox.delete(row.id)
  for (const row of current) records.delete(row.id)
  for (const row of deleted) if (restored.has(row.gid)) tombstones.delete(row.id)
  // Hide newer remote records in this browser without queuing server deletions.
  for (const gid of remoteGids) {
    if (!restored.has(gid) && !removed.has(gid)) tombstones.put({
      id: `${key}::tombstone:${gid}`, owner: key, gid, deletedAt: now, clientSessionId: '', rev: 0,
    })
  }
  for (const row of target) records.put({
    ...row, id: recordId(key, row.gid), owner: key, recordGid: row.gid,
    syncState: 'local-only', restored: true, localCreatedAt: now, localUpdatedAt: now,
    clientSessionId: String(row.clientSessionId || ''), paperGid: String(row.paperGid || ''),
    status: String(row.status || 'done'), rev: Number(row.rev || 0), updatedAt: Number(row.updatedAt || now),
  })
  await done
  window.dispatchEvent(new Event('qbank:records-changed'))
}

export async function listLocalRecords(owner: string | OfflineOwner): Promise<OfflineRecord[]> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  const deleted = new Set((await listTombstones(key)).map(t => t.gid))
  const rows = await getAll<OfflineRecord>('records', key, 'owner')
  return rows.filter(row => !deleted.has(row.gid)).sort((a, b) => Number(b.submittedAt || b.localUpdatedAt) - Number(a.submittedAt || a.localUpdatedAt))
}

export async function enqueueOutbox(owner: string | OfflineOwner, seeds: OutboxSeed[]): Promise<void> {
  if (!seeds.length) return
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  const now = Date.now()
  const db = await openOfflineDb()
  const tx = db.transaction('outbox', 'readwrite')
  const store = tx.objectStore('outbox')
  for (const seed of seeds) {
    const id = outboxId(key, seed.id || `${seed.kind}:${seed.entity}:${seed.gid}`)
    const req = store.get(id)
    req.onsuccess = () => {
      const previous = req.result as OutboxItem | undefined
      const changed = previous && JSON.stringify(previous.payload) !== JSON.stringify(seed.payload)
      store.put({
        ...previous,
        ...seed,
        id,
        owner: key,
        op: seed.op || 'upsert',
        baseRev: seed.baseRev ?? previous?.baseRev ?? 0,
        status: !previous || changed ? 'pending' : previous.status,
        attempts: previous?.attempts ?? 0,
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
        nextAttemptAt: previous?.nextAttemptAt ?? 0,
      } satisfies OutboxItem)
    }
  }
  await transactionDone(tx)
}

export async function listOutbox(owner: string | OfflineOwner): Promise<OutboxItem[]> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  const rows = await getAll<OutboxItem>('outbox', key, 'owner')
  return rows.sort((a, b) => a.createdAt - b.createdAt)
}

export async function getOutboxItem(owner: string | OfflineOwner, id: string): Promise<OutboxItem | null> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  return (await get<OutboxItem>('outbox', outboxId(key, id))) ?? null
}

export async function updateOutboxItem(item: OutboxItem): Promise<void> {
  item.updatedAt = Date.now()
  await put('outbox', item)
}

export async function markOutboxSynced(owner: string | OfflineOwner, id: string): Promise<void> {
  const item = await getOutboxItem(owner, id)
  if (!item) return
  item.status = 'synced'
  item.lastError = undefined
  item.updatedAt = Date.now()
  await updateOutboxItem(item)
}

export async function setRecordSyncState(
  owner: string | OfflineOwner,
  gid: string,
  state: LocalSyncState,
  rev?: number,
): Promise<void> {
  const record = await getLocalRecord(owner, gid)
  if (!record) return
  record.syncState = state
  if (rev !== undefined) record.rev = rev
  record.localUpdatedAt = Date.now()
  await put('records', record)
}

export async function outboxCounts(owner: string | OfflineOwner): Promise<{
  pending: number; failed: number; conflict: number; synced: number; total: number
}> {
  const rows = await listOutbox(owner)
  const active = rows.filter((r) => r.kind !== 'tombstone' || r.status !== 'synced')
  return {
    pending: active.filter((r) => r.status === 'pending' || r.status === 'syncing').length,
    failed: active.filter((r) => r.status === 'failed').length,
    conflict: active.filter((r) => r.status === 'conflict').length,
    synced: rows.filter((r) => r.status === 'synced').length,
    total: active.length,
  }
}

export async function listTombstones(owner: string | OfflineOwner): Promise<RecordTombstone[]> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  return getAll<RecordTombstone>('tombstones', key, 'owner')
}

export async function deleteLocalRecord(
  owner: string | OfflineOwner,
  gid: string,
  opts: { confirmUnsynced?: boolean; clientSessionId?: string } = {},
): Promise<void> {
  const key = typeof owner === 'string' ? owner : ownerKey(owner)
  const record = await getLocalRecord(key, gid)
  const outbox = await listOutbox(key)
  const pending = outbox.find((o) => o.id === outboxId(key, `record:${gid}`) && o.status !== 'synced')
  if ((record && ['pending', 'failed', 'syncing', 'conflict'].includes(record.syncState)) || pending) {
    if (!opts.confirmUnsynced) {
      throw new OfflineDataError('unsynced_confirmation_required', '这条记录尚未同步；删除前必须再次确认')
    }
  }
  const now = Date.now()
  const tombstone: RecordTombstone = {
    id: `${key}::tombstone:${gid}`,
    owner: key,
    gid,
    clientSessionId: opts.clientSessionId || record?.clientSessionId || '',
    deletedAt: now,
    rev: record?.rev ?? 0,
  }
  const tombstoneSeed: OutboxSeed = {
    id: `tombstone:${gid}`,
    kind: 'tombstone',
    entity: 'record_tombstone',
    gid,
    op: 'upsert',
    baseRev: 0,
    clientSessionId: tombstone.clientSessionId,
    recordGid: gid,
    payload: { recordGid: gid, deletedAt: now, clientSessionId: tombstone.clientSessionId },
    idempotencyKey: `web-tombstone:${gid}:${now}`,
  }
  await enqueueOutbox(key, [tombstoneSeed])
  const db = await openOfflineDb()
  const tx = db.transaction(['records', 'outbox', 'tombstones'], 'readwrite')
  tx.objectStore('outbox').delete(outboxId(key, `record:${gid}`))
  const outboxIndex = tx.objectStore('outbox').index('recordGid')
  const req = outboxIndex.getAll(IDBKeyRange.only(gid))
  req.onsuccess = () => {
    for (const item of req.result as OutboxItem[]) {
      if (item.kind === 'review_event') tx.objectStore('outbox').delete(item.id)
    }
  }
  tx.objectStore('tombstones').put(tombstone)
  await transactionDone(tx)
}

export async function exportRecordJson(owner: string | OfflineOwner, gids?: string[]): Promise<string> {
  const selected = new Set(gids ?? [])
  const records = (await listLocalRecords(owner))
    .filter((r) => !selected.size || selected.has(r.gid))
  return JSON.stringify({
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    records,
  }, null, 2)
}

/** 供更新检查使用：优先服务端 source hash，没有时才使用本地完整内容 hash。 */
export function remoteVersionForUpdate(pkg: OfflinePackage): ContentVersion {
  const m = pkg.manifest
  return {
    contentRev: m.contentRev,
    rev: m.rev,
    updatedAt: m.updatedAt,
    contentHash: String(m.sourceContentHash || m.contentHash),
  }
}

export type { OfflineManifest, OfflineResource, ContentVersion }
