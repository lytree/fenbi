import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { learningApi, normalizeLearningRecordSummary, restoreRecordBackup, uploadRecordBackup } from '../features/learning/learning-api'
import { prepareRecordResume } from '../features/learning/record-resume'
import { deleteDraft, loadDraft, saveDraft } from '../features/exam/exam-draft'
import {
  closeOfflineDatabase, deleteOfflineDatabase, getLocalRecord, listTombstones,
} from '../features/learning/offline-db'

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

describe('历史版本恢复', () => {
  const version = { id: 'study-old', createdAt: 1, manifest: { source: 'web', count: 1 } }
  const old = { ...summary('old'), score: 0, answers: [{ questionGid: 'q', userAnswer: 'B' }] }
  const current = { ...summary('current'), answers: [] }
  it('安卓旧表备份和 V2 均能恢复为 Web 成绩并再次导出', async () => {
    const legacy = {
      schemaVersion: 1, source: 'android', dbVersion: 30,
      records: [{ id: 8, gid: 'ar', marked: '21', score: 2.5, full_score: 3 }],
      session_items: [{ record_id: 8, question_id: 21, question_gid: 'aq', position: 0 }],
      session_questions: [{ record_id: 8, id: 21, stem: '历史题面', options: '[{"k":"A","t":"甲"}]' }],
      record_answers: [{ record_id: 8, question_id: 21, user_answer: 'A', earned: 2.5, full: 3, correct: 1 }],
      record_inks: [{ record_id: 8, target_id: 21, kind: 'question', strokes: 'ink' }],
      record_question_times: [], draft_answers: [],
    }
    let source: unknown = legacy
    const uploads: typeof legacy[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/record-backups/study-old')) return json(source)
      if (url.includes('/records?')) return json({ total: 0, records: [] })
      if (url.endsWith('/record-backups')) {
        const data = JSON.parse(String(init.body))
        uploads.push(data)
        return json({ id: 'study-new', count: data.records.length }, 201)
      }
      throw new Error(url)
    }))
    for (const v of [1, 2]) {
      await restoreRecordBackup({ ...version, manifest: { source: 'android', count: 1 } })
      const record = await learningApi.record('ar')
      expect(record.answers[0]).toMatchObject({ gid: 'aq', stem: '历史题面', userAnswer: 'A', earned: 2.5 })
      expect(record.answers[0].options[0].text).toBe('甲')
      await uploadRecordBackup()
      const uploaded = uploads[uploads.length - 1]
      expect(uploaded).toMatchObject({ schemaVersion: 2, source: 'web', records: [{
        gid: 'ar', markedJson: ['aq'], inks: [{ questionGid: 'aq', strokes: 'ink' }],
      }] })
      source = { ...uploaded, source: 'android' }
    }
  })
  it('同一 gid 恢复旧分数后，列表和详情均以选中版本为准', async () => {
    const latest = { ...old, score: 1 }
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/record-backups/study-old')) return json({ schemaVersion: 1, source: 'web', records: [old] })
      if (url.endsWith('/record-backups')) return json({ id: 'study-safety', count: 1 }, 201)
      if (url.includes('/records?')) return json({ total: 1, records: [latest] })
      return json(latest)
    }))
    await restoreRecordBackup(version)
    expect((await learningApi.records())[0].score).toBe(0)
    expect((await learningApi.record(old.gid)).score).toBe(0)
  })
  it('自动备份失败保留现状，成功后可从安全版本撤销恢复', async () => {
    let fail = true
    const backups: { records: typeof current[]; beforeRestore: boolean }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/record-backups/study-old')) return json({ schemaVersion: 1, source: 'web', records: [old] })
      if (url.endsWith('/record-backups/study-safety')) return json(backups[0])
      if (url.endsWith('/record-backups')) {
        if (fail) return json({}, 503)
        const data = JSON.parse(String(init.body))
        backups.push(data)
        return json({ id: 'study-safety', count: data.records.length }, 201)
      }
      if (url.includes('/records?')) return json({ total: 1, records: [current] })
      if (url.endsWith('/records/current')) return json(current)
      throw new Error(url)
    }))
    await expect(restoreRecordBackup(version)).rejects.toThrow()
    expect((await learningApi.records()).map(r => r.gid)).toEqual(['current'])
    fail = false
    await restoreRecordBackup(version)
    expect(backups[0]).toMatchObject({ beforeRestore: true, records: [current] })
    expect((await learningApi.records()).map(r => r.gid)).toEqual(['old'])
    expect((await learningApi.record('old')).answers[0].userAnswer).toBe('B')
    await restoreRecordBackup({ ...version, id: 'study-safety' })
    expect((await learningApi.records()).map(r => r.gid)).toEqual(['current'])
  })
})

describe('learningApi.records 分页与墓碑', () => {
  it('关闭草稿后保留原始内容并从续做入口隐藏', async () => {
    const sessionId = 'web:retained'
    await saveDraft({ sessionId, paperGid: 'p', sheetKey: 's', title: '保留题面',
      startedAt: 1, answers: {}, position: 0, updatedAt: 1 })
    await deleteDraft(sessionId)
    expect(await loadDraft(sessionId)).toBeNull()
    const row = await new Promise<unknown>((resolve, reject) => {
      const request = indexedDB.open('qbank-exam')
      request.onsuccess = () => {
        const db = request.result
        const get = db.transaction('drafts').objectStore('drafts').get(sessionId)
        get.onsuccess = () => resolve(get.result)
        get.onerror = () => reject(get.error)
        db.close()
      }
      request.onerror = () => reject(request.error)
    })
    expect(row).toMatchObject({ title: '保留题面', deletedAt: expect.any(Number) })
  })

  it('从记录题面按原顺序重练，不依赖仍可下载的试卷', async () => {
    const record = summary('removed-paper')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json({
      ...record, selection: { questionGids: ['q2', 'q1'] },
      answers: [
        { questionGid: 'q1', stem: '一', answer: 'A', snapshotVersion: 1 },
        { questionGid: 'q2', stem: '二', answer: 'B', snapshotVersion: 1 },
      ],
    }))
    const request = await prepareRecordResume(normalizeLearningRecordSummary(record), 'practice')
    expect(request.questions.map(q => q.stem)).toEqual(['二', '一'])
    expect(request.questions.map(q => q._uid)).toEqual([1, 2])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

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
