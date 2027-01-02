import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PreviewPane from '../components/editor/PreviewPane'
import PaperPreviewPage from '../components/editor/PaperPreviewPage'
import { blankQuestion, currentQuestions, refreshGroups, resetFilters, serialize, state, ui } from '../store'

const original=JSON.stringify(state), originalUi=JSON.stringify(ui)
const calls: string[] = []
const table='Source A\n\n| Region | Value |\n| --- | --- |\n| A | 12 |\n| B | 34 |'
const dataRows=[
 ['Ordinary','\u8d44\u6599\u5206\u6790','',false],
 ['First material question','\u8d44\u6599\u5206\u6790',table,false],
 ['Disabled material','\u8d44\u6599\u5206\u6790','Never index me',true],
 ['Second material question','\u8d44\u6599\u5206\u6790',table,false],
 ['Same text new chapter','\u5224\u65ad\u63a8\u7406',table,false],
 ['Ordinary again','\u5224\u65ad\u63a8\u7406','',false],
 ['Last material question','\u5224\u65ad\u63a8\u7406','Source B',false],
] as const
let width=1120
const resize=async(value:number)=>{width=value;window.dispatchEvent(new Event('resize'));await nextTick();await nextTick()}
async function actualLayout(w:{get(selector:string):{element:Element}}){
 const layout=w.get('.preview-material-layout').element
 Object.defineProperty(layout,'clientWidth',{configurable:true,get:()=>width})
 await resize(width)
}
beforeEach(()=>{
 width=1120; calls.length=0
 state.mode='paper';state.view='list';state.pane='answer';state.sheet=0;state.query=''
 state.paper={id:1,name:'Synthetic whole paper',sheets:[{name:'Paper',questions:[]}]}
 for(const [stem,subject,material,disabled] of dataRows){
  const q=blankQuestion('single');Object.assign(q,{stem,subject,material,disabled});currentQuestions().push(q)
 }
 state.focused=currentQuestions()[0]._uid;state.dirty=false;resetFilters();refreshGroups()
 Element.prototype.scrollIntoView=vi.fn(function(this:HTMLElement){if(this.classList.contains('pp-split'))calls.push(this.dataset.g||'')})
})
afterEach(()=>{Object.assign(state,JSON.parse(original));Object.assign(ui,JSON.parse(originalUi));vi.restoreAllMocks()})

describe('standalone whole split material directory',()=>{
 it('uses actual enabled questions and chapter edges, preserves complete paper and repeatedly locates real groups',async()=>{
  const w=mount(PreviewPane,{props:{standalone:true,linear:false},attachTo:document.body})
  try{
   await actualLayout(w)
   const before=JSON.stringify(serialize()), savedFocus=state.focused
   expect(w.get('.preview-material-layout').classes()).toContain('is-wide-index')
   const rows=w.findAll('.preview-material-index-item')
   expect(rows).toHaveLength(3)
   expect(rows.map(x=>x.get('b').text())).toEqual(['\u6750\u6599 1 · \u7b2c 2–3 \u9898','\u6750\u6599 2 · \u7b2c 4 \u9898','\u6750\u6599 3 · \u7b2c 6 \u9898'])
   expect(rows.map(x=>x.get('small').text())).toEqual(['\u8d44\u6599\u5206\u6790','\u5224\u65ad\u63a8\u7406','\u5224\u65ad\u63a8\u7406'])
   expect(w.get('.preview-material-index').text()).not.toContain('Never index me')
   expect(w.findAll('.pv-q')).toHaveLength(6)
   const groups=w.findAll('.pp-split');expect(groups).toHaveLength(3)
   expect(groups[0].findAll('table tr')).toHaveLength(3)
   expect(groups[1].findAll('table tr')).toHaveLength(3)
   const groupId=groups[0].attributes('data-g')
   const countBefore=calls.length
   await rows[0].trigger('click');await nextTick()
   expect(w.get('#whole-preview-q-2').classes()).toContain('focus')
   expect(w.findAll('.preview-material-index-item')[0].attributes('aria-current')).toBe('true')
   expect(calls.slice(countBefore)).toContain(groupId)
   const repeated=calls.length
   await w.findAll('.preview-material-index-item')[0].trigger('click');await nextTick()
   expect(calls.slice(repeated)).toContain(groupId)
   await w.findAll('.preview-material-index-item')[1].trigger('click');await nextTick()
   expect(w.get('#whole-preview-q-4').classes()).toContain('focus')
   expect(calls.at(-1)).toBe(groups[1].attributes('data-g'))
   await w.get('.dock-tag').trigger('click')
   expect(w.findAll('.dock-cell')).toHaveLength(6)
   await w.findAll('.dock-cell')[5].trigger('click');await nextTick()
   expect(w.get('#whole-preview-q-6').classes()).toContain('focus')
   expect(w.findAll('.preview-material-index-item')[2].attributes('aria-current')).toBe('true')
   expect(state.focused).toBe(savedFocus)
   expect(JSON.stringify(serialize())).toBe(before)
   expect(state.dirty).toBe(false)
  }finally{w.unmount()}
 })
 it('actual width 1120 toggles sticky lane; narrower view opens compact list and preserves original paper while locating',async()=>{
  const w=mount(PreviewPane,{props:{standalone:true,linear:false},attachTo:document.body})
  try{
   await actualLayout(w);const pane=w.get('.ppane').element
   await resize(1119);expect(w.get('.preview-material-layout').classes()).not.toContain('is-wide-index')
   expect(w.find('.preview-material-index-list').exists()).toBe(false)
   expect(w.get('.preview-material-index-toggle').attributes('aria-expanded')).toBe('false')
   await w.get('.preview-material-index-toggle').trigger('click');expect(w.findAll('.preview-material-index-item')).toHaveLength(3)
   await w.findAll('.preview-material-index-item')[2].trigger('click');await nextTick()
   expect(w.get('.preview-material-index-toggle').attributes('aria-expanded')).toBe('false')
   expect(document.activeElement).toBe(w.get('.preview-material-index-toggle').element)
   expect(w.get('#whole-preview-q-6').classes()).toContain('focus')
   await resize(390);expect(w.find('.preview-material-index-toggle').exists()).toBe(true)
   await resize(1120);expect(w.findAll('.preview-material-index-item')).toHaveLength(3)
   expect(w.get('.ppane').element).toBe(pane)
   expect(w.findAll('.pv-q')).toHaveLength(6)
   expect(w.findAll('.pp-split')).toHaveLength(3)
   expect(w.find('.paper-dock').exists()).toBe(true)
  }finally{w.unmount()}
 })
 it('no material index on original linear/embedded/non-standalone previews, empty or only disabled groups',async()=>{
  const linear=mount(PreviewPane,{props:{standalone:true,linear:true}})
  expect(linear.find('.preview-material-index').exists()).toBe(false);expect(linear.findAll('.pv-q')).toHaveLength(6);linear.unmount()
  const embedded=mount(PreviewPane,{props:{embedded:true}})
  expect(embedded.find('.preview-material-index').exists()).toBe(false);embedded.unmount()
  const ordinary=mount(PreviewPane)
  expect(ordinary.find('.preview-material-index').exists()).toBe(false);ordinary.unmount()
  currentQuestions().forEach(q=>{if(q.material)q.disabled=true})
  const noMaterial=mount(PreviewPane,{props:{standalone:true,linear:false}})
  expect(noMaterial.find('.preview-material-index').exists()).toBe(false)
  expect(noMaterial.findAll('.pv-q')).toHaveLength(2);noMaterial.unmount()
  currentQuestions().splice(0)
  const empty=mount(PreviewPane,{props:{standalone:true,linear:false}})
  expect(empty.find('.preview-material-index').exists()).toBe(false);expect(empty.find('.pv-empty').exists()).toBe(true);empty.unmount()
 })
 it('whole-paper real mode switch shows and removes the material index without remounting paper or changing edit state',async()=>{
  const w=mount(PaperPreviewPage,{props:{onClose:()=>{}},attachTo:document.body})
  try{
   await actualLayout(w);const pane=w.get('.ppane').element, before=JSON.stringify(serialize()), focus=state.focused
   expect(w.find('.preview-material-index').exists()).toBe(false)
   await w.findAll('.whole-preview-layout button')[1].trigger('click')
   expect(w.findAll('.preview-material-index-item')).toHaveLength(3)
   expect(w.get('.ppane').element).toBe(pane)
   await w.findAll('.preview-material-index-item')[0].trigger('click');await nextTick()
   await w.findAll('.whole-preview-layout button')[0].trigger('click')
   expect(w.find('.preview-material-index').exists()).toBe(false)
   expect(w.get('.ppane').element).toBe(pane)
   expect(w.findAll('.pv-q')).toHaveLength(6)
   expect(state.focused).toBe(focus)
   expect(JSON.stringify(serialize())).toBe(before)
  }finally{w.unmount()}
 })
})