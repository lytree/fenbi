import {beginTrackedStudyWrite} from './study-recovery'
import {backendStorage} from '../../shared/api/web-state'
/**
 * 学习端数据适配器：只读记录、成绩增量、笔记与交卷幂等重试。
 * 不导入编辑器组件，也不改变现有 `server-api.ts` / `server-edit.ts`。
 */
import { api, serverMode } from '../../shared/api/api'
import { idOfGid, loadServerSession, request, type ServerSession } from '../../shared/api/server-api'
import type { RecordDetail } from '../../shared/api/api'
import type {
  LearningAnswer, LearningChange, LearningRecord, LearningRubricItem,
} from './learning-model'
import { parseRubric } from './learning-model'
import {
  cacheRemoteRecord, currentOfflineOwner, deleteLocalRecord, getLocalRecord, listLocalRecords,
  listTombstones, markOutboxSynced, replaceLocalRecords, saveSubmittedRecord, setRecordSyncState,
} from './offline-db'
import type { OfflineOwner, OfflineRecord, OutboxSeed } from './offline-db'
import { withdrawRecord } from './review'
import { portableRecord, readRecordBackup } from './record-backup'
import { learningClientHeaders } from './learning-client'

export type LearningRecordList = LearningRecordSummary[] & {
  /** 服务端还有页未取到；当前数组是可用的部分结果。 */
  incomplete?: boolean
  total?: number
}

export interface DeleteLearningRecordOptions {
  confirmUnsynced?: boolean
  clientSessionId?: string
}

export interface DeleteLearningRecordResult {
  /** 本机已删除；墓碑是否已得到服务端确认。 */
  synced: boolean
  pending: boolean
}

export interface LearningRecordSummary {
  gid: string
  clientSessionId?: string
  paperGid: string
  paperName: string
  name: string
  mode: string
  status: string
  gradingStatus: string
  startedAt: number
  submittedAt: number
  durationSec: number
  total: number
  answered: number
  correct: number
  partial: number
  pendingReview: number
  pendingAnswer: number
  score: number
  fullScore: number
  correctRate: number
  rev: number
  updatedAt: number
  /** 本地成绩的同步状态；服务端列表项为空。 */
  syncState?: string
  localOnly?: boolean
  restored?: boolean
}

type Raw = Record<string, unknown>

function obj(value: unknown): Raw {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : {}
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function num(value: unknown, fallback = 0): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function bool(value: unknown): boolean {
  return value === true || value === 1 || value === '1'
}

function optionsOf(raw: unknown): { key: string; text: string }[] {
  if (!Array.isArray(raw)) return []
  return raw.map((item, index) => {
    if (typeof item === 'string') {
      // 快照可能直接存 ["A. 文本", ...]，也可能只存选项正文。
      const match = item.match(/^\s*([A-H])[.、．:：]\s*([\s\S]*)$/i)
      return match
        ? { key: match[1].toUpperCase(), text: match[2] }
        : { key: String.fromCharCode(65 + index), text: item }
    }
    const row = obj(item)
    return {
      key: str(row.key, str(row.k, String.fromCharCode(65 + index))) || String.fromCharCode(65 + index),
      text: str(row.text, str(row.t, str(row.content))),
    }
  })
}

export function normalizeLearningAnswer(rawValue: unknown, index = 0): LearningAnswer {
  const raw = obj(rawValue)
  const snapshot = obj(raw.questionSnapshot)
  const content = { ...raw, ...snapshot }
  const snapshotVersion = num(raw.snapshotVersion)
  const snapshotFingerprint = str(raw.snapshotFingerprint)
  const hasSnapshot = snapshotVersion > 0 || snapshotFingerprint.length > 0
  const gid = str(raw.questionGid, str(raw.gid))
  return {
    gid,
    localId: raw.id === undefined ? undefined : num(raw.id),
    position: num(raw.position, index),
    no: num(raw.no, num(raw.position, index) + 1),
    type: str(content.type, 'subjective'),
    subject: str(content.subject),
    stem: str(content.stem),
    material: str(content.material),
    options: optionsOf(content.options),
    answer: str(content.answer),
    analysis: str(content.analysis),
    knowledge: str(content.knowledge),
    keywords: str(content.keywords),
    optionLayout: str(content.optionLayout),
    responseJson: content.responseJson as LearningAnswer['responseJson'],
    gradingJson: content.gradingJson as LearningAnswer['gradingJson'],
    note: str(raw.note),
    userAnswer: str(raw.userAnswer),
    privatePageCount:Math.max(0,num(raw.privatePageCount)),
    answerState: raw.answerStateJson ?? raw.answerState,
    correct: bool(raw.correct),
    partial: bool(raw.partial),
    pending: bool(raw.pending),
    pendingReview: bool(raw.pendingReview),
    reviewStatus: str(raw.reviewStatus),
    earned: num(raw.earned),
    full: num(raw.full),
    selfEarned: raw.selfEarned === undefined ? undefined : num(raw.selfEarned),
    rev: num(raw.rev, 1),
    gradingSource: str(raw.gradingSource),
    gradingVersion: str(raw.gradingVersion),
    gradedAt: num(raw.gradedAt),
    comment: str(raw.comment),
    rubricRaw: raw.rubricScoresJson ?? raw.rubricScores,
    rubric: parseRubric(raw.rubricScoresJson ?? raw.rubricScores) as LearningRubricItem[],
    aiSuggestion: raw.aiSuggestionJson ?? raw.aiSuggestion,
    hasSnapshot,
    snapshotFingerprint,
    snapshotSourceQuestionRev: raw.snapshotSourceQuestionRev==null?undefined:num(raw.snapshotSourceQuestionRev),
    currentQuestionRev: raw.currentQuestionRev==null?undefined:num(raw.currentQuestionRev),
    currentQuestionFingerprint: str(raw.currentQuestionFingerprint),
    contentFingerprint: str(raw.contentFingerprint),
  }
}

export function normalizeLearningRecord(rawValue: unknown): LearningRecord {
  const raw = obj(rawValue)
  const answers = Array.isArray(raw.answers)
    ? raw.answers.map((a, i) => normalizeLearningAnswer(a, i))
      .sort((a, b) => a.position - b.position || a.no - b.no)
    : []
  return {
    gid: str(raw.gid, str(raw.recordGid)),
    clientSessionId: str(raw.clientSessionId),
    submissionId: str(raw.submissionId) || undefined,
    paperGid: str(raw.paperGid),
    paperName: str(raw.paperName),
    name: str(raw.name),
    mode: str(raw.mode),
    status: str(raw.status),
    scope: str(raw.scope),
    preset: str(raw.preset),
    sourceKey: str(raw.sourceKey),
    gradingStatus: str(raw.gradingStatus),
    gradingSource: str(raw.gradingSource),
    gradingVersion: str(raw.gradingVersion),
    gradedAt: num(raw.gradedAt),
    startedAt: num(raw.startedAt),
    submittedAt: num(raw.submittedAt),
    durationSec: num(raw.durationSec),
    lastPosition: num(raw.lastPosition),
    lastSavedAt: num(raw.lastSavedAt),
    score: num(raw.score),
    fullScore: num(raw.fullScore),
    correctRate: num(raw.correctRate),
    rev: num(raw.rev),
    updatedAt: num(raw.updatedAt),
    contentFingerprint: str(raw.contentFingerprint),
    selection: raw.selectionJson ?? raw.selection ?? null,
    settings: raw.settingsJson ?? raw.settings ?? null,
    answers,
  }
}

export function normalizeLearningRecordSummary(rawValue: unknown): LearningRecordSummary {
  const raw = obj(rawValue)
  return {
    gid: str(raw.gid, str(raw.recordGid)),
    clientSessionId: str(raw.clientSessionId),
    paperGid: str(raw.paperGid),
    paperName: str(raw.paperName),
    name: str(raw.name),
    mode: str(raw.mode),
    status: str(raw.status),
    gradingStatus: str(raw.gradingStatus),
    startedAt: num(raw.startedAt),
    submittedAt: num(raw.submittedAt),
    durationSec: num(raw.durationSec),
    total: num(raw.total),
    answered: num(raw.answered),
    correct: num(raw.correct),
    partial: num(raw.partial),
    pendingReview: num(raw.pendingReviewCount, num(raw.pendingReview)),
    pendingAnswer: num(raw.pendingAnswerCount, num(raw.pendingAnswer)),
    score: num(raw.score),
    fullScore: num(raw.fullScore),
    correctRate: num(raw.correctRate),
    rev: num(raw.rev),
    updatedAt: num(raw.updatedAt),
  }
}

function session(): ServerSession {
  const value = loadServerSession()
  if (!value) throw new Error('当前没有登录会话')
  return value
}

function hasIndexedDb(): boolean {
  return !backendStorage() && typeof indexedDB !== 'undefined'
}

function offlineOwner(): OfflineOwner {
  return currentOfflineOwner()
}

function normalizeStoredRecord(record: OfflineRecord): LearningRecord {
  return normalizeLearningRecord({
    ...record,
    gid: record.gid,
    recordGid: record.gid,
    answers: Array.isArray(record.answers) ? record.answers : [],
  })
}

function localRecordSummary(record: OfflineRecord): LearningRecordSummary {
  const answers = Array.isArray(record.answers) ? record.answers : []
  const answered = answers.filter((a) => String(a.userAnswer ?? '').trim().length > 0).length
  const correct = answers.filter((a) => a.correct === true || a.correct === 1 || a.correct === '1').length
  const partial = answers.filter((a) => a.partial === true || a.partial === 1 || a.partial === '1').length
  const pendingReview = answers.filter((a) => a.pendingReview === true || a.pending === true).length
  const summary = normalizeLearningRecordSummary({
    ...record,
    gid: record.gid,
    paperGid: record.paperGid,
    total: Math.max(answers.length, num(record.total)),
    answered: Math.max(answered, num(record.answered)),
    correct,
    partial,
    pendingReviewCount: pendingReview,
    pendingAnswerCount: 0,
  })
  summary.syncState = record.syncState
  summary.localOnly = record.syncState !== 'synced'
  if (record.restored === true) summary.restored = true
  return summary
}

async function localSummaries(owner: OfflineOwner): Promise<LearningRecordSummary[]> {
  if (!hasIndexedDb()) return []
  try {
    return (await listLocalRecords(owner)).map(localRecordSummary)
  } catch {
    return []
  }
}

async function deletedGids(owner: OfflineOwner): Promise<Set<string>> {
  if (!hasIndexedDb()) return new Set()
  try {
    return new Set((await listTombstones(owner)).map((t) => t.gid).filter(Boolean))
  } catch {
    return new Set()
  }
}

function withListMeta(
  rows: LearningRecordSummary[],
  meta: { incomplete?: boolean; total?: number } = {},
): LearningRecordList {
  const list = rows as LearningRecordList
  list.incomplete = !!meta.incomplete
  list.total = meta.total
  return list
}

function parseRecordPage(raw: unknown): { rows: LearningRecordSummary[]; total: number } {
  const data = obj(raw)
  const rows = Array.isArray(data.records) ? data.records.map(normalizeLearningRecordSummary) : []
  return { rows, total: Math.max(rows.length, num(data.total, rows.length)) }
}

/** 摘要接口允许最大 500；按 total 继续取页，避免旧成绩被固定的 200 条截断。 */
async function remoteRecordSummaries(
  s: ServerSession,
  onPartial?: (rows: LearningRecordSummary[], total: number) => void,
): Promise<{ rows: LearningRecordSummary[]; total: number; incomplete: boolean }> {
  const pageSize = 500
  const rows: LearningRecordSummary[] = []
  let total = 0
  let incomplete = false
  for (let offset = 0; offset < 100_000; offset += pageSize) {
    let page: { rows: LearningRecordSummary[]; total: number }
    try {
      const raw = await request<unknown>(
        s, `/v1/records?limit=${pageSize}&offset=${offset}`,
      )
      page = parseRecordPage(raw)
    } catch (error) {
      if (offset > 0) {
        incomplete = true
        break
      }
      throw error
    }
    total = page.total
    const fresh = page.rows.filter((row) => row.gid && !rows.some((existing) => existing.gid === row.gid))
    rows.push(...fresh)
    onPartial?.(rows, total)
    if (!page.rows.length || rows.length >= total) break
    // 服务端异常地一直返回重复 gid 或空页时，必须终止而不是空转。
    if (!fresh.length) break
  }
  return { rows, total, incomplete: incomplete || rows.length < total }
}

async function remoteRecord(s: ServerSession, gid: string): Promise<LearningRecord> {
  const raw = await request<unknown>(s, `/v1/records/${encodeURIComponent(gid)}`)
  const record = normalizeLearningRecord(raw)
  if (!backendStorage() && record.gid) void cacheRemoteRecord(offlineOwner(), raw as Record<string, unknown>).catch(() => {})
  return record
}

/** 本地未同步成绩排在前面，且不重复展示服务端已回传的同一 gid。 */
function mergeLocalSummaries(
  remote: LearningRecordSummary[],
  local: LearningRecordSummary[],
): LearningRecordSummary[] {
  const known = new Set(remote.map((row) => row.gid))
  const pending = local.filter((row) => !known.has(row.gid) || row.localOnly)
  const merged = new Map<string, LearningRecordSummary>()
  for (const row of pending) merged.set(row.gid, row)
  for (const row of remote) merged.set(row.gid, row)
  for (const row of local) if (row.restored) merged.set(row.gid, row)
  return [...merged.values()].sort((a, b) =>
    (b.submittedAt || b.startedAt || b.updatedAt) - (a.submittedAt || a.startedAt || a.updatedAt))
}

export interface RecordBackupVersion {
  id: string
  createdAt: number
  manifest: { source: string; count: number; beforeRestore?: boolean; clientId?: string; clientName?: string; migrationFrom?: string; targetClientId?: string; targetClientName?: string }
}

const backupPath = '/v1/record-backups'

async function captureRecords(s: ServerSession, owner: OfflineOwner, beforeRestore: boolean) {
  const local = hasIndexedDb() ? await listLocalRecords(owner) : []
  const hidden = hasIndexedDb() ? await listTombstones(owner) : []
  const deleted = new Set(hidden.map(t => t.gid))
  const page = await remoteRecordSummaries(s)
  if (page.incomplete) throw new Error('记录未加载完整，请稍后重试')
  const records = new Map<string, OfflineRecord>(local.map(row => [row.gid, row]))
  const pending = new Set(local.filter(row => row.syncState !== 'synced').map(row => row.gid))
  const missing = page.rows.filter(row => !deleted.has(row.gid) && !pending.has(row.gid))
  for (let i = 0; i < missing.length; i += 4) {
    await Promise.all(missing.slice(i, i + 4).map(async row => {
      const detail = await request<OfflineRecord>(s, `/v1/records/${encodeURIComponent(row.gid)}`)
      if (detail?.gid !== row.gid || !Array.isArray(detail.answers)) throw new Error('读取作答详情失败，备份已停止')
      records.set(row.gid, detail)
    }))
  }
  if (!beforeRestore && !records.size) throw new Error('暂无可备份的学习记录')
  const body = JSON.stringify({ schemaVersion: 2, source: 'web', beforeRestore, records: [...records.values()].map(portableRecord) })
  if (new Blob([body]).size >= 25 * 1024 * 1024) throw new Error('学习记录备份需小于 25 MB')
  const saved = await request<{ id: string; count: number }>(s, backupPath, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...learningClientHeaders(s) }, body,
  })
  if (!saved?.id || saved.count !== records.size) throw new Error('服务器未确认备份，操作已停止')
  return { saved, local, hidden, remoteGids: page.rows.map(row => row.gid) }
}

export async function uploadRecordBackup() {
  return (await captureRecords(session(), offlineOwner(), false)).saved
}

export async function restoreRecordBackup(version: RecordBackupVersion) {
  if (!backendStorage() && !hasIndexedDb()) throw new Error('浏览器本地存储不可用，无法恢复')
  const s = session()
  const owner = offlineOwner()
  const data = await request<Raw>(
    s, `${backupPath}/${encodeURIComponent(version.id)}`,
  )
  const records = readRecordBackup(data, version.id, version.manifest.count)
  const safety = await captureRecords(s, owner, true)
  if (session().token !== s.token) throw new Error('登录会话已变更，恢复已停止')
  if(backendStorage()){
    const items=records.flatMap(record=>[
      {entity:'record',gid:record.gid,payload:portableRecord(record)},
      ...record.answers.map(a=>({entity:'record_answer',gid:a.questionGid,payload:{...a,recordGid:record.gid}})),
    ])
    const result=await request<{addedRecords:number}>(s,'/v1/learning-package?apply=true',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({format:'qbank-learning-v1',items}),
    })
    return {...safety.saved,restoredCount:result.addedRecords}
  }
  await replaceLocalRecords(owner, records, safety.local, safety.hidden, safety.remoteGids)
  return { ...safety.saved, restoredCount: records.length }
}

export function recordBackupVersions() {
  return request<{ versions: RecordBackupVersion[] }>(session(), backupPath)
}

export async function downloadRecordBackup(id: string) {
  const s = session()
  const response = await fetch(`${s.baseUrl}${backupPath}/${encodeURIComponent(id)}`, {
    headers: { authorization: `Bearer ${s.token}` },
  })
  if (!response.ok) throw new Error('备份下载失败，请刷新版本列表')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(await response.blob())
  a.download = id + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

export const learningApi = {
  serverMode,

  async records(): Promise<LearningRecordList> {
    const owner = offlineOwner()
    const [local, deleted] = await Promise.all([localSummaries(owner), deletedGids(owner)])
    const visibleLocal = local.filter((row) => !deleted.has(row.gid))
    if (!serverMode()) {
      try {
        const data = await api.records()
        const remote = data.records.map((r) => ({
          gid: String(r.id),
          paperGid: String(r.paperId),
          paperName: r.paperName,
          name: r.name,
          mode: r.mode,
          status: r.status,
          gradingStatus: r.pendingReview ? 'pending_review' : 'complete',
          startedAt: r.startedAt,
          submittedAt: r.submittedAt,
          durationSec: r.durationSec,
          total: r.total,
          answered: r.answered,
          correct: r.correct,
          partial: r.partial,
          pendingReview: r.pendingReview ?? 0,
          pendingAnswer: r.pendingAnswer ?? 0,
          score: r.score,
          fullScore: r.fullScore,
          correctRate: r.total ? r.correct / Math.max(1, r.total) : 0,
          rev: 0,
          updatedAt: r.submittedAt || r.startedAt,
        }))
        return withListMeta(mergeLocalSummaries(remote, visibleLocal).filter((row) => !deleted.has(row.gid)), {
          total: data.total,
        })
      } catch (error) {
        if (visibleLocal.length) return withListMeta(visibleLocal, { incomplete: true })
        throw error
      }
    }
    try {
      const page = await remoteRecordSummaries(session())
      return withListMeta(
        mergeLocalSummaries(page.rows, visibleLocal).filter((row) => !deleted.has(row.gid)),
        { incomplete: page.incomplete, total: page.total },
      )
    } catch (error) {
      if (visibleLocal.length) return withListMeta(visibleLocal, { incomplete: true })
      throw error
    }
  },

  /**
   * 删除真实 recordGid：本机记录与 tombstone 同事务落库，再尝试补传。
   * 远端摘要记录没有完整正文时也能删除；不得用数字 idOfGid 映射替代 gid。
   */
  async deleteRecord(
    gid: string,
    options: DeleteLearningRecordOptions = {},
  ): Promise<DeleteLearningRecordResult> {
    const recordGid = String(gid || '').trim()
    if (!recordGid) throw new Error('缺少成绩记录标识，无法删除')
    const owner = offlineOwner()
    const local = hasIndexedDb() ? await getLocalRecord(owner, recordGid).catch(() => null) : null
    const clientSessionId = options.clientSessionId || local?.clientSessionId || ''
    if (hasIndexedDb()) {
      try {
        await deleteLocalRecord(owner, recordGid, {
          confirmUnsynced: options.confirmUnsynced,
          clientSessionId,
        })
      } catch (error) {
        const code = (error as { code?: string } | null)?.code
        if (code === 'unsynced_confirmation_required') {
          const confirmationError = new Error('这条记录尚未同步，删除将停止上传并隐藏本机记录，请再次确认。') as Error & {
            code: string
          }
          confirmationError.code = code
          throw confirmationError
        }
        throw error
      }
    } else if (serverMode()) {
      // IndexedDB 不可用时无法保存离线墓碑；仍允许在线删除，但必须确认同步成功。
      const s = session()
      const response = await request<{ results?: { status?: string; error?: { message?: string } }[] }>(
        s, '/v1/sync/push',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            batchId: `web-delete:${recordGid}:${Date.now()}`,
            items: [{
              entity: 'record_tombstone', gid: recordGid, op: 'upsert', baseRev: 0,
              payload: { recordGid, clientSessionId, deletedAt: Date.now() },
            }],
          }),
        },
      )
      const result = response.results?.[0]
      const status = result?.status
      if (!['applied', 'merged', 'NOT_FOUND', 'not_found'].includes(String(status || ''))) {
        throw new Error(result?.error?.message || '服务端未能删除这条记录，请稍后在同步中心重试')
      }
      withdrawRecord(recordGid)
      return { synced: true, pending: false }
    }

    withdrawRecord(recordGid)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('qbank:review-changed'))
      window.dispatchEvent(new CustomEvent('qbank:records-changed'))
    }

    let synced = false
    if (hasIndexedDb() && serverMode()) {
      try {
        const { flushOutbox } = await import('./offline-sync')
        const result = await flushOutbox(owner, { force: true, limit: 50 })
        synced = result.failed === 0 && result.conflicts === 0
      } catch {
        synced = false
      }
    } else if (!serverMode()) {
      synced = true
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('qbank:records-changed'))
    }
    return { synced, pending: !synced && serverMode() }
  },

  async record(gid: string): Promise<LearningRecord> {
    const owner = offlineOwner()
    if ((await deletedGids(owner)).has(gid)) throw new Error('这条记录已删除')
    if (serverMode()) {
      const local = hasIndexedDb() ? await getLocalRecord(owner, gid).catch(() => null) : null
      if (local?.restored === true) return normalizeStoredRecord(local)
      try {
        return await remoteRecord(session(), gid)
      } catch (error) {
        if (local) return normalizeStoredRecord(local)
        throw error
      }
    }
    const id = Number(gid)
    if (!Number.isInteger(id) || id <= 0) {
      if (hasIndexedDb()) {
        const local = await getLocalRecord(owner, gid).catch(() => null)
        if (local) return normalizeStoredRecord(local)
      }
      throw new Error('本地记录标识无效')
    }
    try {
      return normalizeLocalRecord(await api.record(id))
    } catch (error) {
      if (hasIndexedDb()) {
        const local = await getLocalRecord(owner, gid).catch(() => null)
        if (local) return normalizeStoredRecord(local)
      }
      throw error
    }
  },

  /** 兼容旧 query 里的数字 recordId：先由现有适配器建立 gid 映射。 */
  async recordByNumericId(id: number): Promise<LearningRecord> {
    const detail = await api.record(id)
    return normalizeLocalRecord(detail)
  },

  /** 从列表建立数字 id → gid 的内存映射；与旧 RecordsPane 使用同一适配器。 */
  async resolveRecordGid(id: number): Promise<string> {
    if (!serverMode()) return String(id)
    const records = await this.records()
    const hit = records.find((r) => idOfGid(r.gid) === id)
    if (!hit) throw new Error('找不到这条记录，请返回记录列表刷新后再试')
    return hit.gid
  },

  async changes(cursor: string, limit = 200): Promise<{
    changes: LearningChange[]
    nextCursor: string
    hasMore: boolean
  }> {
    const query = new URLSearchParams({ cursor, limit: String(limit), expand: 'true' })
    const data = await request<{ changes?: unknown[]; nextCursor?: string; hasMore?: boolean }>(
      session(),
      `/v1/sync/changes?${query.toString()}`,
    )
    return {
      changes: (data.changes ?? []).map((value) => {
        const raw = obj(value)
        return {
          entity: str(raw.entity),
          gid: str(raw.gid),
          rev: raw.rev === undefined ? undefined : num(raw.rev),
          seq: raw.seq === undefined ? undefined : num(raw.seq),
          payload: raw.payload,
        }
      }),
      nextCursor: String(data.nextCursor ?? cursor),
      hasMore: !!data.hasMore,
    }
  },

  async saveNote(questionGid: string, text: string, localId?: number): Promise<void> {
    if (serverMode()) {
      if (!questionGid || questionGid.startsWith('local:')) throw new Error('题目缺少服务端标识，暂时不能保存笔记')
      const result = await pushItems([{
        entity: 'note', gid: questionGid, op: 'upsert', baseRev: 0,
        clientUpdatedAt: Date.now(), payload: { text },
      }])
      throwIfRejected(result)
      return
    }
    if (!localId) throw new Error('当前记录缺少本地题目 id，无法保存笔记')
    await api.note(localId, text)
  },

  async submit(
    input: LearningSubmitInput,
    opts: { persistLocal?: boolean; privateExpectedPages?:Record<string,number> } = {},
  ): Promise<LearningSubmitResult> {
    const owner = offlineOwner()
    const recordGid = input.recordGid || `web-${input.clientSessionId.replace(/[^A-Za-z0-9_-]/g, '-')}`
    // 离线队列重放时已有本地记录。再次入队会让同一次交卷产生新的待上传项。
    const privateMode=(input.record.session as {sourceKey?:string}|undefined)?.sourceKey==='private-paper'
    const canPersist = !privateMode && opts.persistLocal !== false && hasIndexedDb()
    let persisted = false
    if (canPersist) {
      try {
        await saveSubmittedRecord(owner, {
          clientSessionId: input.clientSessionId,
          recordGid,
          record: input.record,
          answers: input.answers,
        }, {
          enqueueSync: true,
          outbox: input.outbox as OutboxSeed[] | undefined,
        })
        persisted = true
      } catch {
        // 本地存储失败不能阻挡在线交卷；恢复在线后仍可重试。
      }
    }

    if (!serverMode()) {
      if (persisted) {
        return { recordGid, rev: 0, replayed: false, queued: true, localOnly: true }
      }
      throw new Error('当前不是服务端模式，成绩尚未写入记录')
    }
    const s = session()

    const verifyPrivateDone=(value:LearningRecord):boolean=>{
      if(value.clientSessionId!==input.clientSessionId||value.sourceKey!=='private-paper')throw new Error('纸质答卷记录身份不一致，请人工核对。')
      for(const original of input.answers){
        const current=value.answers.find(a=>a.gid===str(original.questionGid))
        if(!current)continue
        if(current.userAnswer!==str(original.userAnswer)||current.position!==num(original.position) ||
          (opts.privateExpectedPages?.[current.gid]!==undefined&&current.privatePageCount!==opts.privateExpectedPages[current.gid]))
          throw new Error('纸质答卷或原稿冻结版本不一致，请核对服务端记录；不会自动覆盖。')
      }
      return input.answers.every(a=>value.answers.some(x=>x.gid===str(a.questionGid)))
    }
    // 先读可避免「请求已成功但响应丢失」后再次以 baseRev=0 创建冲突或重复记录。
    let existing: LearningRecord | null = null
    try {
      existing = await remoteRecord(s, recordGid)
    } catch(error) {
      if(privateMode&&(error as {status?:number})?.status!==404)throw error
      existing = null
    }
      if(privateMode&&existing&&(existing.clientSessionId!==input.clientSessionId||existing.sourceKey!=='private-paper'))throw new Error('Private answer record identity mismatch')
    if (existing?.status === 'done' && (!existing.clientSessionId || existing.clientSessionId === input.clientSessionId) && (!privateMode||verifyPrivateDone(existing))) {
      await finishLocalSync(owner, recordGid, existing.rev, persisted)
      return { recordGid, rev: existing.rev, replayed: true }
    }

    // 冲突通常来自另一标签页的草稿同步：重读权威 rev 后只重试一次，避免无限覆盖。
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0) {
        try { existing = await remoteRecord(s, recordGid) } catch { /* 保留上次状态 */ }
      if(privateMode&&existing&&(existing.clientSessionId!==input.clientSessionId||existing.sourceKey!=='private-paper'))throw new Error('Private answer record identity mismatch')
        if (existing?.status === 'done' && (!privateMode||verifyPrivateDone(existing))) {
          await finishLocalSync(owner, recordGid, existing.rev, persisted)
          return { recordGid, rev: existing.rev, replayed: true }
        }
      }
      const baseRev = existing?.rev ?? 0
      const answerRevs = new Map(existing?.answers.map((a) => [a.gid, a.rev]) ?? [])
      const confirmed = new Set(existing?.answers
        .filter((a) => a.gradingSource === 'server_confirmed' || a.gradingSource === 'server_auto'
          || a.gradingSource === 'human' || a.reviewStatus === 'confirmed')
        .map((a) => a.gid) ?? [])
      const items: PushItem[] = [{
        entity: 'record', gid: recordGid, op: 'upsert', baseRev,
        payload: { ...input.record, submissionId: input.clientSessionId },
      }]
      for (const answer of input.answers) {
        // 已由 Server 确认的题目不再上行旧自评分；原始答案也不会被批改流程改写。
        const questionGid = str(answer.questionGid)
        if (confirmed.has(questionGid)||(privateMode&&existing?.status==='done'&&existing.answers.some(a=>a.gid===questionGid))) continue
        items.push({
          entity: 'record_answer',
          gid: questionGid,
          op: 'upsert',
          baseRev: answerRevs.get(questionGid) ?? 0,
          payload: { ...answer, recordGid },
        })
      }

      if(backendStorage())for(const event of input.outbox??[]){
        if(event.entity==='review_event')items.push({entity:event.entity,gid:event.gid,op:'upsert',baseRev:0,payload:event.payload})
      }
      try {
        const init:RequestInit = {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            authorization: `Bearer ${s.token}`,
            ...learningClientHeaders(s),
            'Idempotency-Key': input.idempotencyKey || `web-submit:${recordGid}:${baseRev}`,
          },
          body: JSON.stringify({ items }),
        }
        const tracked=await beginTrackedStudyWrite(s,'/v1/sync/push',init)
        const response=await fetch(`${s.baseUrl}/v1/sync/push`,init)
        const body = await response.json().catch(() => null) as {
          results?: PushResult[]
          error?: { message?: string }
        } | null
        if (!response.ok)tracked?.(body,response.status)
  if (!response.ok) throw new Error(body?.error?.message || `交卷失败（${response.status}）`)
        tracked?.(body)
        const results = body?.results ?? []
        const rejected = results.find((r) => r.status === 'rejected')
        if (rejected) throw new Error(rejected.error?.message || '服务端拒绝了本次交卷')
        const conflict = results.find((r) => r.status === 'conflict')
        if (conflict && attempt === 0) continue
        if (conflict) {
          const error = new Error('记录仍在被其他标签页更新，请关闭其他答题页后重试') as Error & {
            code?: string; serverRev?: number
          }
          error.code = 'REVISION_CONFLICT'
          error.serverRev = Number(conflict.serverRev ?? conflict.rev ?? 0)
          if (persisted) await setRecordSyncState(owner, recordGid, 'conflict').catch(() => {})
          throw error
        }
        const recordResult = results[0]
        const verified=privateMode?await remoteRecord(s,recordGid):null
        if(verified&&(verified.status!=='done'||!verifyPrivateDone(verified)))throw new Error('纸质答卷收件或成绩尚未完整确认，请重试同一冻结答卷。')
        const rev = Number(verified?.rev??recordResult?.rev ?? baseRev + 1)
        await finishLocalSync(owner, recordGid, rev, persisted)
        return { recordGid, rev, replayed: false }
      } catch (error) {
        const code = (error as { code?: string } | null)?.code
        if (code !== 'REVISION_CONFLICT' && persisted) {
          await setRecordSyncState(owner, recordGid, 'pending').catch(() => {})
          return {
            recordGid,
            rev: 0,
            replayed: false,
            queued: true,
            syncError: error instanceof Error ? error.message : '网络不可用，成绩已保存在本机',
          }
        }
        throw error
      }
    }
    throw new Error('交卷重试未完成，请稍后再试')
  },
}

async function finishLocalSync(
  owner: OfflineOwner,
  recordGid: string,
  rev: number,
  persisted: boolean,
): Promise<void> {
  if (!persisted) return
  await Promise.all([
    setRecordSyncState(owner, recordGid, 'synced', rev).catch(() => {}),
    markOutboxSynced(owner, `record:${recordGid}`).catch(() => {}),
  ])
}

export interface LearningSubmitInput {
  clientSessionId: string
  recordGid?: string
  record: Record<string, unknown>
  answers: Record<string, unknown>[]
  /** 复习事件 / 其他本地写入随成绩一起进入 outbox。 */
  outbox?: OutboxSeed[]
  idempotencyKey?: string
}

export interface LearningSubmitResult {
  recordGid: string
  rev: number
  replayed: boolean
  /** 已写入本地 IndexedDB，等待恢复在线后补传。 */
  queued?: boolean
  localOnly?: boolean
  syncError?: string
}

interface PushItem {
  entity: string
  gid: string
  op: string
  baseRev: number
  clientUpdatedAt?: number
  payload: Record<string, unknown>
}

interface PushResult {
  index?: number
  status?: string
  rev?: number
  serverRev?: number
  error?: { message?: string }
}

async function pushItems(items: PushItem[]): Promise<PushResult[]> {
  const s = session()
  const init:RequestInit = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${s.token}`,
    },
    body: JSON.stringify({ items }),
  }
  const tracked=await beginTrackedStudyWrite(s,'/v1/sync/push',init)
  const response=await fetch(`${s.baseUrl}/v1/sync/push`,init)
  const body = await response.json().catch(() => null) as {
    results?: PushResult[]
    error?: { message?: string }
  } | null
  if (!response.ok)tracked?.(body,response.status)
  if (!response.ok) throw new Error(body?.error?.message || `保存失败（${response.status}）`)
  tracked?.(body)
  return body?.results ?? []
}

function throwIfRejected(results: PushResult[]): void {
  const bad = results.find((r) => r.status === 'rejected' || r.status === 'conflict')
  if (bad) throw new Error(bad.error?.message || '保存失败：请刷新后重试')
}

function normalizeLocalRecord(detail: RecordDetail): LearningRecord {
  return normalizeLearningRecord({
    ...detail,
    gid: String(detail.id),
    gradingStatus: detail.pendingReview ? 'pending_review' : 'complete',
    answers: detail.answers.map((a) => ({
      ...a,
      questionGid: a.gid || `local:${a.id}`,
      snapshotVersion: 0,
      rev: a.rev ?? 1,
      reviewStatus: a.pendingReview ? 'pending' : 'auto',
    })),
  })
}
