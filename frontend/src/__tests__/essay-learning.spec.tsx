import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {flushPromises,mount} from '@vue/test-utils'
import * as server from '../shared/api/server-api'
import {essayCapability,supportsEssay} from '../features/learning/essay-client'
import EssayAttemptPreview from '../components/editor/EssayAttemptPreview'
const session={baseUrl:'https://example.test',identifier:'qa',accountId:'qa',token:'synthetic',expiresAt:0}
const cap={schemaVersion:1,scope:'essay-training-v1',enabled:true,serverAuthority:true,practice:true,simulation:true,privatePages:true,study:true,grading:true,recitation:true,statistics:true,studyAi:false}
beforeEach(()=>vi.spyOn(server,'loadServerSession').mockReturnValue(session))
afterEach(()=>vi.restoreAllMocks())
it('fails closed on unknown, disabled or incomplete capability',async()=>{
 expect(supportsEssay(cap)).toBe(true)
 expect(supportsEssay({...cap,enabled:false})).toBe(false)
 expect(supportsEssay({...cap,schemaVersion:2})).toBe(false)
 expect(supportsEssay({...cap,grading:false})).toBe(false)
 const call=vi.spyOn(server,'request').mockRejectedValueOnce(new server.ServerRequestError('missing',404)).mockResolvedValueOnce({...cap,simulation:false}).mockResolvedValueOnce(cap)
 expect(await essayCapability(session)).toBeNull()
 expect(await essayCapability(session)).toBeNull()
 expect(await essayCapability(session)).toEqual(cap)
 expect(call.mock.calls.every(c=>c[1]==='/v1/client/essay-capabilities')).toBe(true)
})
it('uses client path and does not silently overwrite newer cross-device draft',async()=>{
 const remote={attempt:{recordGid:'r',revision:1,mode:'practice',state:'active',deadlineAt:0,serverNow:10000,canReceive:true,submitted:false},
  questions:[{questionGid:'q1',position:0,stem:'Public stem',material:'Public material',kind:'summary',minWords:0,maxWords:300,fullCentipoints:2000}],
  drafts:[{questionGid:'q1',text:'base',revision:1,receivedAt:10000}]}
 const call=vi.spyOn(server,'request').mockImplementation(async(_,path,init)=>{
  expect(path).toBe('/v1/client/essay-attempts/r/drafts');expect(init?.method).not.toBe('PUT');return structuredClone(remote)
 })
 const w=mount(EssayAttemptPreview,{props:{recordGid:'r',access:'client'}});await flushPromises()
 await w.get('textarea').setValue('unsaved local')
 remote.drafts=[{questionGid:'q1',text:'server updated',revision:2,receivedAt:10001}]
 await new Promise(r=>setTimeout(r,2200));await flushPromises()
 expect(w.text()).toContain('另一端已更新文字');expect(w.text()).toContain('server updated');expect((w.get('textarea').element as HTMLTextAreaElement).value).toBe('unsaved local')
 expect(w.findAll('button').find(b=>b.text()==='保存文字')?.attributes('disabled')).toBeDefined()
 expect(call.mock.calls.filter(c=>c[2]?.method==='PUT')).toHaveLength(0);w.unmount()
},10000)
