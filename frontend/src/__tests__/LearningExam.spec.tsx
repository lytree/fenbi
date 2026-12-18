import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import LearningExam from '../components/LearningExam'
import { closeExam, exam, responseOf, startExam } from '../exam'
import { blankQuestion } from '../store'
import type { Question } from '../types'

vi.mock('../learning-session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../learning-session')>()
  return { ...actual, restoreLearningDraft: vi.fn(async () => false) }
})
vi.mock('../client-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../client-api')>()
  return { ...actual, clientApi: { ...actual.clientApi, getQuestionNote: vi.fn(async () => ({ note: '' })) } }
})

function question(uid: number, material = ''): Question {
  const q = blankQuestion('single')
  q._uid = uid
  q.id = uid
  q.stem = `第 ${uid} 题题干`
  q.material = material
  q.answer = 'B'
  q.options = [
    { key: 'A', text: '选项 A' },
    { key: 'B', text: '选项 B' },
  ]
  q.serverGid = `q-${uid}`
  return q
}

describe('LearningExam 常驻导航与答题卡', () => {
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    localStorage.clear()
    closeExam(false)
    startExam([question(1), question(2), question(3, '共享材料')], '导航测试', {
      preset: 'paper_exam',
    })
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    vi.restoreAllMocks()
    closeExam(false)
    document.body.innerHTML = ''
  })

  async function mountExam() {
    wrapper = mount(LearningExam, {
      attachTo: document.body,
      props: { onExit: vi.fn(), onSubmitted: vi.fn() },
    })
    await flushPromises()
    await nextTick()
    return wrapper
  }

  it('固定底栏可连续翻题，首尾禁用且末题显示交卷', async () => {
    const w = await mountExam()
    const prev = w.get('.le-footer-prev')
    expect(w.findAll('.le-block .le-question')).toHaveLength(3)
    await w.findAll('.le-block')[1].trigger('pointerdown')
    expect(exam.position).toBe(1)
    await prev.trigger('click')
    expect((prev.element as HTMLButtonElement).disabled).toBe(true)
    expect(w.get('.le-sheet-button').text()).toContain('1/3')

    await w.get('.le-footer-next').trigger('click')
    expect(exam.position).toBe(1)
    expect(w.get('.le-sheet-button').text()).toContain('2/3')

    await w.get('.le-footer-next').trigger('click')
    expect(exam.position).toBe(2)
    expect(w.get('.le-footer-next').text()).toContain('交卷')
    expect(w.findAll('.le-footer-next')).toHaveLength(1)
  })

  it('已答卡保留原题号，下一未答从末题回绕', async () => {
    responseOf(exam.questions[1]).text = 'A'
    exam.position = 2
    const w = await mountExam()
    await w.get('.le-dock-open').trigger('click')
    await w.get('[aria-label="已答 1 题"]').trigger('click')
    expect(w.findAll('.le-sheet-grid .le-cell').map(b => b.text())).toEqual(['2'])
    await w.get('.le-next-blank').trigger('click')
    expect(exam.position).toBe(0)
  })

  it('答题卡定位当前题，按未答筛选、跳题并支持空态清除', async () => {
    responseOf(exam.questions[0]).text = 'A'
    exam.position = 1
    const w = await mountExam()
    await w.get('.le-dock-open').trigger('click')
    await nextTick()

    const current = document.querySelector('.le-sheet-grid [aria-current="step"]') as HTMLElement
    expect(current?.textContent).toContain('2')
    expect(document.activeElement).toBe(current)

    const filters = w.findAll('.le-quick-filters button')
    await filters.find((b) => b.text() === '未答')!.trigger('click')
    expect(w.findAll('.le-sheet-grid .le-cell')).toHaveLength(2)

    await w.findAll('.le-sheet-grid .le-cell')[1].trigger('click')
    expect(exam.position).toBe(2)
    expect(document.querySelector('.le-sheet-panel')).toBeNull()

    await w.get('.le-dock-open').trigger('click')
    await flushPromises()
    await nextTick()
    const markFilter = w.findAll('.le-quick-filters button').find((b) => b.text() === '标记')
    expect(markFilter, document.body.innerHTML.includes('le-sheet-panel') ? '答题卡已渲染' : '答题卡未渲染').toBeTruthy()
    await markFilter!.trigger('click')
    expect(w.get('.le-dock-empty').text()).toContain('没有题目')
    await w.get('.le-dock-empty button').trigger('click')
    expect(w.findAll('.le-sheet-grid .le-cell')).toHaveLength(3)
  })

  it('窄屏材料入口打开对话框，Escape 关闭后焦点返回', async () => {
    exam.position = 2
    const w = await mountExam()
    const materialButton = w.get('.le-mobile-material')
    ;(materialButton.element as HTMLElement).focus()
    await materialButton.trigger('click')
    await nextTick()
    expect(document.querySelector('.le-material-dialog')).not.toBeNull()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(document.querySelector('.le-material-dialog')).toBeNull()
    expect(document.activeElement).toBe(materialButton.element)
  })

  it('Alt+方向键翻题且不会在答题卡弹层后误翻', async () => {
    const w = await mountExam()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }))
    await nextTick()
    expect(exam.position).toBe(1)

    await w.get('.le-dock-open').trigger('click')
    await nextTick()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }))
    await nextTick()
    expect(exam.position).toBe(1)
  })
})
