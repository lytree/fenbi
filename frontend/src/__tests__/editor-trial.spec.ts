import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import TrialPane from '../components/exam/TrialPane'
import PreviewPane from '../components/editor/PreviewPane'
import AnswerPane from '../components/editor/AnswerPane'
import IssuePane from '../components/editor/IssuePane'
import QuestionList from '../components/editor/QuestionList'
import { exam } from '../features/exam/exam'
import * as markdown from '../shared/render/markdown'
import { blankQuestion, currentQuestions, refreshGroups, resetFilters, state } from '../store'
import type { QuestionType } from '../types'

function make(type: QuestionType, answer: string, stem = '题干') {
  const q = blankQuestion(type)
  q.stem = stem
  q.answer = answer
  q.score = 4
  q.analysis = '秘密解析'
  if (['single', 'multi', 'uncertain'].includes(type)) q.options.forEach(o => { o.text = o.key })
  return q
}

beforeEach(() => {
  state.paper = { id: 1, name: '试卷', sheets: [{ name: '第一卷', questions: [] }] }
  state.sheet = 0
  state.query = ''
  state.view = 'list'
  state.focused = null
  state.expanded = []
  state.dirty = false
  resetFilters()
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => { vi.restoreAllMocks() })

it.each([
  ['single', 'A', '回答正确'], ['truefalse', '错误', '回答错误'],
  ['multi', 'A,C', '回答错误'], ['uncertain', 'A,B', '部分正确'], ['single', '', '待补答案'],
] as const)('%s 试答按正式规则反馈 %s，且不改题目或考试状态', async (type, answer, verdict) => {
  currentQuestions().push(make(type, answer))
  const paper = JSON.stringify(state.paper)
  const session = JSON.stringify(exam)
  const write = vi.spyOn(Storage.prototype, 'setItem')
  const wrapper = mount(TrialPane)
  expect(wrapper.text()).not.toContain('秘密解析')
  await wrapper.get('.exam-opt').trigger('click')
  await wrapper.get('.trial-actions button').trigger('click')
  expect(wrapper.get('[role=status]').text()).toContain(verdict)
  expect(wrapper.text()).toContain('秘密解析')
  expect(JSON.stringify(state.paper)).toBe(paper)
  expect(JSON.stringify(exam)).toBe(session)
  expect(state.dirty).toBe(false)
  expect(write).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('多空、主观、配对、排序均能试答，切题跳过禁用题，重做清空结果', async () => {
  currentQuestions().push(make('fill', '甲||乙'), { ...make('single', 'A'), disabled: true },
    make('subjective', '参考'), make('match', 'a=b'), make('order', '["a","b"]'))
  const wrapper = mount(TrialPane)
  const check = async (verdict: string) => {
    await wrapper.get('.trial-actions button').trigger('click')
    expect(wrapper.get('[role=status]').text()).toContain(verdict)
  }
  const next = async () => {
    await wrapper.findAll('.trial-tools button')[1].trigger('click')
    expect(wrapper.find('[role=status]').exists()).toBe(false)
  }
  await wrapper.findAll('.exam-input')[0].setValue('甲')
  await wrapper.findAll('.exam-input')[1].setValue('乙')
  await check('4 / 4 分')
  await wrapper.get('.pv-tagrow button').trigger('click')
  expect((wrapper.get('.exam-input').element as HTMLInputElement).value).toBe('')
  await next()
  await wrapper.get('.exam-textarea').setValue('我的答案')
  await check('待人工评分')
  await next()
  await wrapper.get('.exam-match-left').trigger('click')
  await wrapper.get('.exam-match-right').trigger('click')
  await check('回答正确')
  await next()
  await wrapper.findAll('.exam-order-row button')[1].trigger('click')
  await check('回答错误')
  wrapper.unmount()
})

it('试答大空数按需展开，保留已输入的答案', async () => {
  currentQuestions().push({ ...make('fill', '甲'), responseSpec: { kind: 'blanks', expectedCount: 101 } })
  const wrapper = mount(TrialPane)
  expect(wrapper.findAll('.exam-input')).toHaveLength(100)
  await wrapper.get('.exam-input').setValue('甲')
  await wrapper.get('.exam-blanks button').trigger('click')
  expect(wrapper.findAll('.exam-input')).toHaveLength(101)
  expect((wrapper.get('.exam-input').element as HTMLInputElement).value).toBe('甲')
  wrapper.unmount()
})

it('宽度切换保留选择，修改题目后清空试答', async () => {
  currentQuestions().push(make('single', 'A'))
  const wrapper = mount(TrialPane)
  await wrapper.get('.exam-opt').trigger('click')
  await wrapper.findAll('.trial-tools button')[3].trigger('click')
  expect(wrapper.emitted('width')).toEqual([[true]])
  await wrapper.setProps({ wide: true })
  expect(wrapper.get('.trial-pane').classes()).toContain('wide')
  expect(wrapper.get('.exam-opt').attributes('aria-pressed')).toBe('true')
  currentQuestions()[0].answer = 'B'
  await nextTick()
  expect(wrapper.get('.exam-opt').attributes('aria-pressed')).toBe('false')
  wrapper.unmount()
})

it('从校验列表定位预览模式的选项、材料和原始评分规格', async () => {
  const q = make('single', 'A')
  q.material = '![图](https://example.test/m.png)'
  q.options[1].text = '![图](https://example.test/b.png)'
  q.gradingSpec = '{'
  currentQuestions().push(q)
  refreshGroups()
  state.expanded = [q._uid]
  const list = mount(QuestionList, { attachTo: document.body })
  const pane = mount(IssuePane)
  const jump = async (name: string) => {
    await pane.findAll('[role=button]').find(b => b.text().includes(name))!.trigger('click')
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    await nextTick()
    return document.activeElement?.getAttribute('data-field')
  }
  await list.get('[data-qfield="option-1"]').findAll('.qtext-mode')[2].trigger('click')
  expect(await jump('选项 B')).toBe('option-1')
  expect(await jump('材料')).toBe('material-0')
  expect(await jump('评分规格')).toBe('grading')
  expect(list.get('[data-field=grading]').element.closest('details')?.open).toBe(true)
  list.unmount()
  pane.unmount()
})

it('答案解析更新一题时保留同组其他题的解析折叠状态', async () => {
  const qs = currentQuestions()
  qs.push(make('single', 'A'), make('single', 'B'))
  qs[0].material = qs[1].material = '同组'
  const wrapper = mount(AnswerPane)
  await wrapper.findAll('.sol-h')[1].trigger('click')
  const other = wrapper.findAll('.sol-box')[1].element
  qs[0].analysis = '修改了解析'
  await nextTick()
  expect(wrapper.get('.sol-body').text()).toBe('修改了解析')
  expect(wrapper.findAll('.sol-box')[1].element).toBe(other)
  expect(other.classList.contains('collapsed')).toBe(true)
  wrapper.unmount()
})

it.each([50, 200, 1000])('%i 题校样仅更新目标题，保留相邻卡片和材料滚动', async count => {
  const qs = currentQuestions()
  for (let i = 0; i < count; i++) qs.push(make('truefalse', '正确', '题目' + i))
  qs[0].material = qs[1].material = '共用材料'
  const start = performance.now()
  const wrapper = mount(PreviewPane)
  await nextTick()
  const mountMs = performance.now() - start
  const renders = vi.spyOn(markdown, 'renderStem')
  const other = wrapper.get('#q-2 .pv-stem').element
  const last = wrapper.get('#q-' + count).element
  const mat = wrapper.get('.pp-mat-body').element
  mat.scrollTop = 72
  const samples = []
  for (let i = 0; i < 30; i++) {
    const before = performance.now()
    qs[0].stem = '改动' + i
    await nextTick()
    samples.push(performance.now() - before)
  }
  if (process.env.QBANK_PREVIEW_BENCH) {
    const p95 = samples.sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]
    console.info(`${count} questions, mount ${mountMs.toFixed(1)} ms, update P95 ${p95.toFixed(2)} ms`)
  }
  expect(renders).toHaveBeenCalledTimes(samples.length)
  expect(wrapper.get('#q-1 .pv-stem').text()).toBe('改动29')
  expect(wrapper.get('#q-2 .pv-stem').element).toBe(other)
  expect(wrapper.get('#q-' + count).element).toBe(last)
  expect(wrapper.get('.pp-mat-body').element.scrollTop).toBe(72)
  wrapper.unmount()
})
