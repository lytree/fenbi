import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ExamSetupDialog from '../components/exam/ExamSetupDialog'
import ExamOverlay from '../components/exam/ExamOverlay'
import {
  autoNext, closeExam, closeExamSetup, exam, examSetup, openExamSetup, setAutoNext, startExam,
} from '../features/exam/exam'
import { blankQuestion, state } from '../store'
import type { Question } from '../types'

function question(id: number, answer = 'B'): Question {
  const q = blankQuestion('single')
  q._uid = id
  q.id = id
  q.answer = answer
  q.analysis = `解析 ${id}`
  q.options = ['A', 'B', 'C', 'D'].map((key) => ({ key, text: `选项 ${key}` }))
  q.serverGid = `q-${id}`
  return q
}

const questions = [question(1), question(2), question(3)]

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  localStorage.clear()
  closeExam(false)
  closeExamSetup()
  setAutoNext(true)
  state.paper = {
    id: 1,
    name: '测试组',
    sheets: [{ id: 11, name: '行测', questions }],
  } as unknown as typeof state.paper
  state.sheet = 0
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('开考配置弹层', () => {
  it('顶栏式入口打开后默认即时练习 / 原顺序 / 全部，Esc 可取消', async () => {
    const wrapper = mount(ExamSetupDialog, { attachTo: document.body })
    openExamSetup()
    await flushPromises()

    expect(wrapper.find('[data-exam-setup-preset]').text()).toContain('练习')
    expect((wrapper.find('[data-exam-setup-order]').element as HTMLSelectElement).value).toBe('paper')
    expect((wrapper.find('[data-exam-setup-count-mode]').element as HTMLSelectElement).value).toBe('all')
    expect((wrapper.find('[data-exam-setup-feedback]').element as HTMLSelectElement).value).toBe('immediate')
    expect((wrapper.find('[data-exam-setup-auto-next]').element as HTMLInputElement).checked).toBe(true)

    await wrapper.find('.exam-setup-dialog').trigger('keydown', { key: 'Escape' })
    expect(examSetup.open).toBe(false)
    expect(exam.open).toBe(false)
    wrapper.unmount()
  })

  it('指定 2 题并关闭自动下一题后开始，题集与偏好都生效', async () => {
    const wrapper = mount(ExamSetupDialog, { attachTo: document.body })
    openExamSetup()
    await flushPromises()

    await wrapper.find('[data-exam-setup-count-mode]').setValue('custom')
    await wrapper.find('[data-exam-setup-count]').setValue('2')
    await wrapper.find('[data-exam-setup-auto-next]').setValue(false)
    await wrapper.find('[data-exam-setup-start]').trigger('click')
    await flushPromises()

    expect(examSetup.open).toBe(false)
    expect(exam.open).toBe(true)
    expect(exam.questions).toHaveLength(2)
    expect(exam.settings.feedback).toBe('immediate')
    expect(autoNext.value).toBe(false)
    expect(localStorage.getItem('qbank.exam.auto-next')).toBe('0')
    wrapper.unmount()
  })

  it('题量超出当前可用题数时不关闭弹层、不开考', async () => {
    const wrapper = mount(ExamSetupDialog, { attachTo: document.body })
    openExamSetup()
    await flushPromises()
    await wrapper.find('[data-exam-setup-count-mode]').setValue('custom')
    await wrapper.find('[data-exam-setup-count]').setValue('9')
    await wrapper.find('[data-exam-setup-start]').trigger('click')

    expect(examSetup.open).toBe(true)
    expect(exam.open).toBe(false)
    expect(wrapper.find('.exam-setup-error').text()).toContain('1–3')
    wrapper.unmount()
  })
})

describe('ExamOverlay 即时作答', () => {
  it('整卷和答题卡按同一科目分章，选项更新进度，跳题后收起', async () => {
    const items = questions.map((q, i) => ({ ...q, subject: i < 2 ? '判断推理' : '资料分析' }))
    startExam(items, '分章练习', { preset: 'paper_practice' })
    const w = mount(ExamOverlay, { attachTo: document.body })
    await flushPromises()
    expect(w.findAll('.ch-name').map(el => el.text())).toEqual(['判断推理（2题）', '资料分析（1题）'])
    await w.get('.exam-opt').trigger('click')
    expect(w.get('.dt-sub').text()).toBe('1/3')
    await w.get('.dock-tag').trigger('click')
    expect(w.findAll('.dock-ch')).toHaveLength(2)
    expect(w.get('.dock-cell.done').text()).toBe('1')
    await w.get('.dock-tag').trigger('keydown', { key: 'Escape' })
    expect(w.get('.dock-tag').attributes('aria-expanded')).toBe('false')
    await w.get('.dock-tag').trigger('click')
    await w.findAll('.dock-cell')[2].trigger('click')
    expect(w.find('.dock-body').exists()).toBe(false)
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts.at(-1)).toBe(w.findAll('.exam-block')[2].element)
    w.unmount()
  })

  it('单选选择后立即显示解析；答对且自动下一题开启时只调度一次平滑滚动', async () => {
    const setup = mount(ExamSetupDialog)
    openExamSetup()
    await flushPromises()
    await setup.find('[data-exam-setup-start]').trigger('click')
    setup.unmount()

    const wrapper = mount(ExamOverlay, { attachTo: document.body })
    await flushPromises()
    const firstBlock = wrapper.findAll('.exam-block')[0]
    const options = firstBlock.findAll('.exam-opt')
    await options[1].trigger('click')

    expect(exam.confirmedResults[questions[0]._uid]?.correct).toBe(true)
    expect(firstBlock.find('.exam-reveal').text()).toContain('解析 1')
    expect(firstBlock.find('.exam-confirm-row').exists()).toBe(false)

    await vi.advanceTimersByTimeAsync(700)
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1)
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.calls[0][0]).toMatchObject({
      behavior: 'smooth', block: 'start',
    })
    wrapper.unmount()
  })

  it('答错不滚动；关闭自动下一题后不设定时器，checkbox 可持久化', async () => {
    setAutoNext(false)
    const setup = mount(ExamSetupDialog)
    openExamSetup()
    await flushPromises()
    await setup.find('[data-exam-setup-start]').trigger('click')
    setup.unmount()

    const wrapper = mount(ExamOverlay, { attachTo: document.body })
    await flushPromises()
    const firstBlock = wrapper.findAll('.exam-block')[0]
    await firstBlock.findAll('.exam-opt')[0].trigger('click')
    expect(firstBlock.find('.exam-reveal').text()).toContain('本题答错')
    await vi.advanceTimersByTimeAsync(1000)
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()

    const toggle = wrapper.find('.exam-auto-next input')
    await toggle.setValue(true)
    expect(autoNext.value).toBe(true)
    expect(localStorage.getItem('qbank.exam.auto-next')).toBe('1')
    wrapper.unmount()
  })

  it('手动确认后答对也会滚动；最后一题即使答对也不调度滚动', async () => {
    startExam(questions.slice(0, 2), '确认练习', { preset: 'paper_practice' })
    const wrapper = mount(ExamOverlay, { attachTo: document.body })
    await flushPromises()
    const blocks = wrapper.findAll('.exam-block')

    await blocks[0].findAll('.exam-opt')[1].trigger('click')
    await blocks[0].find('.exam-confirm-row .primary').trigger('click')
    await vi.advanceTimersByTimeAsync(700)
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1)

    vi.mocked(Element.prototype.scrollIntoView).mockClear()
    await blocks[1].findAll('.exam-opt')[1].trigger('click')
    await blocks[1].find('.exam-confirm-row .primary').trigger('click')
    await vi.advanceTimersByTimeAsync(1000)
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
