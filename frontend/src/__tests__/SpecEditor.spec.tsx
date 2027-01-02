import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { reactive } from 'vue'
import { blankQuestion, state } from '../store'
import SpecEditor from '../components/editor/SpecEditor'
import { gradingSpecOf } from '../shared/domain/spec'
import { longTextRulesFor, paperTextConfigFrom } from '../shared/domain/longText'

describe('主观题评分规则显示', () => {
  const select = (w: ReturnType<typeof mount>) =>
    w.findAll('select').find(x => x.find('option[value="manual"]').exists())!
  it('空评分规格显示人工评分，不构造或写入原题规格', () => {
    const previous = state.dirty
    const q = reactive(blankQuestion('subjective'))
    const original = gradingSpecOf(q)
    const w = mount(SpecEditor, { props: { question: q } })
    try {
      expect((select(w).element as HTMLSelectElement).value).toBe('manual')
      expect(w.text()).toContain('由题型懒推导')
      expect(w.text()).toContain('最多字数')
      expect(w.text()).toContain('评分方式')
      expect(gradingSpecOf(q)).toEqual(original)
      expect(state.dirty).toBe(previous)
    } finally { w.unmount() }
  })
  it('明确保存的历史 auto 显示原值并禁用，不冒充人工变更', () => {
    const q = reactive(blankQuestion('subjective'))
    q.gradingSpec = { mode: 'auto', future: 'preserve' }
    const w = mount(SpecEditor, { props: { question: q } })
    try {
      expect((select(w).element as HTMLSelectElement).value).toBe('auto')
      expect(select(w).get('option[value="auto"]').attributes('disabled')).toBeDefined()
      expect(w.text()).toContain('历史设置，不再自动计分')
      expect(gradingSpecOf(q)).toEqual({ mode: 'auto', future: 'preserve' })
    } finally { w.unmount() }
  })
  it('普通客观题的空评分规格仍显示自动判分，显式量表保持量表', async () => {
    const q = reactive(blankQuestion('single'))
    const w = mount(SpecEditor, { props: { question: q } })
    try {
      expect((select(w).element as HTMLSelectElement).value).toBe('auto')
      q.gradingSpec = { mode: 'rubric', rubric: [{ id: 'r1', text: '评分要点', maxScore: 1 }] }
      await w.vm.$nextTick()
      expect((select(w).element as HTMLSelectElement).value).toBe('rubric')
    } finally { w.unmount() }
  })

  it('长文作答提供中文字数与硬上限选项，写入 hardMax 并保留未知字段', async () => {
    const q = reactive(blankQuestion('subjective'))
    q.responseSpec = { kind: 'longText', maxChars: 800, future: 'keep' }
    const w = mount(SpecEditor, { props: { question: q } })
    try {
      expect(w.text()).toContain('最少字数')
      expect(w.text()).toContain('最多字数')
      expect(w.text()).toContain('字数口径')
      expect(w.text()).not.toContain('toleranceAbs')
      const hard = w.get('select.spec-hard-max')
      await hard.setValue('true')
      expect(q.responseSpec).toMatchObject({ kind: 'longText', maxChars: 800, hardMax: true, future: 'keep' })
      await hard.setValue('false')
      expect(q.responseSpec).toMatchObject({ kind: 'longText', maxChars: 800, hardMax: false, future: 'keep' })
      expect(longTextRulesFor(q, paperTextConfigFrom({ hardMax: true })).hardMax).toBe(false)
      await hard.setValue('')
      expect((q.responseSpec as Record<string, unknown>).hardMax).toBeUndefined()
      expect(longTextRulesFor(q, paperTextConfigFrom({ hardMax: true })).hardMax).toBe(true)
    } finally { w.unmount() }
  })

  it('按题目类型套用示例字数模板，可继续修改并保留未知字段', async () => {
    const q = reactive(blankQuestion('subjective'))
    q.responseSpec = { kind: 'longText', taskKind: 'essay', future: 'keep' }
    const w = mount(SpecEditor, { props: { question: q } })
    try {
      await w.get('.spec-word-template').trigger('click')
      expect(q.responseSpec).toMatchObject({
        kind: 'longText', taskKind: 'essay', minChars: 800, maxChars: 1000, recommendedChars: 900, future: 'keep',
      })
      q.responseSpec = { kind: 'longText', taskKind: 'proof', minChars: 800, maxChars: 1000 }
      await w.vm.$nextTick()
      await w.get('.spec-word-template').trigger('click')
      const spec = q.responseSpec as Record<string, unknown>
      expect(spec.taskKind).toBe('proof')
      expect(spec.minChars).toBeUndefined()
      expect(spec.maxChars).toBeUndefined()
    } finally { w.unmount() }
  })

  it('英语写作套用词数模板，可设置计数单位、作文格纸与每行格数', async () => {
    const q = reactive(blankQuestion('subjective'))
    q.subject = '英语'
    q.responseSpec = { kind: 'longText', taskKind: 'essay', future: 'keep' }
    const w = mount(SpecEditor, { props: { question: q } })
    try {
      await w.get('.spec-word-template').trigger('click')
      expect(q.responseSpec).toMatchObject({
        kind: 'longText', taskKind: 'essay', minChars: 80, maxChars: 120,
        recommendedChars: 100, countUnit: 'words', future: 'keep',
      })
      const grid = w.findAll('label.spec-check').find((x) => x.text().includes('使用作文格纸'))!
      expect(grid).toBeTruthy()
      await grid.get('input').setValue(true)
      expect(q.responseSpec).toMatchObject({ gridPaper: true })
      const cols = w.findAll('label.spec-field').find((x) => x.text().includes('每行格数'))!
      await cols.get('input').setValue('25')
      expect(q.responseSpec).toMatchObject({ gridCols: 25 })
      const unitSelect = w.findAll('select').find((x) => x.find('option[value="words"]').exists())!
      await unitSelect.setValue('chars')
      expect((q.responseSpec as Record<string, unknown>).countUnit).toBe('chars')
      expect(longTextRulesFor(q, paperTextConfigFrom({ countUnit: 'words' }))).toMatchObject({ countUnit: 'chars', gridPaper: true, gridCols: 25 })
      await unitSelect.setValue('')
      expect((q.responseSpec as Record<string, unknown>).countUnit).toBeUndefined()
      expect(longTextRulesFor(q, paperTextConfigFrom({ countUnit: 'words' }))).toMatchObject({ countUnit: 'words', gridPaper: false })
    } finally { w.unmount() }
  })
})
