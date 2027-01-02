import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FocusedQuestionEditor from '../components/editor/FocusedQuestionEditor'
import { state, ui, blankQuestion, refreshGroups, currentQuestions, resetFilters, setSearchScope, serialize, stopDraftAutoSave } from '../store'

const original=JSON.stringify(state), originalUI=JSON.stringify(ui)
const material='Shared evidence\n\n| Region | 2024 | 2025 |\n| --- | --- | --- |\n| A | 10 | 13 |\n| B | 5 | 5 |'
const host=defineComponent({setup:()=>()=>h('div',{class:'test-actual-editor-container'},[h(FocusedQuestionEditor)])})
let width=1120
const resize=async(value:number)=>{width=value;window.dispatchEvent(new Event('resize'));await nextTick();await nextTick()}
function mountReading(){
 const wrapper=mount(host,{attachTo:document.body})
 Object.defineProperty(wrapper.element,'clientWidth',{get:()=>width,configurable:true})
 return wrapper
}
beforeEach(()=>{
 width=1120
 state.mode='paper';state.view='list';state.pane='answer';state.sheet=0
 state.paper={id:1,name:'Synthetic material',sheets:[{name:'Practice',questions:[]}]}
 const qs=currentQuestions()
 for(const [stem,m] of [['Question one',material],['Question two',material],['No material','']]){
  const q=blankQuestion('single');q.stem=stem;q.material=m;qs.push(q)
 }
 state.focused=qs[0]._uid;state.dirty=false;state.expanded=[]
 resetFilters();setSearchScope('paper');refreshGroups()
 Element.prototype.scrollIntoView=vi.fn()
})
afterEach(()=>{stopDraftAutoSave();Object.assign(state,JSON.parse(original));Object.assign(ui,JSON.parse(originalUI));vi.restoreAllMocks()})

describe('wide material reading uses actual editor container',()=>{
 it('simultaneously retains directory, full table and editor at exactly 1120; below uses existing reading modes',async()=>{
  const w=mountReading()
  try{
   await resize(1120)
   const before=JSON.stringify(serialize())
   const clickRead=()=>w.get('.v2-material-banner button[aria-label="\u9605\u8bfb\u6750\u6599"]').trigger('click')
   await clickRead()
   expect(w.get('.v2-focus').classes()).toContain('v2-reading-three-pane')
   expect(w.find('.v2-directory').exists()).toBe(true)
   expect(w.find('.v2-reading').exists()).toBe(true)
   expect(w.find('.v2-main-panel').exists()).toBe(true)
   expect(w.get('.v2-reading table').findAll('tr')).toHaveLength(3)
   expect(w.get('.v2-reading table').text()).toContain('13')
   expect(w.get('.v2-focus [role=separator]').attributes('aria-valuemin')).toBe('270')
   const qpanel=w.get('.v2-main-panel').element
   const reader=w.get('.v2-reading').element
   const focus=state.focused
   const area=w.get('.v2-main-panel textarea[data-field="stem"]').element as HTMLTextAreaElement
   area.focus()
   await resize(1119)
   expect(w.get('.v2-focus').classes()).toContain('v2-reading-mode')
   expect(w.get('.v2-focus').classes()).not.toContain('v2-reading-three-pane')
   expect(w.find('.v2-directory').exists()).toBe(false)
   expect(w.get('.v2-reading').element).toBe(reader)
   expect(w.get('.v2-main-panel').element).toBe(qpanel)
   expect(state.focused).toBe(focus)
   expect(document.activeElement).toBe(area)
   await resize(900)
   expect(w.find('.v2-directory').exists()).toBe(false)
   expect(w.find('.v2-reading').exists()).toBe(true)
   await resize(390)
   expect(w.get('.v2-focus').classes()).not.toContain('v2-reading-three-pane')
   expect(w.find('.v2-reading').exists()).toBe(true)
   await resize(901)
   expect(w.find('.v2-directory').exists()).toBe(false)
   await resize(1120)
   expect(w.find('.v2-directory').exists()).toBe(true)
   expect(w.get('.v2-reading').element).toBe(reader)
   expect(JSON.stringify(serialize())).toBe(before)
   expect(state.dirty).toBe(false)
  }finally{w.unmount()}
 })
 it('selecting same material retains reading, and an unrelated question closes it without editing data',async()=>{
  const w=mountReading()
  try{
   await resize(1200)
   const before=JSON.stringify(serialize())
   await w.get('.v2-material-banner button[aria-label="\u9605\u8bfb\u6750\u6599"]').trigger('click')
   const reader=w.get('.v2-read-scroll').element
   reader.scrollTop=42
   await w.findAll('.v2-q-select')[1].trigger('click')
   expect(state.focused).toBe(currentQuestions()[1]._uid)
   expect(w.get('.v2-read-scroll').element).toBe(reader)
   expect(reader.scrollTop).toBe(42)
   expect(w.get('.v2-focus').classes()).toContain('v2-reading-three-pane')
   await w.findAll('.v2-q-select')[2].trigger('click')
   expect(state.focused).toBe(currentQuestions()[2]._uid)
   expect(w.find('.v2-reading').exists()).toBe(false)
   expect(w.find('.v2-directory').exists()).toBe(true)
   expect(JSON.stringify(serialize())).toBe(before)
   expect(state.dirty).toBe(false)
  }finally{w.unmount()}
 })
})