import { describe, expect, it } from 'vitest'
import { reactive } from 'vue'
import { mount } from '@vue/test-utils'
import ImportReview from '../components/editor/ImportReview'
import type { ImportPreview } from '../store'
import type { Question } from '../types'
import type { BackfillPlan } from '../features/editor/importx'

let uid = 0
function q(partial: Partial<Question> = {}): Question {
  uid += 1
  return {
    _uid: uid,
    type: 'single',
    subject: '',
    material: '',
    images: '',
    stem: '下列关于宪法的说法，正确的是（  ）',
    options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
    answer: 'A',
    analysis: '',
    knowledge: '',
    difficulty: '',
    region: '',
    source: '',
    year: '',
    score: '',
    keywords: '',
    optionLayout: '',
    ...partial,
  }
}

function preview(questions: Question[]): ImportPreview {
  return {
    fileName: '导入.xlsx',
    mode: 'questions',
    sheets: [{ name: '2024 国考', questions, missing: 0, dupSkipped: 0 }],
    entries: [],
    plan: null,
    notes: [],
    target: 'current',
    skipQuestions: [],
    skipEntries: [],
  }
}

describe('ImportReview 工作台', () => {
  it('异常可见，改完字段后提示消失', async () => {
    const p = reactive(preview([q({ stem: '' })]))
    const wrapper = mount(ImportReview, { props: { p } })
    expect(wrapper.text()).toContain('缺题干')
    expect(wrapper.text()).toContain('1 题有错误')

    await wrapper.find('.ir-row textarea').setValue('补好的题干')
    expect(p.sheets[0].questions[0].stem).toBe('补好的题干')
    expect(wrapper.text()).not.toContain('缺题干')
  })

  it('跳过只写进本次预览，不删除题目', async () => {
    const p = reactive(preview([q(), q()]))
    const wrapper = mount(ImportReview, { props: { p } })
    await wrapper.find('.ir-row .ir-skip input').setValue(true)
    expect(p.skipQuestions).toEqual([p.sheets[0].questions[0]._uid])
    expect(wrapper.find('.ir-row').classes()).toContain('skipped')
    expect(p.sheets[0].questions).toHaveLength(2)
  })

  it('撤销全部修改回到解析出来的值', async () => {
    const p = reactive(preview([q({ answer: 'A' })]))
    const wrapper = mount(ImportReview, { props: { p } })
    const answer = wrapper.find('.ir-row .ir-grid input')
    await answer.setValue('B')
    expect(p.sheets[0].questions[0].answer).toBe('B')

    const undo = wrapper.findAll('.ir-summary button').find((b) => b.text().includes('撤销'))
    await undo!.trigger('click')
    expect(p.sheets[0].questions[0].answer).toBe('A')
  })

  it('答案后补预览可以改答案并显示覆盖提醒', async () => {
    const plan: BackfillPlan = {
      matches: [{
        entry: { line: 2, no: 1, stem: '题干', answer: 'A', analysis: '' },
        uid: 1,
        how: 'stem',
        answer: 'A',
        analysis: '',
        overwriteAnswer: true,
        overwriteAnalysis: false,
      }],
      unmatched: [],
    }
    const p = reactive<ImportPreview>({
      fileName: '答案.xlsx',
      mode: 'backfill',
      sheets: [],
      entries: [],
      plan,
      notes: [],
      target: 'current',
      skipQuestions: [],
      skipEntries: [],
    })
    const wrapper = mount(ImportReview, { props: { p } })
    expect(wrapper.text()).toContain('覆盖该题已有答案')
    const input = wrapper.find('.ir-bf-row input.field')
    await input.setValue('B')
    expect(plan.matches[0].answer).toBe('B')
  })
})
