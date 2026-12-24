import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ReviewPane from '../components/records/ReviewPane'
import { state } from '../store'
import { closeExam, exam } from '../features/exam/exam'
import {
  clearReviewStorage, loadReviewData, projectReviewStates, queryReview,
  recordExamResults, setFavoriteByGid,
} from '../features/learning/review'

const RECORD = {
  id: 7,
  paperId: 11,
  name: '即时练习',
  paperName: '行测',
  mode: 'practice',
  status: 'done',
  startedAt: Date.now() - 60_000,
  submittedAt: Date.now(),
  durationSec: 60,
  total: 1,
  answered: 1,
  correct: 0,
  partial: 0,
  score: 0,
  fullScore: 1,
  answers: [
    {
      id: 101,
      no: 1,
      type: 'single',
      stem: '第一题题干',
      material: '',
      options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
      answer: 'A',
      analysis: '',
      knowledge: '资料分析',
      note: '',
      userAnswer: 'B',
      correct: false,
      partial: false,
      pending: false,
      earned: 0,
      full: 1,
    },
  ],
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

const tab = (wrapper: ReturnType<typeof mount>, label: string) =>
  wrapper.findAll('.review-tabs .seg-btn').find((b) => b.text().startsWith(label))!

beforeEach(() => {
  vi.unstubAllGlobals()
  Element.prototype.scrollIntoView = () => {}
  clearReviewStorage()
  state.paper = null
  closeExam(false)
  vi.stubGlobal('fetch', vi.fn(async (input: any) => {
    const url = String(input)
    if (url.startsWith('/api/record?')) return json(RECORD)
    if (url.startsWith('/api/records')) return json({ records: [RECORD], total: 1 })
    return json({ error: 'unexpected ' + url })
  }))
})

describe('复习中心（Task 8 / Task 9 Web）', () => {
  it('从记录补建薄弱题：页签计数、题干和开始按钮', async () => {
    state.paper = {
      id: 11,
      name: '行测',
      sheets: [{
        id: 11,
        name: '行测',
        questions: [{
          _uid: 1, id: 101, type: 'single', subject: '', material: '', images: '',
          stem: '第一题题干', options: [], answer: 'A', analysis: '', knowledge: '资料分析',
          difficulty: '', region: '', source: '', year: '', score: '1', keywords: '', optionLayout: '',
        }],
      }],
    }
    const wrapper = mount(ReviewPane)
    await flushPromises()
    await flushPromises()

    expect(tab(wrapper, '薄弱').text()).toBe('薄弱 1')
    expect(tab(wrapper, '到期').text()).toBe('到期 0')

    await tab(wrapper, '薄弱').trigger('click')
    expect(wrapper.find('.review-row .review-stem').text()).toContain('第一题题干')
    expect(wrapper.find('.review-meta').text()).toContain('行测')
    expect(wrapper.find('.review-start').text()).toContain('开始薄弱（1 题）')

    await wrapper.find('.review-start').trigger('click')
    expect(exam.open).toBe(true)
    expect(exam.wrongOnly).toBe(true)
    wrapper.unmount()
  })

  it('暂停后从薄弱移到不再复习，恢复后回到薄弱', async () => {
    const wrapper = mount(ReviewPane)
    await flushPromises()
    await flushPromises()

    await tab(wrapper, '薄弱').trigger('click')
    await wrapper.findAll('.review-act').find((b) => b.text() === '不再复习')!.trigger('click')
    await flushPromises()

    expect(tab(wrapper, '薄弱').text()).toBe('薄弱 0')
    expect(tab(wrapper, '不再复习').text()).toBe('不再复习 1')
    expect(wrapper.find('.pv-empty').text()).toContain('没有需要重练的错题')

    await tab(wrapper, '不再复习').trigger('click')
    await wrapper.findAll('.review-act').find((b) => b.text() === '恢复复习')!.trigger('click')
    await flushPromises()
    expect(tab(wrapper, '薄弱').text()).toBe('薄弱 1')
    wrapper.unmount()
  })

  it('已掌握题可重新加入复习，并回到明天到期队列', async () => {
    recordExamResults('r-master', 'review_due', [{
      questionGid: 'mastered-q', answered: true, correct: true, partial: false,
      pending: false, pendingReview: false, stem: '已经掌握的题', type: 'single',
    }], Date.now())
    // box 5 的下一次复习答对才掌握；直接构造足够多的晋级事件。
    for (let box = 1; box < 6; box += 1) {
      recordExamResults('r-master', 'review_due', [{
        questionGid: 'mastered-q', answered: true, correct: true, partial: false,
        pending: false, pendingReview: false,
      }], Date.now() + box * 1000, box + 1)
    }
    expect(queryReview(loadReviewData(), 'mastered')).toHaveLength(1)

    const wrapper = mount(ReviewPane)
    await flushPromises()
    await flushPromises()
    await tab(wrapper, '已掌握').trigger('click')
    const restart = wrapper.findAll('.review-act').find((b) => b.text() === '重新加入复习')
    expect(restart).toBeDefined()
    await restart!.trigger('click')
    await flushPromises()

    expect(tab(wrapper, '已掌握').text()).toBe('已掌握 0')
    const stateAfter = projectReviewStates(loadReviewData()).get('mastered-q')!
    expect(stateAfter.status).toBe('active')
    expect(stateAfter.box).toBe(0)
    expect(stateAfter.dueAt).toBeGreaterThan(Date.now())
    expect(queryReview(loadReviewData(), 'mastered')).toHaveLength(0)
    wrapper.unmount()
  })

  it('收藏题独立展示，可取消收藏', async () => {
    setFavoriteByGid('local:101', true, {
      stem: '收藏的题干', type: 'single', knowledge: '资料分析', paperName: '行测',
    })
    const wrapper = mount(ReviewPane)
    await flushPromises()
    await flushPromises()

    expect(tab(wrapper, '收藏').text()).toBe('收藏 1')
    await tab(wrapper, '收藏').trigger('click')
    expect(wrapper.find('.review-stem').text()).toContain('收藏的题干')

    await wrapper.findAll('.review-act').find((b) => b.text() === '取消收藏')!.trigger('click')
    await flushPromises()
    expect(tab(wrapper, '收藏').text()).toBe('收藏 0')
    expect(wrapper.find('.pv-empty').text()).toContain('还没有收藏题目')
    wrapper.unmount()
  })

  it('复习设置可搜索收藏、取消收藏并切换部分正确偏好', async () => {
    setFavoriteByGid('local:101', true, {
      stem: '第一道收藏题', type: 'single', knowledge: '资料分析', paperName: '行测',
    })
    setFavoriteByGid('local:102', true, {
      stem: '第二道收藏题', type: 'single', knowledge: '判断推理', paperName: '行测',
    })
    const wrapper = mount(ReviewPane)
    await flushPromises()
    await flushPromises()

    await wrapper.find('.review-gear').trigger('click')
    expect(wrapper.find('.review-settings').exists()).toBe(true)
    expect(wrapper.find('.rs-count').text()).toContain('2')

    await wrapper.find('.rs-search').setValue('第二')
    expect(wrapper.findAll('.rs-fav').length).toBe(1)

    await wrapper.find('.rs-fav-act').trigger('click')
    await flushPromises()
    expect(wrapper.find('.rs-count').text()).toContain('1')

    const pref = () => wrapper.find('.rs-row')
    expect(pref().classes()).toContain('on')
    await pref().trigger('click')
    expect(pref().classes()).not.toContain('on')
    wrapper.unmount()
  })
})
