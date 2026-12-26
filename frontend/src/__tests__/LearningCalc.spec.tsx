import 'fake-indexeddb/auto'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { closeOfflineDatabase, deleteOfflineDatabase } from '../features/learning/offline-db'
import { listStudySessions } from '../features/learning/study-db'
import { studyOwner } from '../features/learning/study-space'
import type { VueWrapper } from '@vue/test-utils'
import LearningCalc from '../components/learning/LearningCalc'
import { CALCULATION_KINDS } from '../features/exam/calc'

function buttonWithText(wrapper: VueWrapper, text: string) {
  const target = wrapper.findAll('button').find((item) => item.text().trim() === text)
  if (!target) throw new Error(`找不到按钮：${text}`)
  return target
}

async function click(wrapper: VueWrapper, text: string) {
  await buttonWithText(wrapper, text).trigger('click')
}

/** 把题面 `a + b =` 算成答案字符串，用于按键输入 */
function answerOf(prompt: string): string {
  const matched = /^(-?\d+) ([+\-×÷]) (-?\d+) =$/.exec(prompt.trim())
  if (!matched) throw new Error(`无法解析题面：${prompt}`)
  const a = Number(matched[1])
  const b = Number(matched[3])
  const value = matched[2] === '+' ? a + b : matched[2] === '-' ? a - b : matched[2] === '×' ? a * b : a / b
  return String(value)
}

async function typeDigits(wrapper: VueWrapper, text: string) {
  for (const char of text) await click(wrapper, char)
}

const wait = (ms: number) => new Promise((resolve) => { window.setTimeout(resolve, ms) })

describe('学习端基础计算', () => {
  beforeAll(() => {
    // jsdom 没有画布实现，标注层只需要挂载，不需要真的出笔迹
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: () => null,
    })
  })

  beforeEach(async () => {
    await deleteOfflineDatabase()
    localStorage.clear()
  })
  afterEach(async()=>{await closeOfflineDatabase()})

  it('列出全部预设题型与两个自定义入口', () => {
    const wrapper = mount(LearningCalc)
    expect(wrapper.findAll('.lc-kind').length).toBe(CALCULATION_KINDS.length)
    expect(wrapper.findAll('.lc-kind').map((item) => item.text())).toContain('两位数加减')
    expect(wrapper.findAll('.lc-kind').map((item) => item.text())).toContain('自定义幂运算')
    wrapper.unmount()
  })

  it('未选题型就开始 / 导出会提示', async () => {
    const wrapper = mount(LearningCalc)
    await click(wrapper, '开始练习')
    expect(wrapper.find('.lc-note').text()).toContain('请先选择题型')

    await click(wrapper, '导出题目')
    expect(wrapper.find('.lc-prewrap').text()).toContain('请先选择题型')
    wrapper.unmount()
  })

  it('整组答完才统一出结果，中途不揭示对错', async () => {
    const wrapper = mount(LearningCalc)
    await click(wrapper, '两位数加减')
    await click(wrapper, '开始练习')

    expect(wrapper.find('.lc-practice-card').exists()).toBe(true)
    expect(wrapper.find('.lc-practice-head').text()).toContain('1/10')

    for (let i = 0; i < 10; i += 1) {
      const prompt = wrapper.find('.lc-prompt').text()
      await typeDigits(wrapper, answerOf(prompt))
      await click(wrapper, i === 9 ? '提交本组' : '确定')
      expect(wrapper.find('.lc-feedback').exists()).toBe(false)
      if (i < 9) expect(wrapper.find('.lc-practice-head').text()).toContain(`${i + 2}/10`)
    }

    expect(wrapper.find('[aria-label="练习结果"]').exists()).toBe(true)
    expect(wrapper.find('.lc-result-line').text()).toContain('共答对了：10')
    await vi.waitFor(async()=>{
      expect(wrapper.text()).toContain('已保存当前学习空间')
      const records=await listStudySessions(studyOwner())
      expect(records).toHaveLength(1)
      expect(records[0].payload).toMatchObject({schemaVersion:1,kind:'two-digit-add-sub'})
    })
    wrapper.unmount()
  })

  it('题面可以开标注层并清空', async () => {
    const wrapper = mount(LearningCalc)
    await click(wrapper, '两位数加减')
    await click(wrapper, '开始练习')

    expect(wrapper.find('.lc-annotate-canvas').exists()).toBe(true)
    expect(wrapper.find('.lc-annotate-canvas.on').exists()).toBe(false)
    await click(wrapper, '标注')
    await wait(0)
    expect(wrapper.find('.lc-annotate-canvas.on').exists()).toBe(true)
    expect(wrapper.find('.lc-annotate-clear').exists()).toBe(true)

    await click(wrapper, '结束标注')
    expect(wrapper.find('.lc-annotate-canvas.on').exists()).toBe(false)
    wrapper.unmount()
  })

  it('自定义题型确认后回填标题', async () => {
    const wrapper = mount(LearningCalc)
    await click(wrapper, '自定义')
    expect(wrapper.find('.lc-tabs').exists()).toBe(true)
    await click(wrapper, '确定')
    expect(wrapper.find('.lc-preview').text()).toContain('位数')
    wrapper.unmount()
  })

  it('题量与历史弹层可用', async () => {
    const wrapper = mount(LearningCalc)
    await wrapper.find('.lc-clickable').trigger('click')
    expect(wrapper.findAll('.lc-chip').map((item) => item.text())).toContain('正常 15')
    await click(wrapper, '正常 15')
    await click(wrapper, '确定')
    expect(wrapper.find('.lc-row-value').text()).toContain('正常(15题)')

    await click(wrapper, '历史记录')
    expect(wrapper.find('.lc-empty').text()).toBe('暂无数据')
    wrapper.unmount()
  })
})
