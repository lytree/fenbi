import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import LearningExam from '../components/learning/LearningExam'
import { closeExam, exam, responseOf, setAutoNext, autoNext, startExam } from '../features/exam/exam'
import { blankQuestion } from '../store'
import type { Question } from '../types'
import { probeQuestionMotion } from './question-motion-probe'

vi.mock('../features/learning/learning-session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/learning/learning-session')>()
  return { ...actual, restoreLearningDraft: vi.fn(async () => false) }
})
vi.mock('../shared/api/client-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/api/client-api')>()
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

  it('主观题在输入区前显示字数要求，输入后单独更新计数', async () => {
    closeExam(false)
    const q = blankQuestion('subjective')
    q.stem = '请提出建议'
    q.responseSpec = { version: 1, kind: 'text', maxChars: 450 }
    startExam([q], '写作测试', { preset: 'paper_exam' })
    const w = await mountExam()
    expect(w.get('.le-writing-limits').text()).toBe('最多 450 字')
    const field = w.get('.le-writing-limits + textarea')
    expect(field.attributes('aria-label')).toContain('最多 450 字')
    await field.setValue('走访社区')
    expect(w.get('.le-count').text()).toBe('4 字')
  })

  it('显式单题前后切换有方向动效；同题、初次加载和被动选中不触发', async () => {
    const probe = probeQuestionMotion()
    try {
      localStorage.setItem('qbank.learning.exam.reading', 'single')
      const w = await mountExam()
      expect(probe.calls).toHaveLength(0)
      await w.get('.le-footer-next').trigger('click')
      expect(probe.calls).toHaveLength(1)
      expect(probe.calls[0].target).toBe(w.get('.le-question').element)
      expect(probe.calls[0].frames[0]).toEqual({ transform: 'translateX(12px)', opacity: 0.65 })
      expect(probe.calls[0].options).toEqual({ duration: 200, easing: 'ease-out' })
      await w.get('.le-footer-prev').trigger('click')
      expect(probe.calls[0].cancel).toHaveBeenCalledOnce()
      expect(probe.calls[1].frames[0].transform).toBe('translateX(-12px)')
      await w.get('.le-dock-open').trigger('click')
      await w.get('.le-cell[aria-current="step"]').trigger('click')
      await w.get('.le-block').trigger('pointerdown')
      expect(probe.calls).toHaveLength(2)
    } finally { probe.restore() }
  })

  it('共享材料分屏不自动跳题，手动导航只动画新题并保持材料滚动位置', async () => {
    const probe = probeQuestionMotion()
    const prior = autoNext.value
    try {
      closeExam(false)
      startExam([question(1, '共享材料'), question(2, '共享材料'), question(3)], '材料动画', {
        preset: 'paper_practice',
        overrides: { feedback: 'immediate', showAnalysis: 'immediate' },
      })
      setAutoNext(true)
      const w = await mountExam()
      if (!w.find('.le-material-column').exists()) await w.get('.le-block[data-position="0"] .le-material-toggle').trigger('click')
      const material = w.get('.le-material-column .le-material-body').element as HTMLElement
      material.scrollTop = 68
      vi.useFakeTimers()
      await w.findAll('.le-block')[0].findAll('.le-option')[1].trigger('click')
      await vi.advanceTimersByTimeAsync(500)
      expect(exam.position).toBe(0)
      expect(probe.calls).toHaveLength(0)
      await w.get('.le-footer-next').trigger('click')
      expect(exam.position).toBe(1)
      expect(probe.calls).toHaveLength(1)
      expect(probe.calls[0].target).toBe(w.get('.le-block[data-position="1"] .le-question').element)
      expect(w.get('.le-material-column .le-material-body').element).toBe(material)
      expect(material.scrollTop).toBe(68)
      expect(responseOf(exam.questions[0]).text).toBe('B')
    } finally { vi.useRealTimers(); setAutoNext(prior); probe.restore() }
  })

  it('程序滚动到短题组末尾不会回写旧题号，下一次真实滚动仍可更新题号', async () => {
    const w = await mountExam()
    const column = w.get('.le-question-column')
    const first = w.get('.le-block[data-position="0"]').element
    vi.spyOn(first, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, bottom: 120, right: 100, width: 100, height: 120, toJSON: () => ({}),
    })
    let callback: FrameRequestCallback | undefined
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { callback = cb; return 5 })
    await w.get('.le-footer-next').trigger('click')
    expect(exam.position).toBe(1)
    await column.trigger('scroll')
    callback?.(0)
    expect(exam.position).toBe(1)
    await w.get('.le-footer-next').trigger('click')
    expect(exam.position).toBe(2)
    await column.trigger('wheel')
    await column.trigger('scroll')
    callback?.(0)
    expect(exam.position).toBe(0)
  })

  it('非分屏的即时答对自动下一题也带方向动效', async () => {
    const probe = probeQuestionMotion()
    const prior = autoNext.value
    try {
      closeExam(false)
      startExam([question(1), question(2)], '自动翻题动画', {
        preset: 'paper_practice',
        overrides: { feedback: 'immediate', showAnalysis: 'immediate' },
      })
      setAutoNext(true)
      localStorage.setItem('qbank.learning.exam.reading', 'single')
      const w = await mountExam()
      vi.useFakeTimers()
      await w.findAll('.le-option')[1].trigger('click')
      await vi.advanceTimersByTimeAsync(500)
      await nextTick()
      expect(exam.position).toBe(1)
      expect(probe.calls).toHaveLength(1)
      expect(probe.calls[0].frames[0].transform).toBe('translateX(12px)')
    } finally { vi.useRealTimers(); setAutoNext(prior); probe.restore() }
  })
  it('系统减少动态效果开启时仍正常导航且不播放动画', async () => {
    const probe = probeQuestionMotion(true)
    try {
      const w = await mountExam()
      await w.get('.le-footer-next').trigger('click')
      expect(exam.position).toBe(1)
      expect(probe.calls).toHaveLength(0)
    } finally { probe.restore() }
  })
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

  it('粉笔式单题/多题设置不改变当前作答和题号，关闭设置继续答题', async () => {
    const w=await mountExam()
    await w.findAll('.le-block')[1].trigger('pointerdown')
    responseOf(exam.questions[1]).text='A'
    await w.get('[aria-label="显示设置"]').trigger('click')
    await w.findAll('.le-settings button').find(b=>b.text()==='单题')!.trigger('click')
    expect(w.findAll('.le-block')).toHaveLength(1)
    expect(w.get('.le-block').attributes('data-position')).toBe('1')
    expect(responseOf(exam.questions[1]).text).toBe('A')
    await w.findAll('.le-settings button').find(b=>b.text()==='多题')!.trigger('click')
    expect(w.findAll('.le-block')).toHaveLength(3)
    await w.findAll('.le-settings button').find(b=>b.text()==='大')!.trigger('click')
    expect(w.get('.learning-exam').attributes('style')).toContain('19px')
    expect(exam.position).toBe(1)
  })

  it('材料并读仅展示当前连续材料组，试卷跳题仍保留原题号', async () => {
    exam.position=2
    const w=await mountExam()
    await w.get('.le-block[data-position="2"] .le-material-toggle').trigger('click')
    expect(w.findAll('.le-block')).toHaveLength(1)
    expect(w.get('.le-material-column').text()).toContain('共享材料')
    await w.get('.le-footer-prev').trigger('click')
    expect(exam.position).toBe(1)
    expect(w.findAll('.le-block')).toHaveLength(3)
  })


  it('排序初始只展示片段未作答，主动调整/使用才提交，复位恢复未答', async () => {
    closeExam(false)
    const order=blankQuestion('order')
    order._uid=1;order.id=1;order.answer='a,b';order.score=4
    order.responseJson={fragments:[{id:'a',text:'甲'},{id:'b',text:'乙'}]}
    startExam([order],'排序测试',{preset:'paper_exam'})
    const w=await mountExam()
    expect(w.findAll('.le-order-row')).toHaveLength(2)
    expect(responseOf(order).order).toEqual([])
    expect(w.get('.le-dock-open').attributes('aria-label')).toContain('已答 0 题')
    await w.get('.le-use-order').trigger('click')
    expect(responseOf(order).order).toEqual(['a','b'])
    expect(w.get('.le-dock-open').attributes('aria-label')).toContain('已答 1 题')
    await w.get('.le-reset-order').trigger('click')
    expect(responseOf(order).order).toEqual([])
    await w.get('[aria-label="下移第 1 项"]').trigger('click')
    expect(responseOf(order).order).toEqual(['b','a'])
    expect(w.get('.le-dock-open').attributes('aria-label')).toContain('已答 1 题')
  })

  it('多空填空清空所有输入后重新成为未答，保留空格索引', async () => {
    closeExam(false)
    const fill=blankQuestion('fill')
    fill._uid=1;fill.id=1;fill.answer='甲||乙'
    fill.responseJson={expectedCount:2}
    startExam([fill],'填空测试',{preset:'paper_exam'})
    const w=await mountExam()
    expect(w.findAll('.le-input')).toHaveLength(2)
    await w.findAll('.le-input')[1].setValue('乙')
    expect(responseOf(fill).text).toBe('||乙')
    expect(w.get('.le-dock-open').attributes('aria-label')).toContain('已答 1 题')
    await w.findAll('.le-input')[1].setValue('')
    expect(responseOf(fill).blanks).toEqual(['',''])
    expect(responseOf(fill).text).toBe('')
    expect(w.get('.le-dock-open').attributes('aria-label')).toContain('已答 0 题')
  })

})
