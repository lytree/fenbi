import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import FocusedQuestionEditor from '../components/editor/FocusedQuestionEditor'
import ModalHost from '../components/layout/ModalHost'
import ToolDialog from '../components/layout/ToolDialog'
import { addQuestion, blankQuestion, closeModal, closeTool, refreshGroups, resetFilters, state, stopDraftAutoSave, ui } from '../store'
import * as server from '../shared/api/server-api'

const Harness = defineComponent({
  setup: () => () => <><FocusedQuestionEditor/><ModalHost/><ToolDialog/><input id="file-image" type="file"/></>,
})
const original = '前![](/v1/files/original)后'
const image = { name: '图表.png', id: 'media', url: '/v1/files/media', kind: 'image', contentType: 'image/png', bytes: 42, sha256: '', createdAt: 0 }

beforeEach(() => {
  stopDraftAutoSave()
  localStorage.clear()
  server.saveServerSession({baseUrl:'https://example.test',identifier:'test',token:'isolated',expiresAt:0})
  state.mode='paper'
  const questions = [
    {...blankQuestion(),stem:'题干甲',material:original,answer:'A',analysis:'解析甲'},
    {...blankQuestion(),stem:'题干乙',material:original+' ',answer:'B',analysis:'解析乙'},
    {...blankQuestion(),stem:'其他题',material:'其他材料',answer:'C',analysis:'其他解析'},
  ]
  state.paper={id:1,name:'合成卷',sheets:[{name:'合成工作表',serverGid:'p1',questions}]}
  state.sheet=0;state.focused=questions[0]._uid;state.view='list';state.expanded=[]
  state.dirty=false;state.selected=[];state.query='';resetFilters();refreshGroups()
  ui.modal=null;ui.tool=null
  vi.spyOn(server,'serverFiles').mockResolvedValue([image])
  vi.spyOn(server,'serverUploadFile').mockResolvedValue({...image,id:'pasted',url:'/v1/files/pasted'})
  vi.stubGlobal('fetch',vi.fn(async()=>new Response('{}',{status:200,headers:{'Content-Type':'application/json'}})))
})
afterEach(()=>{
  closeTool();closeModal(null);stopDraftAutoSave();localStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals()
  state.paper=null;state.groups=[];state.focused=null;state.dirty=false
})

function materials() {
  return state.paper!.sheets[0].questions.map(q=>q.material)
}
function questionData() {
  return state.paper!.sheets[0].questions.map(q=>({uid:q._uid,stem:q.stem,answer:q.answer,analysis:q.analysis,options:JSON.stringify(q.options)}))
}
async function open(wrapper:ReturnType<typeof mount>){
  await wrapper.findAll('button').find(b=>b.text().trim()==='编辑材料')!.trigger('click')
  await flushPromises()
  return wrapper.get('.modal-qtext')
}

describe('共享材料弹窗统一 qtext 编辑',()=>{
  it('完整工具、格式/公式/表格与图片预览；取消及空材料不改题组草稿',async()=>{
    const wrapper=mount(Harness,{attachTo:document.body})
    try {
      const before=questionData(),dialog=await open(wrapper)
      const input=dialog.get<HTMLTextAreaElement>('textarea[aria-label="共享材料正文"]')
      expect(dialog.get('h3').text()).toContain('2 题')
      expect(input.element.value).toBe(original)
      for(const name of ['粗体','删除线','行内代码','二级标题','无序列表','引用','插入表格','块级公式','行内公式','插入或上传图片','从图片资源库插入']){
        expect(dialog.find('button[aria-label="'+name+'"]').exists()).toBe(true)
      }
      await input.setValue('数据')
      input.element.setSelectionRange(0,2)
      await dialog.get('button[aria-label="粗体"]').trigger('click')
      expect(input.element.value).toBe('**数据**')
      input.element.setSelectionRange(input.element.value.length,input.element.value.length)
      await dialog.get('button[aria-label="插入表格"]').trigger('click')
      expect(input.element.value).toContain('| 列1 | 列2 |')
      input.element.setSelectionRange(input.element.value.length,input.element.value.length)
      await dialog.get('button[aria-label="块级公式"]').trigger('click')
      expect(input.element.value).toContain('$$')
      await input.setValue(`**数据**

| 年 | 数量 |
| --- | --- |
| 2026 | 10 |

![](/v1/files/original)

$x^2$`)
      await dialog.findAll('.qtext-mode').find(b=>b.text()==='分屏')!.trigger('click')
      const preview=dialog.get('.qtext-preview')
      expect(preview.find('strong').text()).toBe('数据')
      expect(preview.find('table').exists()).toBe(true)
      expect(preview.find('img').attributes('src')).toContain('/v1/files/original')
      expect(preview.html()).toContain('x^2')
      await dialog.findAll('.qtext-mode').find(b=>b.text()==='预览')!.trigger('click')
      expect(dialog.find('textarea').exists()).toBe(false)
      await dialog.findAll('.qtext-mode').find(b=>b.text()==='编辑')!.trigger('click')
      await dialog.get('textarea').setValue('   ')
      const update=dialog.findAll('.mfoot button').find(b=>b.text()==='更新材料')!
      expect(update.attributes('disabled')).toBeDefined()
      expect(materials()).toEqual([original,original+' ','其他材料'])
      await dialog.findAll('.mfoot button').find(b=>b.text()==='取消')!.trigger('click')
      expect(wrapper.find('.modal-qtext').exists()).toBe(false)
      expect(materials()).toEqual([original,original+' ','其他材料'])
      expect(questionData()).toEqual(before)
      expect(state.dirty).toBe(false)
    } finally {wrapper.unmount()}
  })

  it('图库原光标插入、图片粘贴与 Esc 关闭图库后确认仅更新关联题',async()=>{
    const wrapper=mount(Harness,{attachTo:document.body})
    try {
      const before=questionData(),dialog=await open(wrapper)
      const input=dialog.get<HTMLTextAreaElement>('textarea[aria-label="共享材料正文"]')
      await input.setValue('前后')
      input.element.setSelectionRange(1,1)
      await dialog.get('button[aria-label="从图片资源库插入"]').trigger('click')
      await flushPromises()
      expect(ui.tool).toBe('resource')
      expect(wrapper.get('.tool-dialog .res-name').text()).toBe('图表.png')
      const esc=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})
      input.element.dispatchEvent(esc)
      await flushPromises()
      expect(ui.tool).toBeNull();expect(wrapper.find('.modal-qtext').exists()).toBe(true)
      input.element.setSelectionRange(1,1)
      await dialog.get('button[aria-label="从图片资源库插入"]').trigger('click')
      await flushPromises()
      await wrapper.get('.tool-dialog .res-ops button').trigger('click')
      expect(input.element.value).toBe('前![](/v1/files/media)后')
      input.element.setSelectionRange(input.element.value.length,input.element.value.length)
      const file=new File(['png'],'截图.png',{type:'image/png'})
      await input.trigger('paste',{clipboardData:{items:[{kind:'file',type:'image/png',getAsFile:()=>file}]}})
      await flushPromises()
      const edited='前![](/v1/files/media)后![](/v1/files/pasted)'
      expect(input.element.value).toBe(edited)
      expect(materials()).toEqual([original,original+' ','其他材料'])
      await dialog.findAll('.mfoot button').find(b=>b.text()==='更新材料')!.trigger('click')
      await flushPromises()
      expect(materials()).toEqual([edited,edited,'其他材料'])
      expect(questionData()).toEqual(before)
      expect(state.dirty).toBe(true)
      expect(wrapper.find('.modal-qtext').exists()).toBe(false)
    }finally{wrapper.unmount()}
  })

  it('材料组在编辑期间变化，拒绝覆盖其他子题',async()=>{
    const wrapper=mount(Harness,{attachTo:document.body})
    try {
      const dialog=await open(wrapper)
      await dialog.get('textarea').setValue('新材料')
      state.paper!.sheets[0].questions[1].material='已改的材料'
      refreshGroups()
      await dialog.findAll('.mfoot button').find(b=>b.text()==='更新材料')!.trigger('click')
      await flushPromises()
      expect(materials()).toEqual([original,'已改的材料','其他材料'])
      expect(ui.toastText).toContain('材料关联已变化')
      expect(state.dirty).toBe(false)
    }finally{wrapper.unmount()}
  })
})
describe('工作台题目筛选与目录安全',()=>{
  it('匹配题号始终与可见目录一致；无结果时禁止编辑旧题且清空后恢复原焦点',async()=>{
    const wrapper=mount(Harness,{attachTo:document.body})
    try {
      const originalFocus=state.focused
      const before=questionData()
      state.query='其他题'
      await flushPromises()
      expect(wrapper.get('.v2-main-panel .wb-panel-head').text()).toContain('第 3 题')
      expect(wrapper.get('button[aria-label="上一题"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('button[aria-label="下一题"]').attributes('disabled')).toBeDefined()
      expect(state.focused).toBe(originalFocus)
      state.query='绝不匹配的词'
      await flushPromises()
      expect(wrapper.get('.v2-main-panel').text()).toContain('暂无匹配题目')
      expect(wrapper.find('.v2-focused-card').exists()).toBe(false)
      expect(questionData()).toEqual(before)
      expect(state.dirty).toBe(false)
      state.query=''
      await flushPromises()
      expect(wrapper.get('.v2-main-panel .wb-panel-head').text()).toContain('第 1 题')
    }finally{wrapper.unmount()}
  })
  it('材料组首题不匹配时从第一道匹配子题进入，而非绕过筛选',async()=>{
    const wrapper=mount(Harness,{attachTo:document.body})
    try {
      state.query='题干乙'
      await flushPromises()
      await wrapper.get('.v2-group-name').trigger('click')
      expect(wrapper.get('.v2-main-panel .wb-panel-head').text()).toContain('第 2 题')
      expect(wrapper.get('.v2-reading').text()).toContain('共享材料')
      const nav=wrapper.findAll('.v2-group-nav button')
      expect(nav[0].attributes('disabled')).toBeDefined()
      expect(nav[1].attributes('disabled')).toBeUndefined()
      expect(state.dirty).toBe(false)
    }finally{wrapper.unmount()}
  })
})
it('缩窄工作区自动关闭目录，重新变宽恢复；不改变草稿或当前题',async()=>{
  const previousWidth=window.innerWidth
  const setWidth=(width:number)=>{Object.defineProperty(window,'innerWidth',{configurable:true,value:width});window.dispatchEvent(new Event('resize'))}
  setWidth(1440)
  const wrapper=mount(Harness,{attachTo:document.body})
  try{
    const selected=state.focused
    await flushPromises()
    expect(wrapper.get('.v2-focus').classes()).not.toContain('v2-dir-closed')
    setWidth(390);await flushPromises()
    expect(wrapper.get('.v2-focus').classes()).toContain('v2-dir-closed')
    setWidth(1440);await flushPromises()
    expect(wrapper.get('.v2-focus').classes()).not.toContain('v2-dir-closed')
    expect(state.focused).toBe(selected)
    expect(state.dirty).toBe(false)
  }finally{wrapper.unmount();setWidth(previousWidth)}
})
it('显式新建被当前筛选排除的空题时，清除旧筛选并聚焦新增题',async()=>{
  const wrapper=mount(Harness,{attachTo:document.body})
  try{
    state.query='题干乙';await flushPromises()
    const created=addQuestion()
    await flushPromises()
    expect(state.query).toBe('')
    expect(state.focused).toBe(created._uid)
    expect(wrapper.get('.v2-main-panel .wb-panel-head').text()).toContain('第 4 题')
    expect(state.dirty).toBe(true)
  }finally{wrapper.unmount()}
})
