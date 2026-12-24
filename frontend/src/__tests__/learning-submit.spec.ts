import { beforeEach, describe, expect, it, vi } from 'vitest'
import { learningApi } from '../features/learning/learning-api'

const SESSION_KEY = 'qbank-server-session'

function json(body: unknown, ok = true, status = 200): Response {
  return {
    ok, status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response
}

const input = {
  clientSessionId: 'draft-session-1',
  recordGid: 'web-draft-session-1',
  record: { status: 'done', score: 2 },
  answers: [{ questionGid: 'q1', earned: 2, correct: true }],
}

describe('learning submit idempotency', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      baseUrl: 'http://server.test', identifier: 'student', token: 'token', expiresAt: 0,
    }))
    vi.restoreAllMocks()
  })

  it('成功提交携带固定 recordGid、submissionId 与幂等键', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).includes('/v1/records/')) {
        return json({ error: { message: 'not found' } }, false, 404)
      }
      expect(String(url)).toBe('http://server.test/v1/sync/push')
      expect(init?.method).toBe('POST')
      const headers = init?.headers as Record<string, string>
      expect(headers['Idempotency-Key']).toContain('web-submit:web-draft-session-1:0')
      const body = JSON.parse(String(init?.body)) as { items: any[] }
      expect(body.items[0].gid).toBe('web-draft-session-1')
      expect(body.items[0].payload.submissionId).toBe('draft-session-1')
      expect(body.items).toHaveLength(2)
      return json({ results: [{ status: 'applied', rev: 1 }, { status: 'applied', rev: 1 }] })
    })
    const result = await learningApi.submit(input)
    expect(result).toMatchObject({ recordGid: 'web-draft-session-1', rev: 1, replayed: false })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('响应丢失后重查已 done 的同一客户端会话，不再次 push', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({
      gid: 'web-draft-session-1', clientSessionId: 'draft-session-1', status: 'done', rev: 4,
      answers: [],
    }))
    const result = await learningApi.submit(input)
    expect(result).toMatchObject({ rev: 4, replayed: true })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('一次修订冲突会重读最新 rev 并重试；持续冲突不伪装为成功', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ gid: 'web-draft-session-1', status: 'ongoing', rev: 7, answers: [] }))
      .mockResolvedValueOnce(json({ results: [{ index: 0, status: 'conflict', serverRev: 8 }] }))
      .mockResolvedValueOnce(json({ gid: 'web-draft-session-1', status: 'ongoing', rev: 8, answers: [] }))
      .mockResolvedValueOnce(json({ results: [{ status: 'applied', rev: 9 }, { status: 'applied', rev: 1 }] }))
    await expect(learningApi.submit(input)).resolves.toMatchObject({ rev: 9, replayed: false })
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('连续修订冲突返回明确错误，等待用户稍后重试', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValue(json({ gid: 'web-draft-session-1', status: 'ongoing', rev: 7, answers: [] }))
      .mockResolvedValue(json({ results: [{ index: 0, status: 'conflict', serverRev: 8 }] }))
    await expect(learningApi.submit(input)).rejects.toMatchObject({
      code: 'REVISION_CONFLICT', serverRev: 8,
    })
  })

  it('已由教师确认的答案不会被客户端旧自评分覆盖', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({
        gid: 'web-draft-session-1', status: 'ongoing', rev: 2,
        answers: [{ questionGid: 'q1', rev: 5, gradingSource: 'human', reviewStatus: 'confirmed' }],
      }))
      .mockImplementationOnce(async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { items: any[] }
        expect(body.items).toHaveLength(1)
        expect(body.items[0].entity).toBe('record')
        return json({ results: [{ status: 'applied', rev: 3 }] })
      })
    await learningApi.submit(input)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
