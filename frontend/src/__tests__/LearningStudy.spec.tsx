import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import * as platform from '../shared/core/platform'
import type { Question, Sheet } from '../types'
import type { LearningRecordSummary } from '../features/learning/learning-api'

const mocks = vi.hoisted(() => ({
  records: vi.fn(),
  record: vi.fn(),
  download: vi.fn(),
  loadSheets: vi.fn(),
  syncReview: vi.fn(),
  serverMode: vi.fn(() => false),
}))

vi.mock('../features/learning/learning-api', () => ({ learningApi: { records: mocks.records, record: mocks.record } }))
vi.mock('../shared/api/api', () => ({ serverMode: mocks.serverMode }))
vi.mock('../features/editor/paper-store', () => ({
  loadQuestionSheetsForGids: mocks.loadSheets,
  toast: vi.fn(),
}))
vi.mock('../features/exam/attempt-package', () => ({ downloadAttemptPackage: mocks.download }))
vi.mock('../features/learning/review', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/learning/review')>()
  return { ...actual, syncReviewFromServer: mocks.syncReview }
})

import LearningStudy from '../components/learning/LearningStudy'
import { emptyReviewData, saveReviewData } from '../features/learning/review'

const NOW = new Date(2026, 11, 10, 12, 0, 0).getTime()

function summary(index: number, patch: Partial<LearningRecordSummary> = {}): LearningRecordSummary {
  return {
    gid: `r${index}`,
    paperGid: 'paper-1',
    paperName: index % 2 ? '行测' : '申论',
    name: `记录 ${index}`,
    mode: 'practice',
    status: 'done',
    gradingStatus: 'complete',
    startedAt: NOW - index * 1000,
    submittedAt: NOW - index * 1000,
    durationSec: 60,
    total: 5,
    answered: 5,
    correct: 4,
    partial: 0,
    pendingReview: 0,
    pendingAnswer: 0,
    score: 80,
    fullScore: 100,
    correctRate: 0.8,
    rev: 1,
    updatedAt: NOW,
    ...patch,
  }
}

function mountStudy(initialTab: 'overview' | 'records' | 'review' = 'overview', extra: Record<string, unknown> = {}) {
  return mount(LearningStudy, {
    props: {
      initialTab,
      onStart: vi.fn(),
      onOpenRecord: vi.fn(),
      onOpenLibrary: vi.fn(),
      ...extra,
    },
  })
}

describe('LearningStudy 学习中心', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(NOW)
    localStorage.clear()
    window.history.replaceState(null, '', '/client/')
    vi.clearAllMocks()
    mocks.syncReview.mockResolvedValue({ pulled: 0, pushed: 0, failed: 0, usedServer: false })
    mocks.records.mockResolvedValue([summary(0), summary(1)])
    mocks.record.mockResolvedValue({
      gid: 'r0', paperGid: 'paper-1', mode: 'practice', answers: [],
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('概览显示今日 / 连续天数与继续上次，快捷入口可跳转', async () => {
    localStorage.setItem('qbank-last-exam-gids', JSON.stringify(['q1', 'q2']))
    localStorage.setItem('qbank-last-exam-name', '上次模考')
    mocks.records.mockResolvedValue([
      summary(0, { answered: 5, correct: 4, startedAt: NOW - 1000 }),
      summary(1, { answered: 3, correct: 3, startedAt: NOW - 24 * 3600_000 }),
    ])

    const wrapper = mountStudy('overview')
    await flushPromises()

    expect(wrapper.text()).toContain('学习中心')
    expect(wrapper.find('.dp-card').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('今日计划')
    expect(wrapper.text()).toContain('今日学习')
    expect(wrapper.findAll('[role="tab"]').map((button) => button.text())).toEqual(['概览', '成绩'])
    expect(wrapper.text()).not.toContain('待复习')
    expect(wrapper.get('.ls-stat').text()).toContain('5')
    expect(wrapper.text()).toContain('连续学习')
    expect(wrapper.text()).toContain('2 天')
    expect(wrapper.text()).toContain('上次模考')

    const wrong = wrapper.findAll('button').find((b) => b.attributes('aria-label')?.startsWith('错题'))
    await wrong!.trigger('click')
    expect(wrapper.props('onOpenLibrary')).toHaveBeenCalledWith('wrong')
    wrapper.unmount()
  })

  it('成绩记录支持筛选、分页、导出与删除确认', async () => {
    const records = Array.from({ length: 12 }, (_, i) => summary(i))
    mocks.records.mockResolvedValue(records)
    const onDelete = vi.fn()
    const wrapper = mountStudy('records', { onDeleteRecord: onDelete })
    await flushPromises()

    expect(wrapper.findAll('.ls-record')).toHaveLength(10)
    expect(wrapper.text()).toContain('第 1 / 2 页')

    await wrapper.findAll('button').find((b) => b.text().includes('下一页'))!.trigger('click')
    expect(wrapper.findAll('.ls-record')).toHaveLength(2)

    await wrapper.findAll('button').find((b) => b.text().includes('上一页'))!.trigger('click')
    const first = wrapper.findAll('.ls-record')[0]
    await first.findAll('button').find((b) => b.text() === '导出')!.trigger('click')
    await flushPromises()
    expect(mocks.record).toHaveBeenCalledWith('r0')
    expect(mocks.download).toHaveBeenCalled()

    await first.findAll('button').find((b) => b.text() === '删除')!.trigger('click')
    expect(wrapper.get('[role="alertdialog"]').text()).toContain('删除这条成绩记录')
    await wrapper.findAll('button').find((b) => b.text() === '确认删除')!.trigger('click')
    await flushPromises()
    expect(onDelete).toHaveBeenCalledWith('r0', expect.objectContaining({ confirmUnsynced: false }))
    expect(wrapper.text()).not.toContain('记录 0')
    expect(wrapper.findAll('.ls-record')).toHaveLength(10)
    wrapper.unmount()
  })

  it('复习页读取到期题并可开始复习；待评记录单独列出', async () => {
    vi.spyOn(platform, 'reviewTasksEnabled', 'get').mockReturnValue(true)
    const data = emptyReviewData()
    data.events = [{
      key: 'result:r1:q-wrong:1', eventType: 'result', recordGid: 'r1', questionGid: 'q-wrong',
      answerRev: 1, outcome: 'wrong', sourceType: 'paper', action: 'result',
      occurredAt: NOW - 3 * 24 * 3600_000, accountSeq: 1,
    }]
    data.nextSeq = 2
    saveReviewData(data)
    mocks.records.mockResolvedValue([summary(0, { pendingReview: 1, gradingStatus: 'pending_review' })])
    const question = {
      _uid: 1, serverGid: 'q-wrong', type: 'single', stem: '错题', options: [], answer: 'A',
      analysis: '', knowledge: '', material: '', subject: '', images: '', difficulty: '',
      region: '', source: '', year: '', score: 1, keywords: '', optionLayout: '', note: '',
    } as unknown as Question
    mocks.loadSheets.mockResolvedValue([{ id: 1, name: '卷', questions: [question] } as unknown as Sheet])

    const onStart = vi.fn()
    const wrapper = mountStudy('review', { onStart })
    await flushPromises()
    await flushPromises()

    expect(wrapper.text()).toContain('到期复习')
    expect(wrapper.text()).toContain('待评记录')
    await wrapper.findAll('button').find((b) => b.text().includes('开始到期复习'))!.trigger('click')
    await flushPromises()
    expect(onStart).toHaveBeenCalled()
    expect(onStart.mock.calls[0][2].preset).toBe('review_due')
    await vi.waitFor(() => expect(wrapper.text()).toContain('开始到期复习'))
    wrapper.unmount()
  })
})
