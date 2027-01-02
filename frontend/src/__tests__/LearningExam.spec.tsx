import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import LearningExam from '../components/learning/LearningExam'
import { closeExam, exam, isComplete, responseOf, setAutoNext, autoNext, startExam } from '../features/exam/exam'
import { blankQuestion, state } from '../store'
import { closeModal, ui } from '../features/editor/paper-store'
import { startLearningExam } from '../features/learning/learning-session'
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


  it.each(['judge', 'truefalse'])('renders %s with real check/cross options and grades only the clicked immediate response', async (type) => {
    closeExam(false)
    const q = blankQuestion('truefalse')
    ;(q as unknown as { type: string }).type = type
    q._uid = 901
    q.stem = 'judge synthetic'
    q.options = [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }]
    q.answer = 'A'
    q.score = 2
    startExam([q], 'judge immediate', { preset: 'paper_practice', overrides: { feedback: 'immediate', showAnalysis: 'immediate' } })
    const w = await mountExam()
    expect(w.get('.le-q-type').text()).toBe('判断题')
    expect(w.findAll('.le-option-key').map(o=>o.text())).toEqual(['✓','✗'])
    expect(exam.confirmed[q._uid]).toBeUndefined()
    await w.findAll('.le-option')[0].trigger('click')
    expect(exam.confirmedResults[q._uid]).toMatchObject({ correct: true, earned: 2 })
    expect(exam.questions[0].type).toBe(type)
    expect(exam.confirmedResults[q._uid]?.question.type).toBe(type)
  })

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

  it('学习端开考从当前卷 configJson 读取字数口径与工具开关', () => {
    closeExam(false)
    state.sheet = 0
    state.paper = {
      id: 1,
      name: '数学卷',
      sheets: [{
        id: 2, name: '卷一', profile: 'MATH',
        configJson: '{"charCount":"excluding_punctuation","hardMax":true,"calculator":true,"scratch":true,"materialLayout":"split"}',
        questions: [],
      }],
    }
    try {
      startLearningExam([question(9)], '配置测试', { preset: 'paper_exam' })
      expect(exam.paperTextConfig).toEqual({ charCount: 'excluding_punctuation', hardMax: true, countUnit: 'chars' })
      expect(exam.paperTools).toEqual({ calculator: true, scratch: true, materialLayout: 'split' })
      expect(exam.paperProfile).toBe('MATH')
    } finally {
      state.paper = null
    }
  })

  it('草稿纸与计算器按卷配置门控，开启后可保存草稿并本地演算', async () => {
    closeExam(false)
    const q = blankQuestion('subjective')
    q.stem = '计算并写出步骤'
    q.subject = '数学'
    q.responseSpec = { version: 1, kind: 'longText', taskKind: 'calculation' }
    startExam([q], '数学测试', { preset: 'paper_exam' })
    const w = await mountExam()
    expect(w.find('.le-scratch-toggle').exists()).toBe(false)
    expect(w.find('.le-calc-toggle').exists()).toBe(false)

    exam.paperTools = { calculator: true, scratch: true, materialLayout: 'auto' }
    await nextTick()
    expect(w.find('.le-scratch-toggle').exists()).toBe(true)
    expect(w.find('.le-calc-toggle').exists()).toBe(true)

    await w.get('.le-scratch-toggle').trigger('click')
    const scratch = w.get('.le-scratch-input')
    await scratch.setValue('12+8=20')
    expect(exam.answers[q._uid].scratch).toBe('12+8=20')

    await w.get('.le-calc-toggle').trigger('click')
    const expr = w.get('.le-calc-expr')
    await expr.setValue('(12+8)×3')
    await w.get('.le-calc-key[aria-label="等于"]').trigger('click')
    expect(w.get('.le-calc-result').text()).toBe('60')
    await w.get('.le-calc-close').trigger('click')
    expect(w.find('.le-calc').exists()).toBe(false)
  })

  it('多空填空提供上一空/下一空按钮并切换焦点，边界禁用', async () => {
    closeExam(false)
    const q = blankQuestion('fill')
    q.stem = '补写诗文名句'
    q.answer = '甲||乙||丙'
    q.responseSpec = { version: 1, kind: 'blanks', expectedCount: 3, blankIds: ['b1', 'b2', 'b3'] }
    startExam([q], '多空测试', { preset: 'paper_exam' })
    const w = await mountExam()
    const prev = w.get('.le-blank-prev')
    const next = w.get('.le-blank-next')
    const inputs = w.findAll('.le-blank input')
    expect(inputs).toHaveLength(3)
    expect(prev.attributes('disabled')).toBeDefined()
    await inputs[0].trigger('focus')
    await next.trigger('click')
    expect(document.activeElement).toBe(inputs[1].element)
    expect((prev.element as HTMLButtonElement).disabled).toBe(false)
    await prev.trigger('click')
    expect(document.activeElement).toBe(inputs[0].element)
    await inputs[2].trigger('focus')
    expect(next.attributes('disabled')).toBeDefined()
  })

  it('长文按学科任务显示提示、不含标点口径与硬上限拦截', async () => {
    closeExam(false)
    const q = blankQuestion('subjective')
    q.stem = '概括材料要点'
    q.responseSpec = {
      version: 1, kind: 'longText', taskKind: 'summary',
      charCount: 'excluding_punctuation', maxChars: 4, hardMax: true,
    }
    startExam([q], '写作测试', { preset: 'paper_exam' })
    const w = await mountExam()
    expect(w.get('.le-writing-hint').text()).toContain('归纳概括：要点清楚、条理分明')
    expect(w.get('.le-writing-hint').text()).toContain('不计标点')
    const field = w.get('.le-writing-limits + textarea')
    await field.setValue('走访社区。')
    expect(w.get('.le-count').text()).toBe('4 字')
    expect(w.get('.le-count-basis').text()).toBe('不含标点')
    await field.setValue('走访社区。呀')
    expect((field.element as HTMLTextAreaElement).value).toBe('走访社区。')
    expect(w.get('.le-count').text()).toBe('4 字')
  })

  it('英语多空输入关闭自动纠错，显示判分口径并支持回车下一空', async () => {
    closeExam(false)
    const q = blankQuestion('fill')
    q.subject = '英语'
    q.answer = 'went||has been'
    q.responseSpec = {
      version: 1, kind: 'blanks', expectedCount: 2, caseSensitive: true, ignorePunctuation: false,
    }
    startExam([q], '英语填空', { preset: 'paper_exam' })
    const w = await mountExam()
    const inputs = w.findAll('.le-blank input')
    expect(inputs).toHaveLength(2)
    expect(inputs[0].attributes('lang')).toBe('en')
    expect(inputs[0].attributes('autocapitalize')).toBe('off')
    expect(inputs[0].attributes('autocorrect')).toBe('off')
    expect(inputs[0].attributes('spellcheck')).toBe('false')
    expect(inputs[0].attributes('placeholder')).toBe('输入英文答案')
    expect(w.get('.le-input-hint').text()).toBe('判分：区分大小写 · 标点参与比较')
    await inputs[0].trigger('focus')
    await inputs[0].trigger('keydown', { key: 'Enter' })
    expect(document.activeElement).toBe(inputs[1].element)
  })

  it('英语写作按词计数，显示词数要求与按英文词数口径', async () => {
    closeExam(false)
    const q = blankQuestion('subjective')
    q.subject = '英语'
    q.stem = 'Write a short essay'
    q.responseSpec = {
      version: 1, kind: 'longText', taskKind: 'essay', countUnit: 'words',
      minChars: 80, maxChars: 120, recommendedChars: 100,
    }
    startExam([q], '英语写作', { preset: 'paper_exam' })
    const w = await mountExam()
    expect(w.get('.le-writing-limits').text()).toBe('至少 80 词 · 最多 120 词 · 建议 100 词')
    const field = w.get('.le-writing-limits + textarea')
    expect(field.attributes('lang')).toBe('en')
    expect(field.attributes('autocapitalize')).toBe('off')
    expect(field.attributes('spellcheck')).toBe('false')
    expect(field.attributes('placeholder')).toContain('英文答案')
    await field.setValue('Hello world, this is a test.')
    expect(w.get('.le-count').text()).toBe('6 词')
    expect(w.get('.le-count-basis').text()).toBe('按英文词数')
    expect(w.get('.le-writing-warning').text()).toContain('距最低词数还差 74 词')
  })

  it('作文格纸按每行格数渲染，支持段首缩进与切换普通输入', async () => {
    closeExam(false)
    const q = blankQuestion('subjective')
    q.subject = '语文'
    q.stem = '以“坚持”为题写一篇作文'
    q.responseSpec = {
      version: 1, kind: 'longText', taskKind: 'essay', minChars: 800, maxChars: 1000,
      gridPaper: true, gridCols: 25,
    }
    startExam([q], '作文格纸测试', { preset: 'paper_exam' })
    const w = await mountExam()
    expect(w.get('.grid-paper-title').text()).toContain('每行 25 格')
    const area = w.get('.grid-paper-input')
    expect(area.attributes('style')).toContain('--grid-cols: 25')
    expect(w.get('.grid-paper-meta').text()).toContain('已占 0 行')
    await area.setValue('第一段')
    expect(w.get('.grid-paper-meta').text()).toContain('已占 1 行')
    const el = area.element as HTMLTextAreaElement
    el.setSelectionRange(0, 0)
    await w.get('.grid-paper-indent').trigger('click')
    await nextTick()
    expect(responseOf(q).text).toBe('　　第一段')
    expect(w.get('.le-count').text()).toBe('3 字')
    await w.get('.grid-paper-toggle').trigger('click')
    expect(w.find('.grid-paper-input').exists()).toBe(false)
    expect(w.find('textarea.le-textarea').exists()).toBe(true)
    await w.get('.grid-paper-toggle').trigger('click')
    expect(w.find('.grid-paper-input').exists()).toBe(true)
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

  it('英语阅读弹出原文返回本题位置，换题和作答互不覆盖', async () => {
    closeExam(false)
    const first = question(41, 'A shared English passage.'), second = question(42, first.material)
    first.subject = '英语'; second.subject = 'English'
    startExam([first, second], '阅读恢复', { preset: 'paper_exam' })
    const w = await mountExam()
    responseOf(first).text = 'B'
    const open = async () => {
      await w.get('.le-mobile-material').trigger('click'); await nextTick()
      return document.querySelector<HTMLElement>('.le-material-dialog .le-material-body')!
    }
    const close = async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await nextTick() }
    const body = await open(); expect(body).toBeTruthy(); body.scrollTop = 820; await close()
    expect((await open()).scrollTop).toBe(820); await close()
    await w.get('.le-footer-next').trigger('click'); expect(exam.position).toBe(1)
    const other = await open(); expect(other.scrollTop).toBe(0); other.scrollTop = 160; await close()
    await w.get('.le-footer-prev').trigger('click'); expect(exam.position).toBe(0)
    expect((await open()).scrollTop).toBe(820); await close()
    expect(responseOf(first).text).toBe('B'); expect(responseOf(second).text).toBe('')
    expect(exam.submitted).toBe(false)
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
    expect(w.findAll('.order-answer-row')).toHaveLength(0)
    expect(w.findAll('.order-available-button')).toHaveLength(2)
    expect(responseOf(order).order).toEqual([])
    expect(w.get('.le-dock-open').attributes('aria-label')).toContain('已答 0 题')
    await w.findAll('.order-available-button')[0].trigger('click')
    await w.findAll('.order-available-button')[0].trigger('click')
    expect(responseOf(order).order).toEqual(['a','b'])
    expect(w.get('.le-dock-open').attributes('aria-label')).toContain('已答 1 题')
    await w.get('.order-clear').trigger('click')
    expect(responseOf(order).order).toEqual([])
    await w.findAll('.order-available-button')[0].trigger('click')
    await w.findAll('.order-available-button')[0].trigger('click')
    await w.findAll('.order-answer-actions button')[1].trigger('click')
    expect(responseOf(order).order).toEqual(['b','a'])
    expect(w.get('.le-dock-open').attributes('aria-label')).toContain('已答 1 题')
  })

  it('必填单位时提示填写但不显示标准单位', async () => {
    closeExam(false)
    const fill = blankQuestion('fill')
    fill.answer = '12 cm'
    fill.responseSpec = { kind: 'number', number: { unit: 'cm', unitRequired: true } }
    startExam([fill], '计算', { preset: 'paper_exam' })
    const w = await mountExam()
    const hint = w.get('.le-input').attributes('placeholder')
    expect(w.get('.le-input').attributes('inputmode')).toBe('text')
    expect(hint).toContain('单位必填')
    expect(hint).not.toContain('cm')
  })

  it('即时练习完形仅全部填满算完成，漏空时提醒，交卷前始终可修改', async () => {
    closeExam(false)
    const fill = blankQuestion('fill')
    fill.answer = 'A||B||C'
    fill.responseSpec = { kind: 'blanks', expectedCount: 3, cloze: true }
    startExam([fill], '完形', { preset: 'paper_practice', overrides: { feedback: 'immediate' } })
    const w = await mountExam()
    const inputs = w.findAll('.le-input')
    await inputs[0].setValue('A')
    expect(w.get('.le-dock-open').attributes('aria-label')).toContain('已答 0 题')
    expect(w.text()).toContain('部分完成')
    expect(w.find('.le-confirm').exists()).toBe(false)
    await w.get('.le-submit').trigger('click')
    expect(ui.modal?.title).toContain('完形填空还差 2 空')
    closeModal(false)
    await flushPromises()
    expect(exam.submitted).toBe(false)
    expect(responseOf(fill).blanks[0]).toBe('A')
    await inputs[1].setValue('B')
    await inputs[2].setValue('X')
    expect(w.get('.le-dock-open').attributes('aria-label')).toContain('已答 1 题')
    expect(w.find('.le-result').exists()).toBe(false)
    await inputs[2].setValue('C')
    expect(responseOf(fill).blanks).toEqual(['A', 'B', 'C'])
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

  it('作者显式配置的选择型完形作答仍算完成', () => {
    closeExam(false)
    const q = question(12)
    q.responseSpec = { kind: 'choice', cloze: true }
    startExam([q], '选择型完形', { preset: 'paper_exam' })
    const r = responseOf(q)
    expect(isComplete(q, r)).toBe(false)
    r.text = 'A'
    expect(isComplete(q, r)).toBe(true)
  })

  it('学习端普通配对用公开项目名称显示占用并可改配和解除，不影响其他作答',async()=>{
    closeExam(false);const q=blankQuestion('match');q._uid=632;q.id=632;q.answer='a=right2；b=right1';q.responseJson={kind:'match',lefts:[{id:'a',text:'甲项'},{id:'b',text:'乙项'}],rights:[{id:'right1',text:'释义一'},{id:'right2',text:'释义二'}]}
    const other=question(633);startExam([q,other],'普通配对',{preset:'paper_exam'});const w=await mountExam();responseOf(other).text='B'
    const left=()=>w.findAll('.le-match-col')[0].findAll('button'),right=()=>w.findAll('.le-match-col')[1].findAll('button')
    await left()[0].trigger('click');await right()[0].trigger('click');expect(left()[0].text()).toContain('释义一');expect(left()[0].text()).not.toContain('right1');expect(right()[0].text()).toContain('已用于 甲项');expect(right()[0].attributes('disabled')).toBeUndefined()
    await left()[1].trigger('click');await right()[0].trigger('click');expect(responseOf(q).pairs).toEqual({b:'right1'});expect(right()[0].text()).toContain('已用于 乙项')
    await left()[1].trigger('click');await w.get('.le-unpair').trigger('click');expect(responseOf(q).pairs).toEqual({});expect(responseOf(other).text).toBe('B')
    await left()[0].trigger('click');await right()[1].trigger('click');await w.get('.le-clear-pairs').trigger('click');expect(responseOf(q).pairs).toEqual({});expect(exam.submitted).toBe(false)
  })
})
