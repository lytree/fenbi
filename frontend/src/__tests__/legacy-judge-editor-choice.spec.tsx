import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import QuestionCard from '../components/editor/QuestionCard'
import { ansSet, ansValues, blankQuestion, currentQuestions, legacyJudgeChoice, legacyJudgeWarning, localIssues, state, toggleAnswer, stopDraftAutoSave, ui } from '../store'
import type { Question, QuestionType } from '../types'

const original = JSON.stringify(state)
const originalUi = JSON.stringify(ui)
beforeEach(() => {
  state.paper = { id: 1, name: 'synthetic QA', sheets: [{ name: 'legacy', questions: [] }] }
  state.sheet = 0
  state.dirty = false
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => { stopDraftAutoSave(); Object.assign(state, JSON.parse(original)); Object.assign(ui, JSON.parse(originalUi)); vi.restoreAllMocks() })
const make = (answer: string, options = [{key:'A',text:'authored true'}, {key:'B',text:'authored false'}]) => {
  const q = blankQuestion('truefalse')
  q.type = 'judge' as QuestionType
  q.stem = 'synthetic legacy judge'
  q.options = options
  q.answer = answer
  q.score = 2
  return q
}
const fields = (q: Question) => ({ type: q.type, stem:q.stem, options:q.options.map(o=>({...o})), answer:q.answer, score:q.score, material:q.material, analysis:q.analysis })

describe('legacy judge editor choice compatibility', () => {
  it.each([['A','A'],['\u6b63\u786e','A'],['T','A'],['B','B'],['\u9519\u8bef','B'],['F','B']])('projects %s read-only to %s', (answer,key) => {
    const q=make(answer), before=fields(q)
    expect(legacyJudgeChoice(q)).toBe(true)
    expect(ansSet(q)).toEqual([key])
    expect(ansValues(q)).toEqual(['A','B'])
    expect(legacyJudgeWarning(q)).toBe('')
    expect(fields(q)).toEqual(before)
    expect(state.dirty).toBe(false)
  })

  it('mount displays existing options and alias selection; explicit edit modifies only answer or selected option', async()=>{
    currentQuestions().push(make('\u6b63\u786e'))
    const q=currentQuestions()[0], before=fields(q)
    const wrapper=mount(QuestionCard,{props:{question:q,index:0,focused:true}})
    try {
      expect(wrapper.get('textarea[aria-label="\u9009\u9879 A"]').element).toHaveProperty('value','authored true')
      expect(wrapper.get('textarea[aria-label="\u9009\u9879 B"]').element).toHaveProperty('value','authored false')
      const selected=wrapper.findAll('.ans-chip.on')
      expect(selected.map(x=>x.text())).toEqual(['A'])
      expect(fields(q)).toEqual(before)
      expect(state.dirty).toBe(false)
      expect(wrapper.find('.opt-add').exists()).toBe(false)
      await wrapper.findAll('.ans-chip').find(x=>x.text()==='B')!.trigger('click')
      expect(fields(q)).toEqual({...before,answer:'B'})
      expect(state.dirty).toBe(true)
      await wrapper.get('textarea[aria-label="\u9009\u9879 A"]').setValue('explicit authored edit')
      expect(fields(q)).toEqual({...before,answer:'B',options:[{key:'A',text:'explicit authored edit'},{key:'B',text:'authored false'}]})
      expect(q.type).toBe('judge')
    } finally { wrapper.unmount() }
  })

  it('keeps unknown raw answer verbatim until explicit user action and reports it', async()=>{
    currentQuestions().push(make('legacy-unknown'))
    const q=currentQuestions()[0],before=fields(q)
    const wrapper=mount(QuestionCard,{props:{question:q,index:0,focused:true}})
    try {
      expect(ansSet(q)).toEqual([])
      expect(wrapper.findAll('.ans-chip.on')).toHaveLength(0)
      expect(wrapper.get('.ansrow [role=status]').text()).toContain('legacy-unknown')
      expect(localIssues(q).some(x=>x.message.includes('legacy-unknown'))).toBe(true)
      expect(fields(q)).toEqual(before)
      expect(state.dirty).toBe(false)
      await wrapper.findAll('.ans-chip').find(x=>x.text()==='B')!.trigger('click')
      expect(fields(q)).toEqual({...before,answer:'B'})
    } finally {wrapper.unmount()}
  })

  it('preserves malformed legacy keys, without offering automatic choice conversion',()=>{
    currentQuestions().push(make('A',[{key:'A',text:'custom A'},{key:'C',text:'custom C'}]))
    const q=currentQuestions()[0],before=fields(q)
    expect(legacyJudgeChoice(q)).toBe(false)
    expect(legacyJudgeWarning(q)).toContain('A/B')
    toggleAnswer(q,'B')
    expect(fields(q)).toEqual(before)
    const wrapper=mount(QuestionCard,{props:{question:q,index:0,focused:true}})
    try{
      expect(wrapper.find('.wb-retained-options').exists()).toBe(true)
      expect(wrapper.findAll('.ans-chip')).toHaveLength(0)
      expect(wrapper.get('.ansrow [role=status]').text()).toContain('A/B')
      expect(fields(q)).toEqual(before)
      expect(state.dirty).toBe(false)
    }finally{wrapper.unmount()}
  })

  it('keeps canonical truefalse and ordinary single/multi editor semantics',()=>{
    const canonical=blankQuestion('truefalse');canonical.answer='\u6b63\u786e'
    expect(legacyJudgeChoice(canonical)).toBe(false)
    expect(ansValues(canonical)).toEqual(['\u6b63\u786e','\u9519\u8bef'])
    expect(ansSet(canonical)).toEqual(['\u6b63\u786e'])
    toggleAnswer(canonical,'\u9519\u8bef');expect(canonical.answer).toBe('\u9519\u8bef');expect(canonical.type).toBe('truefalse')
    const single=blankQuestion('single');single.answer='A';toggleAnswer(single,'B');expect(single.answer).toBe('B');expect(single.type).toBe('single')
    const multi=blankQuestion('multi');multi.answer='A,C';toggleAnswer(multi,'B');expect(multi.answer).toBe('A,B,C');expect(multi.type).toBe('multi')
  })
})
