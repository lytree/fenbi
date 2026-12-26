import {describe,it,expect,vi,beforeEach,afterEach} from 'vitest'
import {mount,flushPromises,type VueWrapper} from '@vue/test-utils'
const state=vi.hoisted(()=>({call:vi.fn(),session:{accountId:'a',identifier:'synthetic',baseUrl:'http://127.0.0.1:18800',token:'x',expiresAt:0}}))
vi.mock('../shared/api/server-api',()=>({request:(...args:unknown[])=>state.call(...args),loadServerSession:()=>state.session}))
vi.mock('../features/learning/study-space',()=>({studyOwner:()=>'owner',activeStudyRequest:()=>true}))
vi.mock('../features/learning/study-recovery',()=>({assertStudyRecovery:async()=>{}}))
import StudyExportPanel from '../components/learning/StudyExportPanel'
const refs=[{recordGid:'r',recordRev:2,position:0,questionGid:'q',contentRev:1,snapshotFingerprint:'a'.repeat(64)}]
let w:VueWrapper<any>
async function click(label:string){await w.findAll('button').find(x=>x.text().trim()===label)!.trigger('click');await flushPromises()}
beforeEach(()=>{state.call.mockReset()})
afterEach(()=>w?.unmount())
describe('A14 export panel actual close and adjustment',()=>{
 it.each([[503,'RENDERER_UNAVAILABLE'],[429,'QUEUE_LIMIT']])('explicit non-acceptance unlocks template and close %s %s',async(status,code)=>{
  state.call.mockResolvedValueOnce({ready:true,issues:[],itemCount:1}).mockRejectedValueOnce(Object.assign(Error(String(code)),{status,code}))
  w=mount(StudyExportPanel,{props:{enabled:true,refs}})
  await click('预检选材');await click('生成 PDF')
  expect(w.get('select').attributes('disabled')).toBeUndefined()
  expect(w.text()).not.toContain('请求尚未确认')
  await w.get('select').setValue('review-book')
  await click('关闭');expect(w.emitted('close')).toHaveLength(1)
 })
 it('transport loss stays fixed and closing cannot abandon original body',async()=>{
  state.call.mockResolvedValueOnce({ready:true,issues:[],itemCount:1}).mockRejectedValueOnce(Error('response lost'))
   .mockResolvedValueOnce({jobId:'497ca83e-e799-48e3-9fca-9367b439f811',status:'failed'})
  w=mount(StudyExportPanel,{props:{enabled:true,refs}})
  await click('预检选材');await click('生成 PDF')
  expect(w.get('select').attributes('disabled')).toBeDefined()
  await click('关闭');expect(w.emitted('close')).toBeUndefined()
  await click('重试原请求')
  expect(state.call.mock.calls[1][2]).toEqual(state.call.mock.calls[2][2])
  await click('关闭');expect(w.emitted('close')).toHaveLength(1)
 })
})
