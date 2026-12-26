import {studyRecoveryMessage,assertStudyRecovery,recoveryWitness} from './study-recovery'
/**
 * 离线 outbox 补传：成绩、逐题答案、复习事件和删除 tombstone 共用一条队列。
 *
 * 补传使用稳定的 Idempotency-Key / recordGid：同一份本地成绩重试不会生成
 * 第二条服务端记录；冲突保留在 outbox，等待用户处理而不是静默丢数据。
 */
import { reactive } from 'vue'
import {
  currentOfflineOwner, listOutbox, markOutboxSynced, outboxCounts,
  setRecordSyncState, updateOutboxItem,
} from './offline-db'
import type { OfflineOwner, OutboxItem } from './offline-db'
import { learningApi } from './learning-api'
import { loadServerSession, request } from '../../shared/api/server-api'
import { learningClientHeaders } from './learning-client'

export interface OutboxSummary {
  pending: number
  failed: number
  conflict: number
  synced: number
  total: number
}

export interface OutboxFlushResult {
  attempted: number
  synced: number
  failed: number
  conflicts: number
  skipped: number
}

export const offlineSyncState = reactive({
  busy: false,
  summary: { pending: 0, failed: 0, conflict: 0, synced: 0, total: 0 } as OutboxSummary,
  lastError: '',
  lastSyncedAt: 0,
})

function ownerId(owner: OfflineOwner | string): string {
  return typeof owner === 'string' ? owner : `${owner.baseUrl || 'local'}::${owner.account || 'local'}`
}

export async function refreshOfflineSyncSummary(
  owner: OfflineOwner | string = currentOfflineOwner(),
): Promise<OutboxSummary> {
  try {
    const counts = await outboxCounts(ownerId(owner))
    offlineSyncState.summary = counts
    return counts
  } catch {
    return offlineSyncState.summary
  }
}

function retryDelay(attempts: number): number {
  return Math.min(5 * 60_000, 1000 * 2 ** Math.min(8, Math.max(0, attempts)))
}

function failureStatus(item: OutboxItem, error: unknown): 'failed' | 'conflict' | 'pending' {
  const code = (error as { code?: string } | null)?.code
  const message = error instanceof Error ? error.message : String(error || '')
  if (code === 'REVISION_CONFLICT' || /冲突|rev/i.test(message) && code !== 'offline') return 'conflict'
  if (code === 'offline' || /连不上|Failed to fetch|NetworkError|网络/i.test(message)) return 'pending'
  return 'failed'
}

async function markFailure(item: OutboxItem, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error || '同步失败')
  item.attempts += 1
  item.status = failureStatus(item, error)
  item.lastError = message
  item.updatedAt = Date.now()
  item.nextAttemptAt = item.status === 'conflict' ? 0 : Date.now() + retryDelay(item.attempts)
  await updateOutboxItem(item)
}

export async function flushOutbox(
  owner: OfflineOwner | string = currentOfflineOwner(),
  opts: { force?: boolean; limit?: number } = {},
): Promise<OutboxFlushResult> {
  const result: OutboxFlushResult = { attempted: 0, synced: 0, failed: 0, conflicts: 0, skipped: 0 }
  const key = ownerId(owner)
  if (offlineSyncState.busy) return result
  const session = loadServerSession()
  if (!session) {
    offlineSyncState.lastError = '当前没有登录会话，待同步数据会在重新登录后补传。'
    await refreshOfflineSyncSummary(key)
    return result
  }
  if(studyRecoveryMessage(session)){offlineSyncState.lastError=studyRecoveryMessage(session);return result}
  offlineSyncState.busy = true
  offlineSyncState.lastError = ''
  try {
    const now = Date.now()
    const rows = (await listOutbox(key))
      .filter((item) => item.status !== 'synced'
        && item.status !== 'syncing'
        && (opts.force || item.nextAttemptAt <= now))
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, opts.limit ?? 50)
    for (const item of rows) {
      if(recoveryWitness(session)){try{await assertStudyRecovery(session)}catch(error){offlineSyncState.lastError=String(error);break}}
      result.attempted += 1
      try {
        if (item.kind === 'record_submit') {
          const record = (item.payload.record ?? {}) as Record<string, unknown>
          const answers = Array.isArray(item.payload.answers)
            ? item.payload.answers as Record<string, unknown>[]
            : []
          const recordGid = item.recordGid || item.gid
          const saved = await learningApi.submit({
            clientSessionId: String(item.clientSessionId || item.payload.clientSessionId || recordGid),
            recordGid,
            record,
            answers,
            idempotencyKey: item.idempotencyKey,
          }, { persistLocal: false })
          item.status = 'synced'
          item.serverRev = saved.rev
          item.lastError = undefined
          item.updatedAt = Date.now()
          await updateOutboxItem(item)
          await setRecordSyncState(key, recordGid, 'synced', saved.rev).catch(() => {})
          result.synced += 1
          continue
        }

        const response = await request<{
          results?: { status?: string; rev?: number; serverRev?: number; error?: { message?: string; code?: string } }[]
          error?: { message?: string }
        }>(session, '/v1/sync/push', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...learningClientHeaders(session),
            'Idempotency-Key': item.idempotencyKey || `web-outbox:${item.id}`,
          },
          body: JSON.stringify({
            batchId: item.idempotencyKey || `web-outbox:${item.id}`,
            items: [{
              entity: item.entity,
              gid: item.gid,
              op: item.op || 'upsert',
              baseRev: item.baseRev ?? 0,
              payload: item.payload,
            }],
          }),
        })
        // 每次只推送一条。HTTP 成功后仍要看该条的处理结果，冲突项需要保留在本地。
        const row = response.results?.[0]
        if (row?.status === 'applied' || row?.status === 'merged') {
          item.status = 'synced'
          item.serverRev = Number(row.rev ?? item.baseRev + 1)
          item.lastError = undefined
          item.updatedAt = Date.now()
          await updateOutboxItem(item)
          result.synced += 1
        } else if (item.kind === 'tombstone'
          && ['NOT_FOUND', 'not_found', 'record_not_found'].includes(String(row?.error?.code || ''))) {
          // 删除本来就是幂等操作：目标记录已不存在时，墓碑可以完成。
          item.status = 'synced'
          item.lastError = undefined
          item.updatedAt = Date.now()
          await updateOutboxItem(item)
          result.synced += 1
        } else if (row?.status === 'conflict') {
          item.status = 'conflict'
          item.lastError = row.error?.message || '服务端有更新，需要确认后重试'
          item.updatedAt = Date.now()
          await updateOutboxItem(item)
          result.conflicts += 1
        } else {
          await markFailure(item, new Error(row?.error?.message || '服务端拒绝了本次同步'))
          result.failed += 1
        }
      } catch (error) {
        if(studyRecoveryMessage(session)){offlineSyncState.lastError=studyRecoveryMessage(session);break}
        await markFailure(item, error)
        if (failureStatus(item, error) === 'conflict') result.conflicts += 1
        else result.failed += 1
      }
    }
    if (result.synced) offlineSyncState.lastSyncedAt = Date.now()
  } finally {
    offlineSyncState.busy = false
    await refreshOfflineSyncSummary(key)
  }
  return result
}

export async function retryOutboxItem(
  id: string,
  owner: OfflineOwner | string = currentOfflineOwner(),
): Promise<boolean> {
  const key = ownerId(owner)
  const rows = await listOutbox(key)
  const item = rows.find((row) => row.id.endsWith(`outbox:${id}`) || row.id === id)
  if (!item) return false
  item.status = 'pending'
  item.attempts = 0
  item.nextAttemptAt = 0
  item.lastError = undefined
  await updateOutboxItem(item)
  await flushOutbox(key, { force: true, limit: 1 })
  return true
}

export async function retryAllOutbox(
  owner: OfflineOwner | string = currentOfflineOwner(),
): Promise<OutboxFlushResult> {
  return flushOutbox(owner, { force: true, limit: 200 })
}

let stopAutoSync: (() => void) | null = null

/** 页面恢复在线 / 回到前台 / 定时检查时自动补传；失败不打断学习。 */
export function startOutboxAutoSync(intervalMs = 60_000): () => void {
  if (stopAutoSync) return stopAutoSync
  const tick = () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    void flushOutbox().catch(() => {})
  }
  const onVisibility = () => { if (document.visibilityState === 'visible') tick() }
  const timer = setInterval(tick, intervalMs)
  if (typeof window !== 'undefined') {
    window.addEventListener('online', tick)
    window.addEventListener('qbank:records-changed', tick)
    document.addEventListener('visibilitychange', onVisibility)
  }
  tick()
  stopAutoSync = () => {
    clearInterval(timer)
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', tick)
      window.removeEventListener('qbank:records-changed', tick)
      document.removeEventListener('visibilitychange', onVisibility)
    }
    stopAutoSync = null
  }
  return stopAutoSync
}
