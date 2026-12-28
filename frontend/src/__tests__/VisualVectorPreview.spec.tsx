import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {flushPromises,mount,type VueWrapper} from '@vue/test-utils'
import VisualVectorPreview from '../components/editor/VisualVectorPreview'
const api=vi.hoisted(()=>({request:vi.fn(),loadServerSession:vi.fn(()=>({baseUrl:'http://test.local',token:'qa'}))}))
vi.mock('../shared/api/server-api',()=>api)
describe('G2 实际编辑题目预检组件',()=>{
 let w:VueWrapper|null=null
 const proto=HTMLDialogElement.prototype
 const priorShow=proto.showModal,priorClose=proto.close
 beforeEach(()=>{proto.showModal=function(){this.setAttribute('open','')};proto.close=function(){this.removeAttribute('open')}})
 afterEach(()=>{w?.unmount();w=null;vi.clearAllMocks();proto.showModal=priorShow;proto.close=priorClose;window.history.replaceState({},'','/')})
 it('不显式启用时不显示；有未保存题面变化时拒绝预检',()=>{
   w=mount(VisualVectorPreview,{props:{questionGid:'q1',dirty:false}})
   expect(w.find('button').exists()).toBe(false)
   w.unmount()
   window.history.replaceState({},'','/?visualScenePreview=1')
   w=mount(VisualVectorPreview,{props:{questionGid:'q1',dirty:true}})
   expect(w.get('button').attributes('disabled')).toBeDefined()
   expect(api.request).not.toHaveBeenCalled()
 })
 it('真实题面版本绑定、手工添加图元与步骤、前后对照，仅只读预检，关闭即丢草稿',async()=>{
   window.history.replaceState({},'','/?visualScenePreview=1')
   api.request.mockResolvedValueOnce({questionGid:'q1',questionRev:7,previewOnly:true})
   api.request.mockResolvedValueOnce({questionRev:7,valid:true,previewOnly:true,readyToPublish:false,issues:[]})
   w=mount(VisualVectorPreview,{attachTo:document.body,props:{questionGid:'q1',dirty:false}})
   const click=async(label:string)=>{await w!.findAll('button').find(b=>b.text()===label)!.trigger('click');await flushPromises()}
   await click('矢量预检')
   expect(api.request.mock.calls[0]![1]).toBe('/v1/editor/questions/q1/scene/preview-info')
   expect(JSON.parse(w.get('textarea').element.value).questionRev).toBe(7)
   await click('＋线');expect(w.findAll('svg polyline')).toHaveLength(1)
   await click('＋镜像步骤');await click('下一帧')
   expect(w.findAll('svg polyline')).toHaveLength(2)
   await click('服务端只读预检')
   expect(api.request.mock.calls[1]![1]).toBe('/v1/editor/questions/q1/scene/validate')
   expect(JSON.parse(api.request.mock.calls[1]![2].body).sceneRev).toBe(1)
   expect(w.text()).toContain('只读预检通过')
   await click('关闭');expect(w.find('textarea').exists()).toBe(false)
   expect(api.request).toHaveBeenCalledTimes(2)
 })
})
