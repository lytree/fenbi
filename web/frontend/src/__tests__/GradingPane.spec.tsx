import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  queue: vi.fn(),
  detail: vi.fn(),
  confirm: vi.fn(),
  suggest: vi.fn(),
  preview: vi.fn(),
  attempt: vi.fn(),
}))

vi.mock('../server-api', () => ({
  loadServerSession: () => ({ baseUrl: 'http://localhost', token: 'test', identifier: 'teacher' }),
  serverGradingQueue: api.queue,
  serverGradingRecord: api.detail,
  serverConfirmGrade: api.confirm,
  serverSuggestGrade: api.suggest,
  serverPreviewAttempt: api.preview,
  serverConfirmAttempt: api.attempt,
}))

import GradingPane from '../components/GradingPane'

describe('GradingPane 旧记录证据与已确认成绩', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.detail.mockResolvedValue({ revisions: [], aiConfigured: false })
  })

  it('无快照时显示账号所属当前题目和明确警告，已确认分数/评语不丢失', async () => {
    api.queue.mockResolvedValue({
      total: 1,
      offset: 0,
      limit: 100,
      items: [{
        recordGid: 'r1',
        paperGid: 'p1',
        paperName: '旧记录卷',
        questionGid: 'q1',
        position: 0,
        userAnswer: '主观作答',
        earned: 8,
        full: 10,
        pending: false,
        pendingReview: false,
        reviewStatus: 'confirmed',
        selfEarned: 3,
        comment: '人工评语',
        rev: 2,
        snapshot: null,
        evidenceSource: 'current',
        currentQuestion: {
          type: 'subjective',
          stem: '当前题干',
          answer: '当前参考答案',
          analysis: '当前解析',
          keywords: '评分要点',
          score: 10,
        },
      }],
    })
    const wrapper = mount(GradingPane)
    await flushPromises()

    expect(wrapper.text()).toContain('共 1 条')
    expect(wrapper.text()).not.toContain('[object Object]')
    expect(wrapper.text()).toContain('当前题干')
    expect(wrapper.text()).toContain('当前参考答案')
    expect(wrapper.text()).toContain('评分要点')
    expect(wrapper.text()).toContain('本题没有历史快照')
    expect((wrapper.find('input[type="number"]').element as HTMLInputElement).value).toBe('8')
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('人工评语')
  })
})
