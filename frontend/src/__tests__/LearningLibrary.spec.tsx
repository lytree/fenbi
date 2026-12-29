import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const mocks = vi.hoisted(() => ({
  records: vi.fn(),
  record: vi.fn(),
  syncReviewFromServer: vi.fn(),
  serverMode: vi.fn(() => true),
}))

vi.mock('../features/learning/learning-api', () => ({
  learningApi: { records: mocks.records, record: mocks.record },
}))
vi.mock('../shared/api/api', () => ({ serverMode: mocks.serverMode }))
vi.mock('../features/editor/paper-store', () => ({
  state: { sets: [], paper: { name: '测试卷', sheets: [] } },
  currentQuestions: () => [],
  loadQuestionSheetsForGids: vi.fn(),
  toast: vi.fn(),
}))
vi.mock('../features/learning/review', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/learning/review')>()
  return { ...actual, syncReviewFromServer: mocks.syncReviewFromServer }
})

import LearningLibrary from '../components/learning/LearningLibrary'
import { loadReviewData, saveReviewData } from '../features/learning/review'

const summary = {
  gid: 'rec-1', name: '模考', paperName: '测试卷', status: 'done', gradingStatus: 'pending_review',
  startedAt: 1, submittedAt: 2, durationSec: 60, total: 2, answered: 2, correct: 1, partial: 0,
  pendingReview: 1, pendingAnswer: 0, score: 5, fullScore: 15, correctRate: 50, rev: 1, updatedAt: 2,
}

const detail = {
  gid: 'rec-1', name: '模考', paperName: '测试卷', submittedAt: 2, updatedAt: 2,
  answers: [
    { gid: 'q-objective', no: 1, position: 0, type: 'single', pendingReview: false, pending: false, stem: '单选题' },
    { gid: 'q-subjective', no: 2, position: 1, type: 'subjective', pendingReview: true, pending: false, stem: '请说明批改流程', gradedAt: 0 },
  ],
}

describe('LearningLibrary 服务端复习与待评定位', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
    mocks.records.mockResolvedValue([summary])
    mocks.record.mockResolvedValue(detail)
    mocks.syncReviewFromServer.mockResolvedValue({ pulled: 1, pushed: 0, failed: 0, usedServer: true })
  })

  it('收藏按六题分页并保留跨页选择', async () => {
    const data=loadReviewData()
    data.favorites=Array.from({length:7},(_,i)=>'fav-'+i)
    saveReviewData(data)
    const wrapper=mount(LearningLibrary,{props:{initialTab:'favorites',onStart:vi.fn(),onOpenRecord:vi.fn()}})
    await flushPromises()
    expect(wrapper.findAll('.ll-review-card')).toHaveLength(6)
    await wrapper.get('[aria-label="选择第 1 题重练"]').setValue(true)
    await wrapper.findAll('button').find(b=>b.text()==='下一页')!.trigger('click')
    await wrapper.get('[aria-label="选择第 7 题重练"]').setValue(true)
    expect(wrapper.text()).toContain('重做所选（2）')
    await wrapper.findAll('button').find(b=>b.text()==='取消选择')!.trigger('click')
    expect(wrapper.text()).toContain('全部重做（7）')
    wrapper.unmount()
  })

  it('进入错题本时拉取服务端复习事件，待评筛选显示题目并跳到报告对应位置', async () => {
    const onOpenRecord = vi.fn()
    const wrapper = mount(LearningLibrary, {
      props: { initialTab: 'wrong', onOpenRecord, onStart: vi.fn() },
    })
    await flushPromises()

    expect(mocks.syncReviewFromServer).toHaveBeenCalledTimes(1)
    const pending = wrapper.get('input[type="checkbox"]')
    await pending.setValue(true)
    await flushPromises()

    expect(mocks.records).toHaveBeenCalled()
    expect(mocks.record).toHaveBeenCalledWith('rec-1')
    expect(wrapper.text()).toContain('待人工评分')
    expect(wrapper.text()).toContain('请说明批改流程')
    expect(wrapper.text()).toContain('第 2 题')
    expect(wrapper.text()).not.toContain('全部重做')

    await wrapper.findAll('button').find((b) => b.text() === '查看报告')!.trigger('click')
    expect(onOpenRecord).toHaveBeenCalledWith('rec-1', 1)
    wrapper.unmount()
  })

  it('服务端事件缺少题干元数据时从记录补全，但不新增成绩事件', async () => {
    const data = loadReviewData()
    data.events = [{
      key: 'result:rec-1:q-subjective:2', eventType: 'result', recordGid: 'rec-1',
      questionGid: 'q-subjective', answerRev: 2, outcome: 'partial', sourceType: 'exam',
      action: 'result', occurredAt: 2, accountSeq: 1,
    }]
    data.nextSeq = 2
    saveReviewData(data)
    const gradedDetail = {
      ...detail,
      answers: [
        detail.answers[0],
        { ...detail.answers[1], pendingReview: false, pending: false, correct: false, partial: true },
      ],
    }
    mocks.records.mockResolvedValue([{ ...summary, gradingStatus: 'complete', pendingReview: 0 }])
    mocks.record.mockResolvedValue(gradedDetail)

    const wrapper = mount(LearningLibrary, {
      props: { initialTab: 'wrong', onOpenRecord: vi.fn(), onStart: vi.fn() },
    })
    await flushPromises()
    await flushPromises()

    expect(wrapper.text()).toContain('请说明批改流程')
    expect(wrapper.text()).not.toContain('题干摘要暂未同步')
    const stored = loadReviewData()
    expect(stored.events).toHaveLength(1)
    expect(stored.metas['q-subjective']?.stem).toBe('请说明批改流程')
    wrapper.unmount()
  })

  it('成绩页只拉记录，不把管理端或本地复习同步混入请求', async () => {
    const wrapper = mount(LearningLibrary, {
      props: { initialTab: 'records', onOpenRecord: vi.fn(), onStart: vi.fn() },
    })
    await flushPromises()
    expect(mocks.records).toHaveBeenCalledTimes(1)
    expect(mocks.syncReviewFromServer).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('模考')
    wrapper.unmount()
  })
})
