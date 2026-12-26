import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerPaper } from '../shared/api/server-api'
import {
  closeOfflineDatabase, currentOfflineOwner, deleteLocalRecord, deleteOfflineDatabase,
  deletePaperContent, getLocalRecord, getPackage, listLocalRecords, listOutbox,
  listTombstones, saveSubmittedRecord,
} from '../features/learning/offline-db'
import {
  enqueueDownloads, fetchContentVersions, installedPackages, markContentUpdates,
  offlineDownloads, runDownloadQueue,
} from '../features/learning/offline-content'
import type { OfflineContentProvider } from '../features/learning/offline-content'
import { flushOutbox, retryAllOutbox } from '../features/learning/offline-sync'
import { learningApi } from '../features/learning/learning-api'
import { offlineCapabilities } from '../features/learning/offline-sw'

const SESSION_KEY = 'qbank-server-session'
const owner = { baseUrl: 'http://server.test', account: 'student' }

function paper(gid: string, contentRev = 1, stem = '1+1=?'): ServerPaper {
  return {
    gid,
    setGid: 'set-1',
    name: `试卷 ${gid}`,
    profile: 'GENERAL',
    description: '',
    sourceKind: 'exercise',
    contentRev,
    durationMin: 10,
    totalScore: 10,
    rev: contentRev,
    questionCount: 1,
    questions: [{
      gid: `${gid}-q1`,
      paperGid: gid,
      position: 0,
      type: 'single',
      stem,
      material: '',
      options: [{ key: 'A', text: '2' }],
      answer: 'A',
      analysis: '',
      knowledge: '',
      difficulty: 1,
      subject: '',
      responseJson: null,
      gradingJson: null,
      disabled: false,
      rev: 1,
    }],
  } as unknown as ServerPaper
}

function provider(overrides: Partial<OfflineContentProvider> = {}): OfflineContentProvider {
  return {
    paper: async (gid) => paper(gid),
    ...overrides,
  }
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function input(recordGid = 'web-offline-1') {
  return {
    clientSessionId: 'session-offline-1',
    recordGid,
    record: {
      paperGid: 'paper-1', paperName: '试卷', name: '试卷 · 练习', mode: 'practice',
      status: 'done', score: 1, fullScore: 1, submittedAt: Date.now(),
    },
    answers: [{
      questionGid: 'paper-1-q1', position: 0, userAnswer: 'A',
      correct: true, earned: 1, full: 1,
    }],
  }
}

beforeEach(async () => {
  localStorage.clear()
  await deleteOfflineDatabase().catch(() => {})
  offlineDownloads.tasks.splice(0)
  vi.restoreAllMocks()
})

afterEach(async () => {
  await closeOfflineDatabase().catch(() => {})
})

describe('离线内容包：版本、范围与下载队列', () => {
  it('版本检查携带 includeHash/ETag，并能识别可更新内容', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      baseUrl: 'http://server.test', identifier: 'student', token: 't', expiresAt: Date.now() + 60_000,
    }))
    const calls: { url: string; headers: Record<string, string> }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), headers: init.headers as Record<string, string> })
      if (calls.length === 1) {
        return json({
          papers: [{ gid: 'paper-1', contentRev: 2, contentHash: 'a'.repeat(64) }],
          sets: [], libraries: [], serverTime: 1,
        }, 200, { etag: '"v1"' })
      }
      return new Response(null, { status: 304 })
    }))

    const first = await fetchContentVersions({ setGid: 'set-1' })
    expect(first.notModified).toBe(false)
    expect(first.etag).toBe('"v1"')
    expect(calls[0].url).toContain('/v1/content/versions?')
    expect(calls[0].url).toContain('setGid=set-1')
    expect(calls[0].url).toContain('includeHash=true')

    const second = await fetchContentVersions({ setGid: 'set-1' })
    expect(second.notModified).toBe(true)
    expect(calls[1].headers['if-none-match']).toBe('"v1"')

    await enqueueDownloads([{ scope: 'paper', gid: 'paper-1', setId: 7, setTitle: '组' }], owner, { autoStart: false })
    await runDownloadQueue(owner, provider())
    const packages = await markContentUpdates(owner, first)
    expect(packages[0].updateStatus).toBe('available')
  })

  it('单卷/多选/分组/背诵范围共用队列，重复请求不会下载第二份', async () => {
    const accepted = await enqueueDownloads([
      { scope: 'paper', gid: 'paper-1', setId: 7, setTitle: '组' },
      { scope: 'paper', gid: 'paper-1', setId: 7, setTitle: '组' },
      { scope: 'paper', gid: 'paper-2', setId: 7, setTitle: '组' },
      { scope: 'recite', gid: 'recite-1', title: '背诵' },
    ], owner, { autoStart: false })
    expect(accepted).toHaveLength(3)

    await runDownloadQueue(owner, provider())
    expect((await getPackage(owner, 'paper', 'paper-1'))?.status).toBe('downloaded')
    expect((await getPackage(owner, 'paper', 'paper-2'))?.status).toBe('downloaded')
    expect((await getPackage(owner, 'recite', 'recite-1'))?.scope).toBe('recite')
    expect((await installedPackages(owner, 7))).toHaveLength(2)

    const again = await enqueueDownloads([
      { scope: 'paper', gid: 'paper-1', setId: 7 },
    ], owner, { autoStart: false })
    expect(again).toHaveLength(0)
  })

  it('新版本下载失败时保留旧包与旧题面', async () => {
    await enqueueDownloads([{ scope: 'paper', gid: 'paper-1', setId: 7 }], owner, { autoStart: false })
    await runDownloadQueue(owner, provider({ paper: async () => paper('paper-1', 1, '旧题面') }))
    const before = await getPackage(owner, 'paper', 'paper-1')
    expect(before?.manifest.contentRev).toBe(1)

    await enqueueDownloads([{
      scope: 'paper', gid: 'paper-1', setId: 7, force: true, version: { contentRev: 2 },
    }], owner, { autoStart: false })
    await runDownloadQueue(owner, provider({
      paper: async () => { throw new Error('下载中断') },
    }))

    const after = await getPackage(owner, 'paper', 'paper-1')
    expect(after?.status).toBe('downloaded')
    expect(after?.manifest.contentRev).toBe(1)
    expect((after?.detail as ServerPaper).questions[0].stem).toBe('旧题面')
    expect(after?.updateStatus).toBe('failed')
  })
})

describe('用户数据独立于内容包', () => {
  it('删除下载内容保留成绩、答案与 outbox；删除记录需要确认并保留 tombstone', async () => {
    await enqueueDownloads([{ scope: 'paper', gid: 'paper-1', setId: 7 }], owner, { autoStart: false })
    await runDownloadQueue(owner, provider())
    await saveSubmittedRecord(owner, input('web-1'))

    await deletePaperContent(owner, 'paper-1', { acknowledgePending: true })
    expect(await getPackage(owner, 'paper', 'paper-1')).toBeNull()
    expect((await getLocalRecord(owner, 'web-1'))?.answers).toHaveLength(1)
    expect((await listOutbox(owner)).length).toBeGreaterThan(0)

    await expect(deleteLocalRecord(owner, 'web-1')).rejects.toMatchObject({
      code: 'unsynced_confirmation_required',
    })
    await deleteLocalRecord(owner, 'web-1', { confirmUnsynced: true })
    expect(await getLocalRecord(owner, 'web-1')).toBeNull()
    expect((await listTombstones(owner))[0].gid).toBe('web-1')
  })
})

describe('离线交卷与 outbox 补传', () => {
  it('无 session 也持久化成绩、逐题答案与复习事件', async () => {
    const seed = {
      id: 'review:result:web-offline-1:paper-1-q1:1',
      kind: 'review_event' as const,
      entity: 'review_event',
      gid: 'result:web-offline-1:paper-1-q1:1',
      payload: { eventId: 'result:web-offline-1:paper-1-q1:1', outcome: 'correct' },
      recordGid: 'web-offline-1',
    }
    const saved = await learningApi.submit({ ...input(), outbox: [seed] })
    expect(saved).toMatchObject({ recordGid: 'web-offline-1', queued: true, localOnly: true })

    const local = await getLocalRecord(currentOfflineOwner(), 'web-offline-1')
    expect(local?.answers[0]).toMatchObject({ questionGid: 'paper-1-q1', userAnswer: 'A' })
    const outbox = await listOutbox(currentOfflineOwner())
    expect(outbox.map((row) => row.kind)).toEqual(expect.arrayContaining(['record_submit', 'review_event']))
  })

  it('恢复在线后按稳定幂等键补传一次，重复调用不重复写入', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      baseUrl: 'http://server.test', identifier: 'student', token: 't', expiresAt: Date.now() + 60_000,
    }))
    const activeOwner = currentOfflineOwner()
    await saveSubmittedRecord(activeOwner, input())

    const pushCalls: { headers: Record<string, string>; body: any }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (String(url).includes('/v1/records/')) {
        return json({ error: { message: 'not found' } }, 404)
      }
      expect(String(url)).toBe('http://server.test/v1/sync/push')
      pushCalls.push({
        headers: init.headers as Record<string, string>,
        body: JSON.parse(String(init.body)),
      })
      return json({ results: [{ status: 'applied', rev: 3 }] })
    }))

    const first = await flushOutbox(activeOwner)
    expect(first.synced).toBe(1)
    expect(pushCalls).toHaveLength(1)
    expect(pushCalls[0].headers['Idempotency-Key']).toBe('web-submit:web-offline-1:0')
    expect(pushCalls[0].body.items[0]).toMatchObject({ entity: 'record', gid: 'web-offline-1', baseRev: 0 })
    expect((await listOutbox(activeOwner))[0].status).toBe('synced')
    expect((await getLocalRecord(activeOwner, 'web-offline-1'))?.syncState).toBe('synced')

    const second = await flushOutbox(activeOwner)
    expect(second.attempted).toBe(0)
    expect(pushCalls).toHaveLength(1)

    const retried = await retryAllOutbox(activeOwner)
    expect(retried.attempted).toBe(0)
    expect(pushCalls).toHaveLength(1)
    expect((await listLocalRecords(activeOwner)).filter((row) => row.gid === 'web-offline-1')).toHaveLength(1)
  })

  it('关闭并重新打开数据库后本地记录与待同步队列仍可恢复', async () => {
    const activeOwner = currentOfflineOwner()
    await saveSubmittedRecord(activeOwner, input())
    await closeOfflineDatabase()

    const restored = await getLocalRecord(activeOwner, 'web-offline-1')
    expect(restored?.status).toBe('done')
    expect(restored?.answers).toHaveLength(1)
    expect((await listOutbox(activeOwner))[0].kind).toBe('record_submit')
    expect((await listLocalRecords(activeOwner))[0].gid).toBe('web-offline-1')
  })
})

describe('离线能力检测', () => {
  it('HTTP 局域网明确不支持冷启动，HTTPS + SW 才可用', () => {
    const http = offlineCapabilities({ indexedDb: true, serviceWorker: true, secureContext: false })
    expect(http.coldStart).toBe(false)
    expect(http.reason).toContain('HTTP')

    const https = offlineCapabilities({ indexedDb: true, serviceWorker: true, secureContext: true })
    expect(https.coldStart).toBe(true)

    const noIdb = offlineCapabilities({ indexedDb: false, serviceWorker: true, secureContext: true })
    expect(noIdb.coldStart).toBe(false)
  })
})
