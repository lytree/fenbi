
import {describe,it,expect,vi} from 'vitest'
import { mount } from '@vue/test-utils'
import { planMaterialLinks } from '../features/editor/editor-material-links'
import { beginEditorJob,updateEditorJob,visibleEditorJobs } from '../features/editor/editor-jobs'
import { WorkbenchCatalog } from '../components/layout/WorkbenchParts'
import { blankQuestion, state } from '../store'
import { EditorHeader, PaperContext } from '../components/editor/EditorV2Header'
import { saveServerSession } from '../shared/api/server-api'

it('retains the text-only Fenbi statistics entry without a logo tile', () => {
  const wrapper=mount(EditorHeader)
  try {
    const brand=wrapper.get('button.v2-brand')
    expect(brand.text()).toBe('Fenbi')
    expect(brand.find('span').exists()).toBe(false)
    expect(brand.attributes('aria-label')).toBeTruthy()
  } finally { wrapper.unmount() }
})

describe('V3 材料关系',()=>{
 it('验证题序连续及其他材料，不改变题干或原关系',()=>{
   const qs=Array.from({length:4},()=>blankQuestion('single'))
   qs[0].material=qs[1].material='共用材料'
   qs[3].material='其他材料'
   const g={start:0,end:1,material:'共用材料'}
   expect(planMaterialLinks(qs,g,new Set([qs[0]._uid,qs[2]._uid])).ok).toBe(false)
   expect(planMaterialLinks(qs,g,new Set(qs.map(q=>q._uid))).why).toContain('其他材料')
   expect(planMaterialLinks(qs,g,new Set([qs[1]._uid,qs[2]._uid]))).toMatchObject({ok:true,add:[2],remove:[0]})
   expect(qs.map(q=>q.material)).toEqual(['共用材料','共用材料','','其他材料'])
 })
})
describe('V3 目录与真实作业',()=>{
 it('菜单、展开箭头及主行打开分别执行，不误打开目录',async()=>{
  const open=vi.fn(),toggle=vi.fn(),menu=vi.fn()
  const wrapper=mount(WorkbenchCatalog,{props:{title:'题库',treeMode:true,rows:[{id:'1',name:'目录',type:'套卷',count:'1',status:'可编辑',action:'编辑',open,menu,tree:{level:0,expanded:true,toggle}}]}})
  await wrapper.get('.wb-tree-toggle').trigger('click')
  expect(toggle).toHaveBeenCalledOnce();expect(open).not.toHaveBeenCalled()
  await wrapper.get('.wb-tree-label').trigger('click')
  expect(open).toHaveBeenCalledOnce()
  await wrapper.get('[aria-label="目录 更多操作"]').trigger('click')
  expect(menu).toHaveBeenCalledOnce();expect(open).toHaveBeenCalledOnce()
  wrapper.unmount()
 })
 it('只显示当前账号观察到的实际操作；失败原因保留',()=>{
   const login=(identifier:string)=>saveServerSession({baseUrl:'https://example.test',identifier,token:'test-session',expiresAt:0})
   login('editor-v3-A')
   const id=beginEditorJob('import','导入','测试范围')
   updateEditorJob(id,'pending','校对')
   expect(visibleEditorJobs().find(j=>j.id===id)).toMatchObject({status:'pending'})
   updateEditorJob(id,'failed','目标版本变化')
   expect(visibleEditorJobs().find(j=>j.id===id)).toMatchObject({detail:'目标版本变化'})
   login('editor-v3-B')
   expect(visibleEditorJobs().some(j=>j.id===id)).toBe(false)
   localStorage.clear()
 })
})

describe('编辑端学习入口',()=>{
 it('从全局标题栏在新标签打开同源学习端，不改变待发布编辑状态',()=>{
   const previous=state.dirty
   state.dirty=true
   const wrapper=mount(EditorHeader)
   try {
     const link=wrapper.get('a.v4-learning-link')
     expect(link.text()).toContain('打开学习端')
     expect(link.attributes('href')).toBe('/client/')
     expect(link.attributes('target')).toBe('_blank')
     expect(link.attributes('rel')).toContain('noopener')
     expect(state.dirty).toBe(true)
   } finally {wrapper.unmount();state.dirty=previous}
 })
})
describe('讲题工作台入口',()=>{
 it('不再显示全局讲题选择器入口，保留学习端',()=>{
   const wrapper=mount(EditorHeader)
   try {
     expect(wrapper.find('a[title="选择试卷或作答记录进入讲题工作台"]').exists()).toBe(false)
     expect(wrapper.get('a[href="/client/"]').attributes('target')).toBe('_blank')
   } finally {wrapper.unmount()}
 })
 it('当前卷入口随工作表切换，未发布新卷禁用且不影响草稿',async()=>{
   const previous={paper:state.paper,sheet:state.sheet,dirty:state.dirty}
   state.paper={id:1,name:'测试套卷',sheets:[{name:'卷一',serverGid:'paper-1',questions:[]},{name:'卷二',serverGid:'paper-2',questions:[]},{name:'新卷',questions:[]}]}
   state.sheet=0;state.dirty=true
   const wrapper=mount(PaperContext,{props:{onBack:vi.fn(),onPreview:vi.fn()}})
   try {
     expect(wrapper.get('a.v4-lecture-link').attributes('href')).toBe('/web/?annotation=1&paperGid=paper-1')
     expect(wrapper.get('a.v4-lecture-link').attributes('target')).toBe('_blank')
     state.sheet=1;await wrapper.vm.$nextTick()
     expect(wrapper.get('a.v4-lecture-link').attributes('href')).toBe('/web/?annotation=1&paperGid=paper-2')
     state.sheet=2;await wrapper.vm.$nextTick()
     expect(wrapper.find('a.v4-lecture-link').exists()).toBe(false)
     expect(wrapper.get('button[title="请先发布当前试卷"]').attributes('disabled')).toBeDefined()
     expect(state.dirty).toBe(true)
   } finally {wrapper.unmount();Object.assign(state,previous)}
 })
})

describe('Apple HIG 公共目录布局',()=>{
 it('稳定标题栏与独立筛选区保留搜索、筛选和主操作的语义',async()=>{
  const query=vi.fn(),filter=vi.fn(),create=vi.fn(),open=vi.fn()
  const wrapper=mount(WorkbenchCatalog,{props:{title:'题库',queryLabel:'搜索套卷',rows:[{id:'1',name:'模拟卷',type:'套卷',count:'1卷',status:'可编辑',action:'编辑',open}],total:4,filters:[{value:'all',label:'全部'},{value:'archived',label:'归档'}],onQuery:query,onFilter:filter},
    slots:{actions:()=> <button class="primary" onClick={create}>新建套卷</button>}})
  try {
   expect(wrapper.get('.wb-catalog-titlebar h1').text()).toBe('题库')
   expect(wrapper.get('.wb-catalog-heading small').text()).toBe('共 4 项')
   expect(wrapper.findAll('th[scope="col"]')).toHaveLength(5)
   expect(wrapper.get('.wb-catalog-filters input').attributes('type')).toBe('search')
   await wrapper.get('.wb-catalog-filters input').setValue('模拟')
   expect(query).toHaveBeenCalledWith('模拟')
   await wrapper.findAll('.wb-view-tabs button')[1].trigger('click')
   expect(filter).toHaveBeenCalledWith('archived')
   await wrapper.get('.wb-catalog-titlebar .primary').trigger('click')
   expect(create).toHaveBeenCalledOnce();expect(open).not.toHaveBeenCalled()
   await wrapper.get('.wb-row-actions .wb-open').trigger('click')
   expect(open).toHaveBeenCalledOnce()
  } finally {wrapper.unmount()}
 })
})

describe('紧凑编辑器图标不改变语义与路由',()=>{
 it('默认顶部主题和服务设置可聚焦，图标明确命名，不替换 Fenbi 品牌动作',()=>{
  const w=mount(EditorHeader)
  try {
    const theme=w.get('button[aria-label="切换主题"]'), settings=w.get('button[aria-label="设置"]')
    for(const b of [theme,settings]) {
      expect(b.attributes('title')).toBe(b.attributes('aria-label'))
      expect(b.classes()).toContain('ed-icon-only')
      expect(b.get('svg').attributes('aria-hidden')).toBe('true')
    }
    expect(w.get('button.v2-brand').text()).toBe('Fenbi')
    expect(w.get('a.v4-learning-link').text()).toContain('打开学习端')
  } finally {w.unmount()}
 })
 it('目录保留原行名、操作名及原生按钮，图标打开与禁用状态不丢失',async()=>{
  const open=vi.fn(),menu=vi.fn(),blocked=vi.fn()
  const w=mount(WorkbenchCatalog,{props:{title:'题库',rows:[
    {id:'1',name:'第一周',type:'套卷',count:'1',status:'可编辑',action:'编辑',open,menu},
    {id:'2',name:'已归档卷',type:'套卷',count:'1',status:'已归档',action:'编辑',open:blocked,disabled:true},
  ]}})
  try {
   const a=w.get('button[aria-label="编辑 第一周"]')
   expect(a.text()).toBe('编辑')
   expect(a.get('svg').attributes('aria-hidden')).toBe('true')
   await a.trigger('click');expect(open).toHaveBeenCalledOnce()
   const more=w.get('button[aria-label="第一周 更多操作"]')
   await more.trigger('click');expect(menu).toHaveBeenCalledOnce();expect(open).toHaveBeenCalledOnce()
   expect(w.get('button[aria-label="编辑 已归档卷"]').attributes('disabled')).toBeDefined()
   expect(blocked).not.toHaveBeenCalled()
  }finally{w.unmount()}
 })
})
