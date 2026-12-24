import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import PortalLogin from '../features/teaching/portal-login'
import PortalRecordsPage from '../features/teaching/portal-records'
import { saveServerSession } from '../shared/api/server-api'

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response
}

const record = {
  gid: 'r1', accountId: 's1', studentNo: '001', studentName: '张三', classId: 'c1', className: '一班',
  paperGid: 'p1', paperName: '期末练习', status: 'submitted', submittedAt: 1760000000000,
  durationSec: 600, score: 0, fullScore: 2, correctRate: 0, pendingReviewCount: 1, rev: 1,
  updatedAt: 1760000000000,
}

const answer = {
  questionGid: 'q1', position: 1, userAnswer: '我的答案', earned: 0, full: 2, correct: false,
  pending: true, pendingReview: true, reviewStatus: 'pending', teacherComment: '',
  question: { stem: '请简述测试', answer: '参考答案', analysis: '', type: 'short', options: [] },
}

describe('Portal 冒烟', () => {
  beforeEach(() => {
    localStorage.clear()
    saveServerSession({ baseUrl: 'http://server', identifier: 't', token: 'token', expiresAt: Date.now() + 60000 })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('学生登录被拒绝且不保存会话', async () => {
    localStorage.clear()
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      accountId: 's1', identifier: '001', role: 'student', displayName: '张三', accessToken: 'x', expiresAt: 1,
    }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mount(PortalLogin)
    const inputs = wrapper.findAll('input')
    await inputs[0].setValue('http://server')
    await inputs[1].setValue('001')
    await inputs[2].setValue('password')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('请使用 Android 学生端')
    expect(localStorage.getItem('qbank-server-session')).toBeNull()
  })

  it('加载详情并保存草稿，保留题干位置与得分', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/v1/classes')) return jsonResponse({ classes: [] })
      if (url.includes('/v1/students')) return jsonResponse({ students: [] })
      if (url.endsWith('/v1/records/r1') && (!init || init.method !== 'PUT')) {
        return jsonResponse({ record, answers: [answer] })
      }
      if (url.endsWith('/grading')) {
        const body = JSON.parse(String(init?.body))
        expect(body.finalize).toBe(false)
        expect(body.answers[0]).toMatchObject({ questionGid: 'q1', earned: 2, pendingReview: false })
        return jsonResponse({
          record: { ...record, score: 2, gradingStatus: 'reviewed' },
          answers: [{ ...answer, earned: 2, pendingReview: false, reviewStatus: 'reviewed' }],
        })
      }
      return jsonResponse({ records: [], students: [], classes: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mount(PortalRecordsPage, { props: { initialGid: 'r1', canGrade: true } })
    await flushPromises()
    expect(wrapper.text()).toContain('请简述测试')
    expect(wrapper.text()).toContain('我的答案')
    const score = wrapper.find('input[type="number"]')
    await score.setValue('2')
    const checks = wrapper.findAll('input[type="checkbox"]')
    await checks[1].setValue(false)
    const save = wrapper.findAll('button').find((button) => button.text().includes('保存草稿'))!
    await save.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('草稿已保存')
    expect(wrapper.text()).toContain('第 1 题')
  })
})
