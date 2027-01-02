import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, type PropType } from 'vue'
import { useAnswerBlock } from '../components/exam/AnswerBlock'
import { closeExam, responseOf, startExam } from '../features/exam/exam'
import { blankQuestion } from '../store'
import type { Question } from '../types'
import type { PaperTextConfig } from '../shared/domain/longText'

const Harness = defineComponent({
  props: {
    q: { type: Object as PropType<Question>, required: true },
    locked: Boolean,
    config: {
      type: Object as PropType<PaperTextConfig>,
      default: () => ({ charCount: 'including_punctuation', hardMax: false, countUnit: 'chars' }),
    },
  },
  setup(props) {
    const Block = useAnswerBlock(
      (q) => responseOf(q),
      () => props.locked,
      undefined,
      props.config,
    )
    return () => h(Block, { q: props.q })
  },
})

describe('AnswerBlock（在线练习共享作答控件）', () => {
  afterEach(() => {
    closeExam(false)
    document.body.innerHTML = ''
  })

  it('多空填空提供上一空/下一空并写入对应空位', async () => {
    const q = blankQuestion('fill')
    q._uid = 501
    q.id = 501
    q.answer = '甲||乙||丙'
    q.responseSpec = { version: 1, kind: 'blanks', expectedCount: 3 }
    startExam([q], '在线练习', { preset: 'paper_practice' })
    const w = mount(Harness, { props: { q }, attachTo: document.body })
    try {
      const inputs = w.findAll('.exam-blank input')
      expect(inputs).toHaveLength(3)
      expect(w.get('.exam-blank-nav button:first-child').attributes('disabled')).toBeDefined()
      await inputs[0].trigger('focus')
      await w.get('.exam-blank-nav button:last-child').trigger('click')
      expect(document.activeElement).toBe(inputs[1].element)
      await inputs[1].setValue('乙')
      expect(responseOf(q).blanks[1]).toBe('乙')
      await inputs[2].trigger('focus')
      expect(w.get('.exam-blank-nav button:last-child').attributes('disabled')).toBeDefined()
    } finally { w.unmount() }
  })

  it('长文填空按长文容器渲染，并使用传入的卷级字数配置', async () => {
    const q = blankQuestion('fill')
    q._uid = 502
    q.id = 502
    q.answer = ''
    q.responseSpec = { version: 1, kind: 'handwriting', maxChars: 4 }
    startExam([q], '在线练习', { preset: 'paper_practice' })
    const w = mount(Harness, {
      props: { q, config: { charCount: 'including_punctuation', hardMax: true, countUnit: 'chars' } },
      attachTo: document.body,
    })
    try {
      expect(w.find('textarea.exam-textarea').exists()).toBe(true)
      expect(w.get('.exam-writing-hint').text()).toContain('输入你的答案')
      const area = w.get('textarea.exam-textarea')
      await area.setValue('走访社区')
      expect(responseOf(q).blanks[0]).toBe('走访社区')
      await area.setValue('走访社区。')
      expect((area.element as HTMLTextAreaElement).value).toBe('走访社区')
      expect(responseOf(q).blanks[0]).toBe('走访社区')
      expect(w.get('.exam-hint').text()).toContain('含标点')
    } finally { w.unmount() }
  })

  it('英语填空显示判分口径，长文填空按词计数并支持作文格纸', async () => {
    closeExam(false)
    const fill = blankQuestion('fill')
    fill._uid = 503
    fill.id = 503
    fill.subject = '英语'
    fill.answer = 'went'
    fill.responseSpec = { version: 1, kind: 'blanks', expectedCount: 1, caseSensitive: true }
    startExam([fill], '在线练习', { preset: 'paper_practice' })
    const w1 = mount(Harness, { props: { q: fill }, attachTo: document.body })
    try {
      const input = w1.get('input.exam-input')
      expect(input.attributes('lang')).toBe('en')
      expect(input.attributes('placeholder')).toBe('输入英文答案')
      expect(w1.get('.exam-input-hint').text()).toBe('判分：区分大小写 · 忽略标点')
    } finally { w1.unmount() }

    const essay = blankQuestion('fill')
    essay._uid = 504
    essay.id = 504
    essay.subject = '英语'
    essay.answer = ''
    essay.responseSpec = {
      version: 1, kind: 'longText', taskKind: 'essay', countUnit: 'words',
      minChars: 80, maxChars: 120,
    }
    startExam([essay], '在线练习', { preset: 'paper_practice' })
    const w2 = mount(Harness, { props: { q: essay }, attachTo: document.body })
    try {
      const area = w2.get('textarea.exam-textarea')
      await area.setValue('Hello world, this is a test.')
      expect(responseOf(essay).blanks[0]).toBe('Hello world, this is a test.')
      expect(w2.get('.exam-hint').text()).toContain('已写 6 词 · 按英文词数')
      expect(w2.get('.exam-hint').text()).toContain('至少 80')
    } finally { w2.unmount() }

    const grid = blankQuestion('fill')
    grid._uid = 505
    grid.id = 505
    grid.subject = '语文'
    grid.answer = ''
    grid.responseSpec = { version: 1, kind: 'longText', gridPaper: true, gridCols: 20 }
    startExam([grid], '在线练习', { preset: 'paper_practice' })
    const w3 = mount(Harness, { props: { q: grid }, attachTo: document.body })
    try {
      expect(w3.get('.grid-paper-title').text()).toContain('每行 20 格')
      await w3.get('.grid-paper-input').setValue('作文')
      expect(responseOf(grid).blanks[0]).toBe('作文')
    } finally { w3.unmount() }
  })
  it('普通配对显示题面文字，已占右项可重新配对并明确解除，锁定不可修改', async()=>{
    const q=blankQuestion('match');q._uid=630;q.id=630;q.answer='l1=r2；l2=r1';q.responseJson={kind:'match',lefts:[{id:'l1',text:'甲词'},{id:'l2',text:'乙词'}],rights:[{id:'r1',text:'解释甲'},{id:'r2',text:'解释乙'}]}
    startExam([q],'配对测试',{preset:'paper_exam'});const w=mount(Harness,{props:{q}})
    const left=()=>w.findAll('.exam-match-left'),right=()=>w.findAll('.exam-match-right')
    await left()[0].trigger('click');await right()[0].trigger('click');expect(responseOf(q).pairs).toEqual({l1:'r1'})
    expect(left()[0].text()).toContain('解释甲');expect(left()[0].text()).not.toContain('r1');expect(right()[0].text()).toContain('已用于 甲词');expect(right()[0].attributes('disabled')).toBeUndefined()
    await left()[1].trigger('click');await right()[0].trigger('click');expect(responseOf(q).pairs).toEqual({l2:'r1'});expect(right()[0].text()).toContain('已用于 乙词')
    await left()[1].trigger('click');await w.get('.exam-match-unpair').trigger('click');expect(responseOf(q).pairs).toEqual({})
    await left()[0].trigger('click');await right()[1].trigger('click');await w.setProps({locked:true});expect(right()[1].attributes('disabled')).toBeDefined();expect(w.get('.exam-match-clear').attributes('disabled')).toBeDefined();expect(responseOf(q).pairs).toEqual({l1:'r2'})
    await w.setProps({locked:false});await w.get('.exam-match-clear').trigger('click');expect(responseOf(q).pairs).toEqual({});w.unmount()
  })

  it('旧普通配对原文或不可靠映射不猜结构',()=>{
    const q=blankQuestion('match');q._uid=631;q.responseJson={kind:'match',lefts:[{id:'l1',text:'公开左项'}],rights:[{id:'r1',text:'公开右项'}]};q.answer='l1=r1';startExam([q],'旧匹配',{preset:'paper_exam'});responseOf(q).text='legacy=原文'
    const w=mount(Harness,{props:{q}});expect((w.get('[aria-label="配对文字作答"]').element as HTMLTextAreaElement).value).toBe('legacy=原文');expect(w.find('.exam-match-left').exists()).toBe(false);w.unmount()
  })
})
