import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {flushPromises,mount,type VueWrapper} from '@vue/test-utils'
import {sha256Hex} from '@fenbi/contracts/offline'
import VisualMeshReview from '../components/learning/VisualMeshReview'
import type {LearningAnswer,LearningRecord} from '../features/learning/learning-model'
import {visualMeshQuestionFingerprint} from '../features/learning/visual-mesh-review'
const api=vi.hoisted(()=>({request:vi.fn(),loadServerSession:vi.fn(()=>({baseUrl:'http://test.local',accountId:'synthetic',token:'qa'}))}))
vi.mock('../shared/api/server-api',()=>api)
const answer:LearningAnswer={gid:'q',position:0,no:1,type:'single',subject:'',stem:'原始题',material:'',options:[{key:'A',text:'甲'}],answer:'A',analysis:'解析',knowledge:'',note:'',userAnswer:'A',correct:true,partial:false,pending:false,pendingReview:false,reviewStatus:'graded',earned:2,full:2,rev:1,gradingSource:'server_auto',gradingVersion:'v1',gradedAt:30,comment:'',rubric:[],hasSnapshot:true,snapshotFingerprint:'',snapshotSourceQuestionRev:3}
answer.snapshotFingerprint=visualMeshQuestionFingerprint(answer)!
const record:LearningRecord={gid:'r',clientSessionId:'s',paperGid:'p',paperName:'synthetic',name:'synthetic',mode:'exam',status:'done',scope:'paper',gradingStatus:'complete',gradingSource:'server_auto',gradingVersion:'v1',gradedAt:30,startedAt:1,submittedAt:30,durationSec:2,score:2,fullScore:2,correctRate:1,rev:1,updatedAt:30,contentFingerprint:'',answers:[answer]}
const meshJson=JSON.stringify({vertices:[[0,0,0],[2,0,0],[0,1,0],[0,0,1]],triangles:[[0,1,2],[0,2,3]]})
const meshHash=sha256Hex(meshJson)
const sceneJson=JSON.stringify({schemaVersion:1,kind:'static-mesh',sceneId:'mesh',questionGid:'q',questionRev:3,sceneRev:2,assetHashes:[],meshJson,meshHash,humanReview:{meshHash,reviewedAt:10,note:'reviewed'}})
const valid={schemaVersion:1,kind:'static-mesh',recordGid:'r',questionGid:'q',position:0,questionRev:3,questionFingerprint:answer.snapshotFingerprint,sceneRevision:2,publishedAt:20,recordSubmittedAt:30,snapshotFrozenAt:15,snapshotSchemaVersion:1,snapshotHash:sha256Hex(sceneJson),sceneJson,answerEditable:false}
describe('actual reviewed mesh component',()=>{
 let w:VueWrapper|null=null
 const proto=HTMLDialogElement.prototype,priorShow=proto.showModal,priorClose=proto.close
 beforeEach(()=>{proto.showModal=function(){this.setAttribute('open','')};proto.close=function(){this.removeAttribute('open')};api.request.mockReset()})
 afterEach(()=>{w?.unmount();w=null;proto.showModal=priorShow;proto.close=priorClose})
 async function setup(r=record,a=answer){w=mount(VisualMeshReview,{attachTo:document.body,props:{record:r,answer:a,currentPosition:0}});await flushPromises();return w}
 async function click(label:string){await w!.findAll('button').find(b=>b.text()===label)!.trigger('click');await flushPromises()}
 it('default, active, stale content or missing snapshot never expose tool',async()=>{
  api.request.mockResolvedValueOnce({enabled:true,schemaVersion:1,kinds:['cube-net']});await setup()
  expect(w!.find('button').exists()).toBe(false);w!.unmount()
  for(const [r,a] of [[{...record,status:'draft'},answer],[record,{...answer,stem:'current replacement'}],[record,{...answer,hasSnapshot:false}]] as const){
   api.request.mockClear();await setup(r,a);expect(w!.find('button').exists()).toBe(false);expect(api.request).not.toHaveBeenCalled();w!.unmount()
  }
 })
 it('图推解析按当前题目快照加载关联的 3D 网格',async()=>{
  const graphical={...answer,subject:'行测·图形推理'}
  graphical.snapshotFingerprint=visualMeshQuestionFingerprint(graphical)!
  api.request.mockResolvedValueOnce({enabled:true,schemaVersion:1,kinds:['static-mesh']})
   .mockResolvedValueOnce({...valid,questionFingerprint:graphical.snapshotFingerprint})
  await setup({...record,answers:[graphical]},graphical)
  await click('3D 模型解析 · 网格')
  expect(w!.find('svg').exists()).toBe(true)
 })
 it('valid reviewed scene permits read-only rotation, orthographic view and reset without further requests',async()=>{
  api.request.mockResolvedValueOnce({enabled:true,schemaVersion:1,kinds:['static-mesh']}).mockResolvedValueOnce(valid)
  const before=JSON.stringify(record);await setup();await click('空间网格复盘')
  const svg=()=>w!.get('svg').html()
  expect(w!.text()).toContain('未能证明闭合凸外壳');expect(w!.findAll('button').some(b=>b.text()==='实体消隐')).toBe(false)
  const initial=svg();await click('主视图');expect(svg()).not.toBe(initial)
  await click('俯视图');await click('左视图');await click('旋转')
  await w!.get('input[aria-label="水平视角"]').setValue(80);expect(svg()).not.toBe(initial)
  await click('复位');expect(svg()).toBe(initial)
  await w!.get('dialog').trigger('cancel');expect(w!.find('svg').exists()).toBe(false)
  expect(api.request.mock.calls.map(c=>c[1])).toEqual(['/v1/visual-scene-review/status','/v1/records/r/questions/q/visual-scene/static-mesh'])
  expect(JSON.stringify(record)).toBe(before)
 })
 it('offers optional opaque convex projections only for a certified closed historical mesh',async()=>{
  const closedJson=JSON.stringify({vertices:[[0,0,0],[2,0,0],[2,3,0],[0,3,0],[0,0,4],[2,0,4],[2,3,4],[0,3,4]],triangles:[[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]})
  const closedHash=sha256Hex(closedJson)
  const closedScene=JSON.stringify({...JSON.parse(sceneJson),meshJson:closedJson,meshHash:closedHash,humanReview:{meshHash:closedHash,reviewedAt:10,note:'reviewed'}})
  api.request.mockResolvedValueOnce({enabled:true,schemaVersion:1,kinds:['static-mesh']}).mockResolvedValueOnce({...valid,sceneJson:closedScene,snapshotHash:sha256Hex(closedScene)})
  const before=JSON.stringify(record);await setup();await click('空间网格复盘')
  expect(w!.get('svg').attributes('aria-label')).toBe('历史网格线框')
  expect(w!.findAll('svg polygon')).toHaveLength(12)
  await click('实体消隐')
  expect(w!.get('svg').attributes('aria-label')).toBe('历史凸实体消隐视图')
  expect(w!.findAll('svg polygon')).toHaveLength(3)
  for(const label of ['主视图','俯视图','左视图']){
   await click(label);expect(w!.findAll('svg polygon')).toHaveLength(1)
   expect(w!.get('svg polygon').attributes('points')!.split(' ')).toHaveLength(4)
  }
  await click('线框');expect(w!.findAll('svg polygon')).toHaveLength(12)
  await click('实体消隐');await click('复位');expect(w!.findAll('svg polygon')).toHaveLength(3)
  await click('关闭');expect(w!.find('svg').exists()).toBe(false)
  expect(api.request).toHaveBeenCalledTimes(2);expect(JSON.stringify(record)).toBe(before)
 })
 it('shows certified concave orthogonal U prism with depth order and no new read or write',async()=>{
  const ring=[[0,0],[4,0],[4,4],[3,4],[3,1],[1,1],[1,4],[0,4]]
  const cap=[[0,1,4],[1,2,3],[1,3,4],[0,4,5],[0,5,7],[5,6,7]]
  const triangles=[...cap.map(([a,b,c])=>[a,c,b]),...cap.map(f=>f.map(i=>i!+8))]
  for(let i=0;i<8;i++){const j=(i+1)%8;triangles.push([i,j,j+8],[i,j+8,i+8])}
  const prismJson=JSON.stringify({vertices:[0,2].flatMap(z=>ring.map(([x,y])=>[x,y,z])),triangles})
  const prismHash=sha256Hex(prismJson),prismScene=JSON.stringify({...JSON.parse(sceneJson),meshJson:prismJson,meshHash:prismHash,humanReview:{meshHash:prismHash,reviewedAt:10,note:'reviewed'}})
  api.request.mockResolvedValueOnce({enabled:true,schemaVersion:1,kinds:['static-mesh']}).mockResolvedValueOnce({...valid,sceneJson:prismScene,snapshotHash:sha256Hex(prismScene)})
  const before=JSON.stringify(record);await setup();await click('空间网格复盘')
  expect(w!.findAll('svg polygon')).toHaveLength(28)
  expect(w!.text()).toContain('闭合凹正交柱几何核对')
  await click('实体消隐');expect(w!.get('svg').attributes('aria-label')).toBe('历史凹正交柱实体消隐视图')
  await click('主视图')
  expect(w!.findAll('svg polygon')).toHaveLength(1)
  expect(w!.get('svg polygon').attributes('points')!.split(' ')).toHaveLength(8)
  await click('左视图');expect(w!.findAll('svg polygon')).toHaveLength(2)
  await click('俯视图');expect(w!.findAll('svg polygon')).toHaveLength(3)
  await click('复位');const initial=w!.get('svg').html()
  await w!.get('input[aria-label="水平视角"]').setValue(70);expect(w!.get('svg').html()).not.toBe(initial)
  await click('复位');expect(w!.get('svg').html()).toBe(initial)
  await click('线框');expect(w!.findAll('svg polygon')).toHaveLength(28)
  await click('关闭');expect(api.request).toHaveBeenCalledTimes(2);expect(JSON.stringify(record)).toBe(before)
 })
 it('shows a verified diagonal-edged concave straight prism and retains fail-closed wireframe for an unsafe ring',async()=>{
  const cap=[[0,1,4],[1,2,3],[1,3,4],[0,4,5],[0,5,7],[5,6,7]]
  const triangles=[...cap.map(([a,b,c])=>[a,c,b]),...cap.map(f=>f.map(i=>i!+8))]
  for(let i=0;i<8;i++){const j=(i+1)%8;triangles.push([i,j,j+8],[i,j+8,i+8])}
  function scene(ring:number[][]){
   const json=JSON.stringify({vertices:[0,2].flatMap(z=>ring.map(([x,y])=>[x,y,z])),triangles})
   const hash=sha256Hex(json),raw=JSON.stringify({...JSON.parse(sceneJson),meshJson:json,meshHash:hash,humanReview:{meshHash:hash,reviewedAt:10,note:'reviewed'}})
   return {...valid,sceneJson:raw,snapshotHash:sha256Hex(raw)}
  }
  const ring=[[0,0],[4,0],[4,4],[3,4],[3,1],[1,1],[1,4],[0,4]].map(([x,y])=>[x!+y!*.75,y!+x!*.5])
  const before=JSON.stringify(record)
  api.request.mockResolvedValueOnce({enabled:true,schemaVersion:1,kinds:['static-mesh']}).mockResolvedValueOnce(scene(ring))
  await setup();await click('空间网格复盘')
  expect(w!.get('svg').attributes('aria-label')).toBe('历史网格线框')
  expect(w!.findAll('svg polygon')).toHaveLength(28)
  expect(w!.text()).toContain('闭合非正交凹直柱几何核对')
  await click('实体消隐');expect(w!.get('svg').attributes('aria-label')).toBe('历史非正交凹直柱实体消隐视图')
  await click('主视图')
  expect(w!.findAll('svg polygon')).toHaveLength(1)
  expect(w!.get('svg polygon').attributes('points')!.split(' ')).toHaveLength(8)
  for(const label of ['俯视图','左视图','旋转']){
   await click(label)
   expect(w!.get('svg').attributes('aria-label')).toBe('历史非正交凹直柱实体消隐视图')
   expect(w!.findAll('svg polygon').length).toBeLessThan(28)
  }
  await click('复位');await click('线框');expect(w!.findAll('svg polygon')).toHaveLength(28)
  await click('关闭')
  expect(api.request.mock.calls.map(c=>c[1])).toEqual(['/v1/visual-scene-review/status','/v1/records/r/questions/q/visual-scene/static-mesh'])
  expect(JSON.stringify(record)).toBe(before);w!.unmount()
  api.request.mockClear()
  api.request.mockResolvedValueOnce({enabled:true,schemaVersion:1,kinds:['static-mesh']}).mockResolvedValueOnce(scene([[0,0],[4,0],[4,4],[1.00000001,3.5],[3,1],[1,1],[1,4],[0,4]]))
  await setup();await click('空间网格复盘')
  expect(w!.get('svg').attributes('aria-label')).toBe('历史网格线框')
  expect(w!.findAll('button').some(b=>b.text()==='实体消隐')).toBe(false)
  expect(w!.findAll('svg polygon')).toHaveLength(28)
  expect(api.request).toHaveBeenCalledTimes(2);expect(JSON.stringify(record)).toBe(before)
 })
 it('corrupt/late/wrong record receipt falls back, never displays geometry',async()=>{
  for(const bad of [{...valid,snapshotHash:'a'.repeat(64)},{...valid,snapshotFrozenAt:31},{...valid,recordGid:'other'},{...valid,answerEditable:true}]){
   api.request.mockResolvedValueOnce({enabled:true,schemaVersion:1,kinds:['static-mesh']}).mockResolvedValueOnce(bad)
   await setup();await click('空间网格复盘');expect(w!.find('svg').exists()).toBe(false);expect(w!.text()).toContain('普通解析');w!.unmount()
  }
 })
})
