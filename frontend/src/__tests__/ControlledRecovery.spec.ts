import 'fake-indexeddb/auto'
import {beforeEach,afterEach,describe,expect,it,vi} from 'vitest'
import {ControlledStudyRecovery} from '../features/learning/controlled-recovery'
import {beginTrackedStudyWrite,observeStudyGeneration,recoveryWitness,pendingStudyRequests,RECOVERY_ENTITIES,sha256Text,assertStudyRecovery} from '../features/learning/study-recovery'
import {studyOwner} from '../features/learning/study-space'
const {call}=vi.hoisted(()=>({call:vi.fn()}))
vi.mock('../shared/api/server-api',async original=>({...await original<typeof import('../shared/api/server-api')>(),request:call}))
const G1='00000000-0000-4000-8000-000000000001',G2='00000000-0000-4000-8000-000000000002',G3='00000000-0000-4000-8000-000000000003'
let idx=0,generation=G2,head='1',secondPageFail=false
const select=(id='controlled-'+ ++idx)=>{const s={baseUrl:'http://localhost:9998',identifier:id,accountId:id,token:'token-'+id,expiresAt:Date.now()+600000};localStorage.setItem('qbank-server-session',JSON.stringify(s));return s}
const status=()=>({studyFeatures:{scope:'study-v1',controlledRecovery:true,entityFilter:true,schemaVersions:[1],entities:[...RECOVERY_ENTITIES],entityVersions:Object.fromEntries(RECOVERY_ENTITIES.map(e=>[e,[1]])),restoreGeneration:generation,entityHeads:Object.fromEntries(RECOVERY_ENTITIES.map(e=>[e,head]))}})
function file(body:string){return {size:new TextEncoder().encode(body).length,text:async()=>body} as File}
beforeEach(()=>{
  localStorage.clear();generation=G2;head='1';secondPageFail=false
  Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async(_name:string,_opts:unknown,fn:(lock:unknown)=>unknown)=>fn({})}})
  call.mockReset().mockImplementation(async(_session,path:string)=>{
    if(path==='/v1/sync/status')return status()
    if(path==='/v1/web-state')return []
    if(path==='/v1/learning-package')return {format:'qbank-learning-v1',items:[]}
    if(path==='/v1/sync/recovery/receipt')return {status:'generation_changed'}
    if(path.startsWith('/v1/sync/changes?')){
      const q=new URLSearchParams(path.split('?')[1]);const entity=q.get('entity')
      if(secondPageFail&&entity==='pace_result')throw Error('network gone')
      expect(q.get('recoveryHead')).toBe(head);expect(q.get('recoveryGeneration')).toBe(generation);expect(q.get('cursor')).toBe('0')
      return {changes:[{seq:head,entity,gid:'test-'+entity,rev:1,op:'upsert',updatedAt:1,payload:{schemaVersion:1}}],nextCursor:head,headCursor:head,hasMore:false,cursorAhead:false,resetRequired:false,restoreGeneration:generation}
    }
    throw Error(path)
  })
})
afterEach(()=>{Reflect.deleteProperty(navigator,'locks')})
function blocked(){const s=select();observeStudyGeneration(s,{studyFeatures:{restoreGeneration:G1}});observeStudyGeneration(s,status());return s}
async function protectedController(s:ReturnType<typeof select>){
  const c=new ControlledStudyRecovery(s),i=await c.inspectOnly(true);expect(i.oldGeneration).toBe(G1);expect(i.generation).toBe(G2)
  const backup=await c.makeBackup(true);await c.verifyProtection(file(backup.body));return c
}
describe('M7 controlled recovery',()=>{
  it('five streams read from zero only after verified independent backup and final explicit confirmation; second restore pauses anew',async()=>{
    const s=blocked(),c=await protectedController(s),preview=await c.preview()
    expect(preview.flows).toEqual(Object.fromEntries(RECOVERY_ENTITIES.map(e=>[e,1])))
    expect(recoveryWitness(s)?.blocked).toBe(true)
    await expect(c.finish(false)).rejects.toThrow('未明确确认')
    expect(recoveryWitness(s)?.generation).toBe(G1)
    await c.finish(true)
    expect(recoveryWitness(s)).toMatchObject({generation:G2,acceptedHeads:Object.fromEntries(RECOVERY_ENTITIES.map(e=>[e,'1']))})
    expect(recoveryWitness(s)?.blocked).not.toBe(true)
    expect(call.mock.calls.filter(x=>x[1].startsWith('/v1/sync/changes?'))).toHaveLength(10)
    expect(call.mock.calls.some(x=>x[1]==='/v1/sync/push')).toBe(false)
    generation=G3;observeStudyGeneration(s,status());expect(recoveryWitness(s)?.blocked).toBe(true);expect(recoveryWitness(s)?.generation).toBe(G2)
  })
  it('tampered backup, cancellation, account switch and mid-stream failure never release old witness',async()=>{
    const s=blocked(),c=new ControlledStudyRecovery(s)
    await expect(c.inspectOnly(false)).rejects.toThrow('明确授权');await c.inspectOnly(true)
    const b=await c.makeBackup(true);await expect(c.verifyProtection(file(b.body+'x'))).rejects.toThrow('不是本次')
    await expect(c.preview()).rejects.toThrow('保护备份');await c.verifyProtection(file(b.body))
    secondPageFail=true;await expect(c.preview()).rejects.toThrow('network gone');expect(recoveryWitness(s)?.blocked).toBe(true)
    secondPageFail=false;c.cancel();await expect(c.finish(true)).rejects.toThrow('取消')
    const next=await protectedController(s);select();await expect(next.finish(true)).rejects.toThrow('账号已变化')
    expect(recoveryWitness(s)?.blocked).toBe(true)
  })
  it('fixed raw items hash survives lost receipt; preview can inspect but never release or replay',async()=>{
    const s=select();generation=G1;observeStudyGeneration(s,{studyFeatures:{restoreGeneration:G1}})
    const body='{"items": [ {"entity":"calc_session","payload":{"text":"x]y"}} ]}'
    const complete=await beginTrackedStudyWrite(s,'/v1/sync/push',{method:'POST',headers:{'Idempotency-Key':'fixed-key'},body})
    expect(complete).toBeTypeOf('function')
    const p=pendingStudyRequests(s);expect(p).toHaveLength(1);expect(p[0].requestHash).toBe(await sha256Text('[ {"entity":"calc_session","payload":{"text":"x]y"}} ]'))
    expect(Object.values(localStorage).join('')).not.toContain('x]y')
    generation=G2;observeStudyGeneration(s,status())
    const c=new ControlledStudyRecovery(s),i=await c.inspectOnly(true);expect(i.pending).toEqual(p);expect(i.receiptStates[p[0].id]).toBe('generation_changed')
    const b=await c.makeBackup(true);await c.verifyProtection(file(b.body))
    await expect(c.preview()).rejects.toThrow('待发');await expect(assertStudyRecovery(s)).rejects.toThrow('暂缓提交')
    expect(pendingStudyRequests(s)).toEqual(p);expect(call.mock.calls.some(x=>x[1]==='/v1/sync/push')).toBe(false)
    const receipt=call.mock.calls.find(x=>x[1]==='/v1/sync/recovery/receipt');expect(JSON.parse(receipt![2].body)).toMatchObject({generation:G1,key:'fixed-key',requestHash:p[0].requestHash})
  })
  it('changed full-head at final confirmation never adopts preview',async()=>{
    const s=blocked(),c=await protectedController(s);await c.preview();head='2'
    await expect(c.finish(true)).rejects.toThrow();expect(recoveryWitness(s)?.blocked).toBe(true)
  })
})