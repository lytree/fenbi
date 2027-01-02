import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WorkbenchSplitter, { clampSplit, splitMax } from '../components/layout/WorkbenchSplitter'
import TrainingList from '../components/exam/TrainingList'

const key='fenbi.workbench.split.test'
const host=defineComponent({props:{three:Boolean},setup:p=>()=>h('div',[...(p.three?[h('aside')]:[]),h('section'),h(WorkbenchSplitter,p.three?{storageKey:'test-three',minWidth:270,reserveWidth:662}:{storageKey:'test'}),h('article')])})
function fixture(three=false){
 const wrapper=mount(host,{attachTo:document.body,props:{three}})
 const root=wrapper.element as HTMLElement
 const pane=root.children[three?1:0] as HTMLElement
 const separator=wrapper.get('[role=separator]')
 const el=separator.element as HTMLElement
 Object.defineProperty(root,'clientWidth',{value:1200})
 Object.defineProperty(root,'offsetWidth',{value:1200})
 root.getBoundingClientRect=()=>({width:1560} as DOMRect)
 Object.defineProperty(pane,'offsetWidth',{get:()=>parseFloat(root.style.getPropertyValue('--wb-split-width'))||318})
 Object.defineProperty(el,'offsetWidth',{value:12})
 Object.assign(el,{setPointerCapture:vi.fn(),hasPointerCapture:()=>true,releasePointerCapture:vi.fn()})
 return {wrapper,root,separator,el}
}
function pointer(el:HTMLElement,type:string,x:number){
 const event=new Event(type,{bubbles:true,cancelable:true})
 Object.assign(event,{pointerId:1,button:0,clientX:x})
 el.dispatchEvent(event)
}
describe('splitter',()=>{
 beforeEach(()=>localStorage.removeItem(key))
 afterEach(()=>localStorage.removeItem(key))
 it('clamps while reserving space for the editor',()=>{
  expect(clampSplit(10,1200)).toBe(230)
  expect(clampSplit(9999,1200)).toBe(780)
  expect(splitMax(2000)).toBe(900)
 })
 it('drags at 130% zoom, remembers the width, double click resets',async()=>{
  let f=fixture()
  pointer(f.el,'pointerdown',500);pointer(f.el,'pointermove',630);pointer(f.el,'pointerup',630)
  expect(f.root.style.getPropertyValue('--wb-split-width')).toBe('418px')
  expect(localStorage.getItem(key)).toBe('418')
  f.wrapper.unmount();f=fixture()
  expect(f.root.style.getPropertyValue('--wb-split-width')).toBe('418px')
  await f.separator.trigger('dblclick')
  expect(f.root.style.getPropertyValue('--wb-split-width')).toBe('')
  expect(localStorage.getItem(key)).toBeNull()
  f.wrapper.unmount()
 })
 it('supports keyboard bounds and rolls back a cancelled drag',async()=>{
  const f=fixture()
  await f.separator.trigger('keydown',{key:'End'})
  expect(f.root.style.getPropertyValue('--wb-split-width')).toBe('780px')
  pointer(f.el,'pointerdown',500);pointer(f.el,'pointermove',100);pointer(f.el,'pointercancel',100)
  expect(f.root.style.getPropertyValue('--wb-split-width')).toBe('780px')
  expect(localStorage.getItem(key)).toBe('780')
  await f.separator.trigger('keydown',{key:'Home'})
  expect(f.root.style.getPropertyValue('--wb-split-width')).toBe('230px')
  f.wrapper.unmount()
 })
 it('three-pane material separator reserves directory and editor, leaving ordinary saved width unchanged',async()=>{
  const threeKey='fenbi.workbench.split.test-three'
  localStorage.setItem(key,'418')
  localStorage.removeItem(threeKey)
  const f=fixture(true)
  try{
   expect(splitMax(1120,270,662)).toBe(458)
   expect(clampSplit(1000,1200,270,662)).toBe(538)
   expect(clampSplit(1,1200,270,662)).toBe(270)
   expect(f.separator.attributes('aria-valuemin')).toBe('270')
   await f.separator.trigger('keydown',{key:'End'})
   expect(f.root.style.getPropertyValue('--wb-split-width')).toBe('538px')
   expect(f.separator.attributes('aria-valuemax')).toBe('538')
   expect(localStorage.getItem(threeKey)).toBe('538')
   pointer(f.el,'pointerdown',500);pointer(f.el,'pointermove',100);pointer(f.el,'pointercancel',100)
   expect(f.root.style.getPropertyValue('--wb-split-width')).toBe('538px')
   expect(localStorage.getItem(threeKey)).toBe('538')
   await f.separator.trigger('keydown',{key:'Home'})
   expect(f.root.style.getPropertyValue('--wb-split-width')).toBe('270px')
   pointer(f.el,'pointerdown',500);pointer(f.el,'pointermove',630);pointer(f.el,'pointerup',630)
   expect(f.root.style.getPropertyValue('--wb-split-width')).toBe('370px')
   expect(localStorage.getItem(threeKey)).toBe('370')
   expect(localStorage.getItem(key)).toBe('418')
   await f.separator.trigger('dblclick')
   expect(localStorage.getItem(threeKey)).toBeNull()
   expect(localStorage.getItem(key)).toBe('418')
  }finally{f.wrapper.unmount();localStorage.removeItem(threeKey)}
 })
 it('training shares practice layout, keeps the workspace directory and gates the contrast card',()=>{
  const w=mount(TrainingList)
  expect(w.find('.ll-page-head').exists()).toBe(true)
  expect(w.find('.ll-page-head').text()).toContain('工作集目录')
  expect(w.find('.ll-paper-grid .ll-paper-actions [aria-label="进入计算练习"]').exists()).toBe(true)
  expect(w.find('[aria-label="进入实词辨析"]').exists()).toBe(false)
  w.unmount()
  const enabled=mount(TrainingList,{props:{contrastAvailable:true}})
  expect(enabled.find('.ll-paper-grid .ll-paper-actions [aria-label="进入计算练习"]').exists()).toBe(true)
  expect(enabled.get('.ll-paper-grid .ll-paper-actions [aria-label="进入实词辨析"]').find('svg').exists()).toBe(true)
  enabled.unmount()
 })
})
