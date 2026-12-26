import { beforeEach, describe, expect, it, vi } from 'vitest'
import { saveServerRecord, type ServerRecordInput } from '../features/editor/server-edit'

const record: ServerRecordInput = {
  paperGid: 'paper-1',
  paperName: '测试卷',
  name: '测试卷 · 在线练习',
  mode: 'practice',
  status: 'ongoing',
  scope: 'sheet',
  startedAt: 1_700_000_000_000,
  submittedAt: 0,
  durationSec: 0,
  score: 0,
  fullScore: 10,
  correctRate: 0,
  markedJson: '',
  session: {
    clientSessionId: 'web-session-1',
    sessionMode: 'practice',
    sourceType: 'paper',
    preset: 'paper_practice',
    settingsJson: '{}',
    selectionJson: '{"questionGids":["q-1"]}',
  },
}

describe('Web 服务端记录（Task 10 会话复用）', () => {
  beforeEach(() => {
    localStorage.setItem('qbank-server-session', JSON.stringify({
      baseUrl: 'http://server.test', identifier: 'u', token: 't', expiresAt: Date.now() + 60_000,
    }))
  })

  it('开考记录用稳定 gid 与 baseRev=0 上行，并带回服务端 rev', async () => {
    const bodies: any[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      return new Response(JSON.stringify({
        results: [{ entity: 'record', status: 'applied', rev: 1, seq: 9 }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))

    const saved = await saveServerRecord(record, [], { recordGid: 'web-session-1', baseRev: 0 })

    expect(saved).toEqual({ recordGid: 'web-session-1', rev: 1 })
    expect(bodies[0].items[0]).toMatchObject({ entity: 'record', gid: 'web-session-1', baseRev: 0 })
    expect(bodies[0].items[0].payload.session.clientSessionId).toBe('web-session-1')
  })

  it('交卷复用同一 gid，并用服务端 rev 做乐观锁', async () => {
    const bodies: any[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      return new Response(JSON.stringify({
        results: [{ entity: 'record', status: 'applied', rev: 2, seq: 10 }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))

    const saved = await saveServerRecord(
      { ...record, status: 'done', submittedAt: 1_700_000_100_000, score: 8, correctRate: 80 },
      [],
      { recordGid: 'web-session-1', baseRev: 1 },
    )

    expect(saved).toEqual({ recordGid: 'web-session-1', rev: 2 })
    expect(bodies[0].items[0]).toMatchObject({ gid: 'web-session-1', baseRev: 1 })
    expect(bodies[0].items[0].payload.status).toBe('done')
  })
})
