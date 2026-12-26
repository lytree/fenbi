import {describe,it,expect,vi,beforeEach,afterEach} from 'vitest'
const control=vi.hoisted(()=>({current:null as any,call:vi.fn()}))
vi.mock('../shared/api/server-api',()=>({
  normalizeBaseUrl:(s:string)=>s,
  loadServerSession:()=>control.current,
  request:(...args:unknown[])=>control.call(...args)
}))
const G1='00000000-0000-4000-8000-000000000001',G2='00000000-0000-4000-8000-000000000002'
let idx=0
function session(){const s={baseUrl:'http://127.0.0.1:18800',token:'token'+ ++idx,identifier:'qa'+idx,accountId:'qa'+idx,expiresAt:Date.now()+60000};control.current=s;localStorage.setItem('qbank-server-session',JSON.stringify(s));return s}
beforeEach(()=>{vi.resetModules();vi.useFakeTimers();localStorage.clear();control.call.mockReset()})
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers()})
describe('A01/A06 restoration and isolated web-state keys',()=>{
  it('G1 -> G2 prevents draft/background/ordinary submission writes; protection is independent of flush',async()=>{
    const s=session();control.call.mockResolvedValue([{key:'learn:exam:web:test',value:'old',rev:1}])
    const state=await import('../shared/api/web-state'),recovery=await import('../features/learning/study-recovery')
    await state.initWebState(s,false)
    recovery.observeStudyGeneration(s,{studyFeatures:{restoreGeneration:G1}})
    recovery.observeStudyGeneration(s,{studyFeatures:{restoreGeneration:G2}})
    state.webState.setItem('exam:web:test','new but unconfirmed')
    await expect(state.flushWebState('exam:web:test')).rejects.toThrow('暂缓提交')
    window.dispatchEvent(new Event('online'));await vi.advanceTimersByTimeAsync(31000)
    await expect(recovery.beginTrackedStudyWrite(s,'/v1/sync/push',{method:'POST',headers:{'Idempotency-Key':'submit'},body:JSON.stringify({items:[{entity:'record',gid:'record',payload:{answer:1}}]})})).rejects.toThrow('暂缓提交')
    expect(control.call.mock.calls.filter(x=>x[2]?.method==='POST')).toHaveLength(0)
    expect(state.recoveryWebStateSnapshot(s).dirty[0]).toMatchObject({value:'new but unconfirmed',rev:1,baseValue:'old'})
    expect(state.webState.getItem('exam:web:test')).toBe('new but unconfirmed')
  })
  it('A06 first key conflict preserves local, baseline and remote; next independent key confirmed and conflict never retried',async()=>{
    const s=session(),sent:string[]=[]
    control.call.mockImplementation(async(_id,path,init)=>{
      if(path==='/v1/web-state'&&!init)return [{key:'learn:exam:web:test',value:'old',rev:1}]
      if(path.startsWith('/v1/web-state?key='))return [{key:'learn:exam:web:test',value:'remote',rev:2}]
      const data=JSON.parse(init.body);sent.push(data.key)
      if(data.key==='learn:exam:web:test')throw Object.assign(Error('conflict'),{status:409})
      return {rev:1}
    })
    const state=await import('../shared/api/web-state');await state.initWebState(s,false)
    state.webState.setItem('exam:web:test','local')
    await expect(state.flushWebState('exam:web:test')).rejects.toThrow('该键已冲突')
    state.webState.setItem('exam:another','second')
    await expect(state.flushWebState('exam:another')).resolves.toBeUndefined()
    expect(state.getWebStateConflict('exam:web:test')).toMatchObject({local:{value:'local',rev:1,baseValue:'old'},remote:{value:'remote',rev:2}})
    expect(state.webState.getItem('exam:web:test')).toBe('local')
    expect(sent).toEqual(['learn:exam:web:test','learn:exam:another'])
    window.dispatchEvent(new Event('online'));await vi.advanceTimersByTimeAsync(31000)
    expect(sent).toEqual(['learn:exam:web:test','learn:exam:another'])
    expect(state.recoveryWebStatePending(s)).toBe(1)
  })
})