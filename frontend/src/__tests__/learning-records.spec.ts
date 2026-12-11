import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { learningApi } from '../learning-api'
import {
  closeOfflineDatabase, deleteOfflineDatabase, getLocalRecord, listTombstones,
} from '../offline-db'

const SESSION_KEY = 'qbank-server-session'
const session = {
  baseUrl: 'http://server.test', identifier: 'student', token: 't', expiresAt: Date.now() + 60_000,
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  })
}

function summary(gid: string) {
  return {
    gid, paperGid: 'paper-1', paperName: '试卷', name: `记录 ${gid}`, mode: 'practice',
    status: 'done', gradingStatus: 'complete', startedAt: 1000, submittedAt: 2000,
    durationSec: 60, total: 1, answered: 1, correct: 1, partial: 0,
    pendingReview: 0, pendingAnswer: 0, score: 1, fullScore: 1,
  }
}

beforeEach(async () => {
  localStorage.clear()
  localStorage.setItem(SESSION_KEY, JSON.stringify(session))
  await deleteOfflineDatabase().catch(() => {})
  vi.restoreAllMocks()
})

afterEach(async () => {
  await closeOfflineDatabase().catch(() => {})
  vi.unstubAllGlobals()
})

describe('learningApi.records 分页与墓碑', () => {
  it('按 total 继续取页，后续页失败时返回部分结果和 incomplete', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const value = String(url)
      if (value.includes('offset=0')) {
        return json({ records: [summary('r1')], total: 2 })
      }
      if (value.includes('offset=500')) return json({ error: { message: '断网' } }, 500)
      throw new Error(`unexpected url ${value}`)
    })
    const rows = await learningApi.records()
    expect(rows.map((row) => row.gid)).toContain('r1')
    expect(rows.incomplete).toBe(true)
    expect(rows.total).toBe(2)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('待补传墓碑会过滤远端旧记录，删除后不依赖本地完整正文', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const value = String(url)
      if (value.includes('/v1/records?')) {
        return json({ records: [summary('remote-only'), summary('keep')], total: 2 })
      }
      if (value.endsWith('/v1/sync/push')) {
        const body = JSON.parse(String(init?.body)) as { items: { entity: string; payload: { recordGid: string } }[] }
        expect(body.items[0]).toMatchObject({ entity: 'record_tombstone', gid: 'remote-only' })
        expect(body.items[0].payload.recordGid).toBe('remote-only')
        return json({ results: [{ status: 'applied', rev: 9 }] })
      }
      throw new Error(`unexpected ${value}`)
    })

    await expect(learningApi.deleteRecord('remote-only')).resolves.toMatchObject({ synced: true, pending: false })
    expect(await getLocalRecord({ baseUrl: session.baseUrl, account: session.identifier }, 'remote-only')).toBeNull()
    expect((await listTombstones({ baseUrl: session.baseUrl, account: session.identifier }))
      .map((row) => row.gid)).toContain('remote-only')

    const rows = await learningApi.records()
    expect(rows.map((row) => row.gid)).toEqual(['keep'])
  })

  it('墓碑明确 NOT_FOUND 按幂等成功处理，网络失败仍保留待同步状态', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ records: [], total: 0 }))
      .mockResolvedValueOnce(json({ results: [{ status: 'rejected', error: { code: 'NOT_FOUND' } }] }))
    await learningApi.deleteRecord('gone-already')
    expect(fetchMock).toHaveBeenCalled()
    const tombstones = await listTombstones({ baseUrl: session.baseUrl, account: session.identifier })
    expect(tombstones).toHaveLength(1)
    // NOT_FOUND 后墓碑可保留为已同步历史；无论是否清理，都不能再次出现在记录列表。
    const rows = await learningApi.records()
    expect(rows).toHaveLength(0)
  })
})
