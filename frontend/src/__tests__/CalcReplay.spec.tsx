import 'fake-indexeddb/auto'
import {afterEach,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest'
import {flushPromises,mount,type VueWrapper} from '@vue/test-utils'
import type {ServerSession} from '../shared/api/server-api'
import type {StudyRow} from '../features/learning/study-db'
import {closeOfflineDatabase,deleteOfflineDatabase,openOfflineDb} from '../features/learning/offline-db'
import {studyOwner} from '../features/learning/study-space'
import {replayStats,replayState,reviewedRoots,createReplayBatches,replayQuestion,replayResult,previewLegacyCalc} from '../features/learning/calc-replay-web'
import {judge} from '../features/exam/calc'
import type {CalcSessionPayload,StudyItem} from '../features/learning/study-contract'
import {studyUuid} from '../features/learning/study-contract'
import vectors from '../../../tools/contracts/study-replay-vectors.json'
import LearningCalc from '../components/learning/LearningCalc'
import {pendingCalcCount,pendingCalcRun,dropCalcRun,pendingCalcDeletions,dropCalcDeletion} from '../features/learning/calc-pending-memory'
import {recoveryLocalPending} from '../features/learning/study-recovery'
const {request,load}=vi.hoisted(()=>({request:vi.fn(),load:vi.fn()}))
vi.mock('../shared/api/server-api',async orig=>({...await orig<typeof import('../shared/api/server-api')>(),request,loadServerSession:load}))
vi.mock('../shared/api/web-state',async orig=>({...await orig<typeof import('../shared/api/web-state')>(),backendStorage:()=>true}))
let rows:StudyRow[],session:ServerSession,wrapper:VueWrapper<any>|undefined
const cap={studyFeatures:{scope:'study-v1',schemaVersions:[1],entities:['calc_session','study_plan'],entityFilter:true,entityVersions:{calc_session:[1],study_plan:[1]},calcReplay:true}}
const frozen=(correct:boolean,durationMs:number,targetMs:number|null=5000):StudyItem=>({
  itemId:studyUuid(),prompt:'37 + 58 =',parameters:{correctValue:95,decimals:0,percentInput:false,tolerance:{kind:'exact'},targets:{pass:5,good:4,excellent:3},correctAnswer:'95'},
  input:correct?'95':'94',correct,durationMs,targetMs,originItemId:null})
function row(items:StudyItem[],sourceGid:string|null=null,finishedAt=Date.now()):StudyRow{
  const gid=studyUuid()
  return {id:gid,gid,owner:studyOwner(session),rev:1,updatedAt:finishedAt,state:'synced',
    payload:{schemaVersion:1,finishedAt,kind:'two-digit-add-sub',mode:sourceGid?'replay':'fast',ruleVersion:'calc-v1',sourceGid,items}}
}
function open(){
  wrapper=mount(LearningCalc)
  return wrapper
}
async function click(w:VueWrapper<any>,label:string){
  const b=w.findAll('button').find(b=>b.text().trim()===label)
  expect(b,label).toBeTruthy()
  await b!.trigger('click');await flushPromises()
}
beforeAll(()=>Object.defineProperty(HTMLCanvasElement.prototype,'getContext',{configurable:true,value:()=>null}))
beforeEach(async()=>{
  await deleteOfflineDatabase();localStorage.clear()
  session={baseUrl:'http://study.test',identifier:'student',accountId:'account-a',token:'test',expiresAt:Date.now()+3600000}
  localStorage.setItem('qbank-server-session',JSON.stringify(session));load.mockReturnValue(session)
  rows=[row([frozen(true,4999),frozen(true,5000),frozen(false,5001),frozen(true,5001)],null,Date.now()-2000),row([frozen(false,1000)],null,Date.now()-1000)]
  request.mockReset().mockImplementation((_s,path,init)=>{
    if(path==='/v1/sync/status')return Promise.resolve(cap)
    if(path==='/v1/study/calculations')return Promise.resolve(rows)
    if(path==='/v1/sync/push'){
      const data=JSON.parse(init.body).items[0]
      if(!rows.some(r=>r.gid===data.gid))rows.push({...row(data.payload.items,data.payload.sourceGid),gid:data.gid,payload:data.payload})
      return Promise.resolve({results:[{index:0,status:'applied',rev:1}]})
    }
    throw Error(path)
  })
})
afterEach(async()=>{wrapper?.unmount();wrapper=undefined;const owner=studyOwner(session),run=pendingCalcRun(owner);if(run)dropCalcRun(owner,run);pendingCalcDeletions(owner).forEach(dropCalcDeletion);vi.restoreAllMocks();await closeOfflineDatabase();localStorage.clear()})
describe('M3 calculation review contract and flow',()=>{
  it('threshold / skip / ungraded vectors use shared implementation',()=>{
    for(const test of vectors.cases)expect(replayStats(test.items)).toEqual(test.expected)
    for(const test of vectors.reviewStates)expect(replayState(test)).toBe(test.expected)
  })
  it('groups by root, keeps original params and target including null, and recalculates after deletion',()=>{
    const roots=reviewedRoots(rows)
    expect(roots).toHaveLength(3)
    const selected=new Set(roots.map(r=>r.rootKey))
    const batches=createReplayBatches(rows,selected)
    expect(batches.map(b=>b.items.length)).toEqual([2,1])
    const original=batches[0].items[0]
    const q=replayQuestion(original,batches[0].kind)
    expect(q.id).not.toBe(original.itemId);expect(q.display).toBe(original.prompt)
    expect(judge('95',q)).toBe(true)
    const frozenResult=replayResult(original,q.id,'95',true,2)
    expect(frozenResult).toMatchObject({originItemId:original.itemId,itemId:q.id,parameters:original.parameters,targetMs:original.targetMs})
    const noTarget={...original,targetMs:null}
    expect(replayResult(noTarget,q.id,'',false,100)).toMatchObject({input:null,correct:null,targetMs:null})
    const root=rows[0],child=row([frozenResult],root.gid,Date.now()+1000)
    expect(reviewedRoots([...rows,child]).find(x=>x.rootItem.itemId===original.itemId)?.state).toBe('met')
    expect(reviewedRoots([...rows,child]).find(x=>x.rootItem.itemId===original.itemId)?.attempts).toBe(2)
    expect(reviewedRoots(rows).find(x=>x.rootItem.itemId===original.itemId)?.state).toBe('pending')
    expect(reviewedRoots([rows[1],child]).some(x=>x.rootGid===root.gid)).toBe(false)
  })
  it('frozen percent/tolerance parameters are reused instead of inferred from displayed text',()=>{
    const original=frozen(false,1000,1234)
    original.parameters={correctValue:0.25,decimals:3,percentInput:true,tolerance:{kind:'percent',ratio:0.01},targets:null}
    const q=replayQuestion(original,'custom-standard')
    expect(judge('25.1',q)).toBe(true)
    expect(judge('30',q)).toBe(false)
    expect(replayResult(original,q.id,'25.1',true,1234)).toMatchObject({parameters:original.parameters,targetMs:1234})
  })
  it('real component cross-root selection sends two distinct replay sessions with stable roots and no random prompts',async()=>{
    const w=open();await click(w,'历史记录');await click(w,'错题与超时复盘')
    expect(w.findAll('[data-replay-root]')).toHaveLength(3)
    await click(w,'全选本筛选')
    expect(w.text()).toContain('已选 3 题 · 2 个来源批次')
    await click(w,'开始原题重练')
    expect(w.get('.lc-practice-head').text()).toContain('原题重练 1/2')
    expect(w.get('.lc-prompt').text()).toBe('37 + 58 =')
    for(let i=0;i<2;i++){
      await click(w,'9');await click(w,'5');await click(w,i===1?'提交本组':'确定')
    }
    expect(w.text()).toContain('已保存当前学习空间')
    expect(w.text()).toContain('达标 2/2')
    await click(w,'下一来源批次')
    expect(w.get('.lc-practice-head').text()).toContain('原题重练 2/2')
    await click(w,'9');await click(w,'5');await click(w,'提交本组')
    const pushes=request.mock.calls.filter(c=>c[1]==='/v1/sync/push').map(c=>JSON.parse(c[2].body).items[0])
    expect(pushes).toHaveLength(2)
    expect(pushes.map(x=>x.payload.sourceGid)).toEqual([rows[0].gid,rows[1].gid])
    expect(pushes.flatMap(x=>x.payload.items)).toHaveLength(3)
    for(const {payload} of pushes){
      expect(payload.mode).toBe('replay')
      for(const item of payload.items){
        const originals=(rows.find(r=>r.gid===payload.sourceGid)!.payload as CalcSessionPayload).items
        const original=originals.find(x=>x.itemId===item.originItemId)!
        expect(original).toBeTruthy();expect(item.parameters).toEqual(original.parameters);expect(item.itemId).not.toBe(original.itemId)
      }
    }
    await click(w,'返回选择');await click(w,'历史记录');await click(w,'错题与超时复盘');await click(w,'已达标')
    expect(w.findAll('[data-replay-root]')).toHaveLength(3)
  })
  it('old capability keeps replay hidden',async()=>{
    request.mockImplementation((_s,path)=>path==='/v1/sync/status'?Promise.resolve({studyFeatures:{scope:'study-v1'}}):Promise.resolve(rows))
    const w=open();await click(w,'历史记录')
    expect(w.text()).not.toContain('错题与超时复盘')
    expect(w.text()).not.toContain('扫描旧速算历史')
  })
  it('M1-only history falls back to scoped calc changes; no replay feature, ordinary write allowed',async()=>{
    const old={...cap,studyFeatures:{scope:'study-v1',schemaVersions:[1],entities:['calc_session']}}
    const original=rows[0],deleted=rows[1]
    request.mockImplementation((_s,path,init)=>{
      if(path==='/v1/sync/status')return Promise.resolve(old)
      if(path==='/v1/study/calculations')return Promise.reject({status:404})
      if(path.startsWith('/v1/sync/changes?scope=study-v1'))return Promise.resolve({
        changes:[{...original,entity:'calc_session',seq:1},{...deleted,entity:'calc_session',seq:2},{...deleted,entity:'calc_session',rev:2,seq:3,payload:{schemaVersion:1,deletedAt:Date.now()}}],nextCursor:'3',hasMore:false
      })
      if(path==='/v1/sync/push')return Promise.resolve({results:[{index:0,status:'applied',rev:1}]})
      throw Error(path)
    })
    const w=open();await click(w,'历史记录')
    expect(w.findAll('[data-study-gid]')).toHaveLength(1)
    expect(w.get('[data-study-gid]').attributes('data-study-gid')).toBe(original.gid)
    expect(w.text()).not.toContain('错题与超时复盘')
    await click(w,'关闭');await click(w,'两位数加减');await click(w,'开始练习')
    for(let i=0;i<10;i++){await click(w,'1');await click(w,i===9?'提交本组':'确定')}
    expect(w.text()).toContain('已保存当前学习空间')
    expect(request.mock.calls.filter(c=>c[1]==='/v1/sync/push')).toHaveLength(1)
  })
  it('recommendation can seed an exact remaining count below custom minimum',async()=>{
    const {openPlanCalc}=await import('../features/learning/learning-shell')
    openPlanCalc(2)
    const w=open();expect(w.text()).toContain('自定义(2题)')
    await click(w,'两位数加减');await click(w,'开始练习')
    expect(w.get('.lc-practice-head').text()).toContain('1/2')
  })
  it('missing root keeps the immutable unconfirmed result and retry reuses byte body/key',async()=>{
    const oldImpl=request.getMockImplementation()!
    request.mockImplementation((...args)=>{
      if(args[1]==='/v1/sync/push')return Promise.resolve({results:[{index:0,status:'rejected',error:{message:'原场次已删除'}}]})
      return oldImpl(...args)
    })
    const w=open();await click(w,'历史记录');await click(w,'错题与超时复盘')
    await w.findAll('[data-replay-root] input')[0].setValue(true);await click(w,'开始原题重练')
    await click(w,'9');await click(w,'5');await click(w,'提交本组')
    expect(w.text()).toContain('原场次已删除')
    expect(w.text()).toContain('导出未确认结果')
    await click(w,'重试保存')
    const sent=request.mock.calls.filter(c=>c[1]==='/v1/sync/push')
    expect(sent).toHaveLength(2);expect(sent[1][2].body).toBe(sent[0][2].body)
    expect(sent[1][2].headers['Idempotency-Key']).toBe(sent[0][2].headers['Idempotency-Key'])
  })

  it('5000 old-M1 sessions use 50 visible rows, stable full total and no requests on page navigation',async()=>{
    const old={studyFeatures:{scope:'study-v1',schemaVersions:[1],entities:['calc_session']}}
    rows=Array.from({length:5000},(_,i)=>row([frozen(true,1000)],null,1700000000000+i))
    request.mockImplementation((_s,path)=>{
      if(path==='/v1/sync/status')return Promise.resolve(old)
      if(path==='/v1/study/calculations')return Promise.reject({status:404})
      if(path.startsWith('/v1/sync/changes?')){
        const cursor=Number(new URL(path,'http://study.test').searchParams.get('cursor'))
        const next=Math.min(cursor+200,rows.length)
        return Promise.resolve({changes:rows.slice(cursor,next).map((r,i)=>({...r,entity:'calc_session',seq:cursor+i+1})),
          nextCursor:String(next),hasMore:next<rows.length})
      }
      throw Error(path)
    })
    const w=open();await click(w,'历史记录')
    await vi.waitFor(()=>expect(w.get('[aria-label="历史分页"]').text()).toContain('共 5000 场'),{timeout:15000})
    expect(w.findAll('[data-study-gid]')).toHaveLength(50)
    expect(w.get('[data-study-gid]').attributes('data-study-gid')).toBe(rows[4999].gid)
    expect(request.mock.calls.filter(c=>c[1].startsWith('/v1/sync/changes?'))).toHaveLength(25)
    const fetched=request.mock.calls.length
    await click(w,'下一页')
    expect(w.get('[aria-label="历史分页"]').text()).toContain('第 2/100 页')
    expect(w.findAll('[data-study-gid]')).toHaveLength(50)
    const onSecond=w.get('[data-study-gid]')
    expect(onSecond.attributes('data-study-gid')).toBe(rows[4949].gid)
    await onSecond.findAll('button').find(b=>b.text()==='展开明细')!.trigger('click')
    expect(onSecond.get('.lc-detail').text()).toContain('37 + 58')
    await w.get('[aria-label="历史页码"]').setValue('100');await flushPromises()
    expect(w.get('[aria-label="历史分页"]').text()).toContain('第 100/100 页')
    expect(w.findAll('[data-study-gid]')).toHaveLength(50)
    expect(w.findAll('[data-study-gid]').at(-1)!.attributes('data-study-gid')).toBe(rows[0].gid)
    expect(w.find('.lc-detail').exists()).toBe(false)
    expect(request.mock.calls).toHaveLength(fetched)
    expect(w.text()).not.toContain('错题与超时复盘')
  },20000)

  it('A05 keeps the original frozen request and remaining batches across route remount, owner switch and lost receipt',async()=>{
    const oldImpl=request.getMockImplementation()!,owner=studyOwner(session)
    const firstRoot=rows[0].gid,secondRoot=rows[1].gid
    let writes=0
    request.mockImplementation((...args)=>{
      if(args[1]==='/v1/sync/push'&&++writes===1){
        void oldImpl(...args) // server applied the first request, but acknowledgement was lost
        return Promise.reject(new Error('模拟断网，回执丢失'))
      }
      return oldImpl(...args)
    })
    let w=open();await click(w,'历史记录');await click(w,'错题与超时复盘')
    await click(w,'全选本筛选');await click(w,'开始原题重练')
    for(let i=0;i<2;i++){await click(w,'9');await click(w,'5');await click(w,i===1?'提交本组':'确定')}
    expect(w.text()).toContain('模拟断网')
    expect(pendingCalcCount(owner)).toBe(1);expect(recoveryLocalPending(session)).toBe(1)
    const first=request.mock.calls.find(c=>c[1]==='/v1/sync/push')![2]
    const frozen=JSON.parse(first.body).items[0]
    expect(frozen.payload.sourceGid).toBe(firstRoot)
    w.unmount();wrapper=undefined
    // Browser back / menu unmount does not remove the global page-close guard.
    const leave=new Event('beforeunload',{cancelable:true});window.dispatchEvent(leave);expect(leave.defaultPrevented).toBe(true)
    const originalSession=session
    const foreign={...session,accountId:'foreign-account',identifier:'foreign',token:'foreign-token'}
    localStorage.setItem('qbank-server-session',JSON.stringify(foreign));load.mockReturnValue(foreign)
    w=open();expect(w.find('[aria-label="练习结果"]').exists()).toBe(false);expect(pendingCalcCount(studyOwner(foreign))).toBe(0)
    w.unmount();wrapper=undefined
    localStorage.setItem('qbank-server-session',JSON.stringify(originalSession));load.mockReturnValue(originalSession)
    w=open();await flushPromises()
    expect(w.text()).toContain('保存尚未确认');expect(w.text()).toContain('剩余来源批次 1')
    expect(w.text()).toContain('导出未确认结果')
    await click(w,'重试保存')
    const retry=request.mock.calls.filter(c=>c[1]==='/v1/sync/push')[1][2]
    expect(retry.body).toBe(first.body);expect(retry.headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key'])
    expect(rows.filter(r=>r.gid===frozen.gid)).toHaveLength(1)
    expect(pendingCalcCount(owner)).toBe(0)
    expect(w.text()).toContain('已保存当前学习空间')
    await click(w,'下一来源批次')
    await click(w,'9');await click(w,'5');await click(w,'提交本组')
    const second=JSON.parse(request.mock.calls.filter(c=>c[1]==='/v1/sync/push')[2][2].body).items[0]
    expect(second.payload.sourceGid).toBe(secondRoot)
    expect(second.gid).not.toBe(frozen.gid)
    expect((await indexedDB.databases()).some(x=>x.name==='qbank-offline')).toBe(false)
    // No business payload or fixed key was persisted in browser storage in server mode.
    expect(Object.values(localStorage).some(v=>v.includes(frozen.gid)||v.includes(first.body))).toBe(false)
  })

  it('A10 committed tombstone with lost receipt retries frozen deletedAt/baseRev/key after history disappears',async()=>{
    vi.spyOn(window,'confirm').mockReturnValue(true)
    const oldImpl=request.getMockImplementation()!,owner=studyOwner(session)
    const victim=rows[0];let writes=0,tombstones=0
    const serverReceipts=new Map<string,string>()
    request.mockImplementation((...args)=>{
      if(args[1]==='/v1/sync/push'){
        const body=args[2].body,key=args[2].headers['Idempotency-Key']
        const item=JSON.parse(body).items[0]
        writes++
        if(serverReceipts.has(key)){
          expect(serverReceipts.get(key)).toBe(body)
          return Promise.resolve({results:[{index:0,status:'applied',rev:2}]})
        }
        expect(item.gid).toBe(victim.gid);expect(item.baseRev).toBe(victim.rev)
        expect(item.payload.deletedAt).toBeGreaterThan(0)
        serverReceipts.set(key,body);tombstones++
        rows=rows.filter(r=>r.gid!==victim.gid)
        return Promise.reject(new Error('删除已提交但回执丢失'))
      }
      return oldImpl(...args)
    })
    let w=open();await click(w,'历史记录')
    const firstRow=w.get('[data-study-gid="'+victim.gid+'"]')
    await firstRow.findAll('button').find(b=>b.text()==='删除此场')!.trigger('click');await flushPromises()
    expect(w.text()).toContain('删除尚未确认')
    expect(pendingCalcCount(owner)).toBe(1)
    const first=request.mock.calls.find(c=>c[1]==='/v1/sync/push')![2]
    w.unmount();wrapper=undefined
    w=open();await click(w,'历史记录')
    expect(w.find('[data-study-gid="'+victim.gid+'"]').exists()).toBe(false)
    expect(w.find('[aria-label="待确认删除"]').exists()).toBe(true)
    await click(w,'重试删除')
    const retry=request.mock.calls.filter(c=>c[1]==='/v1/sync/push')[1][2]
    expect(retry.body).toBe(first.body);expect(retry.headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key'])
    expect(writes).toBe(2);expect(tombstones).toBe(1);expect(pendingCalcCount(owner)).toBe(0)
    expect(w.find('[aria-label="待确认删除"]').exists()).toBe(false)
  })

  it('legacy preview isolates account and tombstone, preserves original gid and only reviews incomplete localStorage history',async()=>{
    const same=row([frozen(false,5001)]),other={...row([frozen(false,5001)]),owner:'foreign'},deleted={...row([frozen(false,5001)]),payload:{schemaVersion:1,deletedAt:Date.now()}}
    localStorage.setItem('fenbi.calc.history.v1',JSON.stringify([{title:'旧汇总',answered:4,correct:2},null]))
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{
      const r=indexedDB.open('qbank-offline',2)
      r.onupgradeneeded=()=>r.result.createObjectStore('studySessions',{keyPath:'id'})
      r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)
    })
    await new Promise<void>((resolve,reject)=>{const tx=db.transaction('studySessions','readwrite');for(const item of [same,other,deleted])tx.objectStore('studySessions').put(item);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error)})
    db.close();const preview=await previewLegacyCalc(session,[])
    expect(preview.claimable).toEqual([{entity:'calc_session',gid:same.gid,payload:same.payload}])
    expect(preview.foreign).toBe(1);expect(preview.deleted).toBe(1);expect(preview.onlyReview).toHaveLength(1);expect(preview.invalid).toBe(1)
    const again=await previewLegacyCalc(session,[same])
    expect(again.claimable).toHaveLength(0);expect(again.existing).toBe(1)
  })
})
