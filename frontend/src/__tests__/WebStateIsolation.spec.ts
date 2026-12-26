import {describe,it,expect,vi} from 'vitest'
const control=vi.hoisted(()=>({current:null as any,call:vi.fn()}))
vi.mock('../shared/api/server-api',()=>({
  normalizeBaseUrl:(s:string)=>s,
  loadServerSession:()=>control.current,
  request:(...args:unknown[])=>control.call(...args)
}))
describe('same-origin state account isolation',()=>{
 it('blocks canceled reload old reads, writes, and late acknowledgement',async()=>{
  vi.useFakeTimers()
  const accountA={baseUrl:'http://127.0.0.1:18800',token:'synthetic-a',identifier:'a',accountId:'a',expiresAt:0}
  const accountB={...accountA,token:'synthetic-b',identifier:'b',accountId:'b'}
  control.current=accountA
  let resolve!:(x:unknown)=>void
  const pending=new Promise(r=>resolve=r)
  control.call.mockImplementation((_id,path,request)=>request?pending:Promise.resolve([{key:'learn:secret',value:'A-only',rev:1}]))
  const state=await import('../shared/api/web-state')
  await state.initWebState(accountA,false)
  expect(state.webState.getItem('secret')).toBe('A-only')
  state.webState.setItem('secret','A draft')
  await Promise.resolve()
  expect(control.call.mock.calls[1][0].accountId).toBe('a')
  control.current=accountB
  expect(state.webState.getItem('secret')).toBeNull()
  expect(state.webState.keys()).toEqual([])
  expect(()=>state.webState.setItem('secret','B value')).toThrow('学习空间已切换')
  expect(()=>state.webState.removeItem('secret')).toThrow('学习空间已切换')
  resolve({rev:2});await Promise.resolve();await Promise.resolve()
  await expect(state.flushWebState()).rejects.toThrow('学习空间已切换')
  expect(control.call.mock.calls.every(x=>x[0].accountId==='a')).toBe(true)
  await expect(state.initWebState(accountB,false)).rejects.toThrow('重新加载')
  vi.clearAllTimers();vi.useRealTimers()
 })
})
