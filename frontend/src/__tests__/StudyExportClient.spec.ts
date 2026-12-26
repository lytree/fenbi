import {describe,it,expect,vi} from 'vitest'
const state=vi.hoisted(()=>({active:true,call:vi.fn()}))
vi.mock('../shared/api/server-api',()=>({request:(...args:unknown[])=>state.call(...args)}))
vi.mock('../features/learning/study-space',()=>({studyOwner:()=>'owner',activeStudyRequest:()=>state.active}))
import {StudyExportClient,makeStudyExportRequest,makeStudyFoldRequest} from '../features/learning/study-export-client'
const row={recordGid:'web-synthetic',recordRev:2,position:0,questionGid:'q',contentRev:1,snapshotFingerprint:'a'.repeat(64)}
const session={accountId:'id',identifier:'synthetic',baseUrl:'http://127.0.0.1:18800',token:'x',expiresAt:0}

describe('M6 export job exact replay and isolation',()=>{
 it('preserves body and idempotency key after a lost confirmation',async()=>{
  state.active=true;state.call.mockReset()
  state.call.mockRejectedValueOnce(new Error('response lost')).mockResolvedValueOnce({jobId:'497ca83e-e799-48e3-9fca-9367b439f811',status:'queued'})
  const c=new StudyExportClient(session),r=makeStudyExportRequest('redo-paper',[row])
  await expect(c.create(r)).rejects.toThrow('response lost');expect(c.pending).toBe(true)
  await expect(c.create(makeStudyExportRequest('review-book',[row]))).rejects.toThrow('尚未确认')
  const job=await c.create(r);expect(job.status).toBe('queued');expect(c.pending).toBe(false)
  expect(state.call.mock.calls[0][2]).toEqual(state.call.mock.calls[1][2])
 })
 it('blocks old account status and does not accept late preflight',async()=>{
  state.call.mockReset();state.active=true
  let resolve!:(x:unknown)=>void
  state.call.mockImplementation(()=>new Promise(r=>{resolve=r}))
  const c=new StudyExportClient(session),r=makeStudyExportRequest('redo-paper',[row])
  const pending=c.preflight(r);state.active=false;resolve({ready:true,issues:[]})
  await expect(pending).rejects.toThrow('学习空间已切换')
  await expect(c.read('497ca83e-e799-48e3-9fca-9367b439f811')).rejects.toThrow('学习空间已切换')
  expect(state.call).toHaveBeenCalledTimes(1);state.active=true
 })
})


describe('M6 fold export uses exact same-origin fixed references',()=>{
 it('does not retry an ambiguous submission under altered word order and uses original key',async()=>{
  state.active=true;state.call.mockReset()
  const c=new StudyExportClient({...session,baseUrl:location.origin})
  const one={source:'legacy' as const,groupGid:'group',contentRev:1,contentHash:'a'.repeat(64),wordId:'word-a'}
  const two={...one,wordId:'word-b'}
  const original=makeStudyFoldRequest([one,two])
  state.call.mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce({jobId:'497ca83e-e799-48e3-9fca-9367b439f811',status:'queued'})
  await expect(c.create(original)).rejects.toThrow('lost')
  await expect(c.create(makeStudyFoldRequest([two,one]))).rejects.toThrow('尚未确认')
  await c.create(original)
  expect(state.call.mock.calls[0][2]).toEqual(state.call.mock.calls[1][2])
  expect(JSON.parse(state.call.mock.calls[0][2].body).templateVersion).toBe('study-fold-v1')
 })
 it('does not submit to a different origin',async()=>{
  state.active=true;state.call.mockReset()
  const c=new StudyExportClient({...session,baseUrl:'https://elsewhere.invalid'})
  const r=makeStudyFoldRequest([{source:'workspace',groupGid:'group',contentRev:1,contentHash:'b'.repeat(64),wordId:'word-a'}])
  await expect(c.preflight(r)).rejects.toThrow('当前学习空间')
  await expect(c.create(r)).rejects.toThrow('当前学习空间')
  expect(state.call).not.toHaveBeenCalled()
 })
})
