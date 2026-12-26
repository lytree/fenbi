import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {mount,flushPromises,type VueWrapper} from '@vue/test-utils'
import type {ServerSession} from '../shared/api/server-api'
import {defaultPlan,planDraftBody,supportsDailyPlan,nextPlanDay,validPlan,type PlanDay,type PlanVersion} from '../features/learning/daily-plan'
import DailyPlan from '../components/learning/DailyPlan'

const {request,load}=vi.hoisted(()=>({request:vi.fn(),load:vi.fn()}))
vi.mock('../shared/api/server-api',async original=>{
  const real=await original<typeof import('../shared/api/server-api')>()
  return {...real,request,loadServerSession:load}
})
vi.mock('../features/learning/learning-client',()=>({learningClientHeaders:()=>({})}))
const cap={studyFeatures:{scope:'study-v1',schemaVersions:[1],entities:['calc_session','study_plan'],entityFilter:true,entityVersions:{calc_session:[1],study_plan:[1]}}}
const TODAY='2026-12-26',GID='00000000-0000-4000-8000-000000000001'
function version(rev:number,day=TODAY,name='合成计划'):PlanVersion{
  return {gid:GID,rev,payload:{...defaultPlan(day,'Asia/Shanghai'),examName:name,weekdayTargets:{exam:10,redo:2,calc:4,contrast:5,futureTask:6}}}
}
function fixture(p=version(1),future?:PlanVersion):PlanDay{
  return {day:TODAY,zoneId:'Asia/Shanghai',plan:p,planRev:p.rev,latestPlan:future||p,futurePlan:future,complete:true,
    done:1,active:2,counts:{exam:8,redo:2,calc:0,contrast:0},targets:{exam:10,redo:2,calc:0,contrast:0},recommendation:{task:'exam',gids:['q1','q2'],remaining:2,minutes:0,noWrong:false}}
}
let ownerIndex=0,day:PlanDay,session:ServerSession,push:ReturnType<typeof vi.fn<(init:{body:string;headers:Record<string,string>})=>Promise<unknown>>>,wrapper:VueWrapper<any>|undefined
function open(){
  wrapper=mount(DailyPlan,{props:{start:vi.fn()},attachTo:document.body})
  return wrapper
}
async function button(w:VueWrapper<any>,label:string){
  const b=w.findAll('button').find(el=>el.text().trim()===label)
  expect(b, label).toBeTruthy()
  await b!.trigger('click')
  // jsdom click does not always submit attached Vue-native forms; explicitly use submit where testing save.
  await flushPromises()
}
async function submit(w:VueWrapper<any>){await w.get('form').trigger('submit');await flushPromises()}
function calls(path:string){return request.mock.calls.filter(call=>call[1]===path)}
beforeEach(()=>{
  localStorage.clear();ownerIndex++
  session={baseUrl:'http://localhost:9998',identifier:'a'+ownerIndex,accountId:'a'+ownerIndex,token:'t',expiresAt:Date.now()+1000000}
  load.mockReturnValue(session)
  localStorage.setItem('qbank-server-session',JSON.stringify(session))
  day=fixture()
  push=vi.fn<(init:{body:string;headers:Record<string,string>})=>Promise<unknown>>().mockResolvedValue({results:[{index:0,status:'applied',rev:2}]})
  request.mockReset().mockImplementation((_session,path,init)=>{
    if(path==='/v1/sync/status')return Promise.resolve(cap)
    if(path==='/v1/study/days')return Promise.resolve({days:[day]})
    if(path==='/v1/sync/push')return push(init)
    throw Error(path)
  })
})
afterEach(()=>{
  wrapper?.unmount(); wrapper=undefined
  localStorage.clear()
})
describe('M2 Web plan capability / versions',()=>{
  it('requires explicit entity filter and entity version; calendar day arithmetic avoids DST duration',()=>{
    expect(supportsDailyPlan(cap)).toBe(true)
    expect(supportsDailyPlan({studyFeatures:{scope:'study-v1',schemaVersions:[1],entities:['calc_session']}})).toBe(false)
    expect(supportsDailyPlan({...cap,studyFeatures:{...cap.studyFeatures,entityVersions:{study_plan:[2]}}})).toBe(false)
    expect(nextPlanDay('2026-12-31')).toBe('2027-01-01')
    expect(nextPlanDay('2026-03-08')).toBe('2026-03-09')
    expect(validPlan({...version(1).payload,zoneId:'Invalid/Zone'})).toBe(false)
    expect(validPlan({...version(1).payload,effectiveDay:'2026-02-30'})).toBe(false)
    expect(validPlan({...version(1).payload,weekdayTargets:{exam:-1,redo:3,calc:0,contrast:0}})).toBe(false)
    const body=JSON.parse(planDraftBody(GID,1,{...version(1).payload,extraHint:'retain',zoneChanges:[],clockZoneId:'UTC'},'preserve')).items[0]
    expect(body.payload.weekdayTargets).toMatchObject({calc:4,contrast:5,futureTask:6})
    expect(body.payload.extraHint).toBe('retain')
    expect(body.payload.zoneChanges).toBeUndefined()
    expect(body.payload.clockZoneId).toBeUndefined()
    expect(body.payload.futurePolicy).toBe('preserve')
  })
  it('old server: no daily read or push and no editor',async()=>{
    request.mockResolvedValue({studyFeatures:{scope:'study-v1',schemaVersions:[1],entities:['calc_session']}})
    const w=open();await flushPromises()
    expect(w.text()).toContain('当前服务版本不支持今日计划')
    expect(calls('/v1/study/days')).toHaveLength(0)
    expect(calls('/v1/sync/push')).toHaveLength(0)
    expect(w.text()).not.toContain('设置计划')
  })
  it('confirmed day / recommendation, record changes and focus refresh, no local business data',async()=>{
    const w=open();await flushPromises()
    expect(w.text()).toContain('刷题 8/10')
    expect(w.text()).toContain('重练 2/2')
    await button(w,'继续刷题 · 2 题')
    expect(w.props('start')).toHaveBeenCalledWith(day.recommendation)
    day={...day,counts:{...day.counts,exam:10},done:2,recommendation:{...day.recommendation,gids:[],remaining:0}}
    window.dispatchEvent(new Event('qbank:records-changed'));await flushPromises()
    expect(w.text()).toContain('完成 2/2')
    expect(w.text()).not.toContain('继续刷题')
    expect(Object.keys(localStorage)).toEqual(['qbank-server-session'])
  })
  it('M5 contrast goal and signed recommendation only appear with explicit capability',async()=>{
    day={...fixture(),counts:{...fixture().counts,contrast:1},targets:{exam:10,redo:2,calc:0,contrast:3},
      recommendation:{task:'contrast',gids:[],remaining:2,minutes:0,noWrong:false,groupGid:GID,source:'workspace',contentRev:4,contentHash:'a'.repeat(64),quantity:2,contrastMode:'self-assessment'}}
    const hidden=open();await flushPromises()
    expect(hidden.text()).not.toContain('继续辨析')
    hidden.unmount();wrapper=undefined
    request.mockImplementation((_s,path)=>Promise.resolve(path==='/v1/sync/status'?{studyFeatures:{...cap.studyFeatures,contrastStudy:true,
      entities:[...cap.studyFeatures.entities,'contrast_session'],entityVersions:{...cap.studyFeatures.entityVersions,contrast_session:[1]}}}:{days:[day]}))
    const shown=open();await flushPromises()
    expect(shown.text()).toContain('辨析 1/3')
    await button(shown,'继续辨析 · 2 项')
    expect(shown.props('start')).toHaveBeenCalledWith(day.recommendation)
  })
  it('future schedule requires explicit preserve or replace using latest revision',async()=>{
    day=fixture(version(1),version(2,nextPlanDay(TODAY),'未来计划'))
    const w=open();await flushPromises()
    await button(w,'设置计划')
    expect(w.text()).toContain('已安排未来计划')
    await submit(w)
    expect(push).not.toHaveBeenCalled()
    expect(w.text()).toContain('请明确选择')
    const radio=w.findAll('input[type=radio]')[0]
    await radio.setValue(true)
    await submit(w)
    const sent=JSON.parse(push.mock.calls[0][0].body).items[0]
    expect(sent).toMatchObject({baseRev:2,payload:{effectiveDay:TODAY,futurePolicy:'preserve'}})
    expect(sent.payload.weekdayTargets.futureTask).toBe(6)
    expect(w.text()).toContain('已同步')
  })
  it('editing future version keeps its date and latest revision',async()=>{
    day=fixture(version(1),version(3,nextPlanDay(TODAY),'未来计划'))
    const w=open();await flushPromises();await button(w,'编辑未来计划')
    await submit(w)
    expect(JSON.parse(push.mock.calls[0][0].body).items[0]).toMatchObject({baseRev:3,payload:{effectiveDay:nextPlanDay(TODAY),examName:'未来计划'}})
  })
  it('lost confirmation: exact same bytes/key, fields locked and in-memory draft survives route remount',async()=>{
    const w=open();await flushPromises();await button(w,'设置计划')
    push.mockRejectedValueOnce(new Error('response lost'))
    await submit(w)
    expect(w.text()).toContain('保存尚未确认')
    expect(w.get('form > fieldset').attributes('disabled')).toBeDefined()
    const first=push.mock.calls[0][0]
    w.unmount();wrapper=undefined
    const remount=open();await flushPromises()
    expect(remount.text()).toContain('重试原请求')
    const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    await submit(remount)
    expect(push.mock.calls[1][0].body).toBe(first.body)
    expect(push.mock.calls[1][0].headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key'])
    expect(remount.text()).toContain('已同步')
  })
  it('compare three versions and preserve original edits with new key after conflict',async()=>{
    const w=open();await flushPromises();await button(w,'设置计划')
    const name=w.findAll('input').find(x=>x.element.parentElement?.textContent==='考试名称')!
    await name.setValue('本页修改')
    push.mockResolvedValueOnce({results:[{index:0,status:'conflict',serverRev:4,serverPayload:{gid:GID,payload:version(4,TODAY,'云端修改').payload}}]})
    await submit(w)
    expect(w.text()).toContain('原基线')
    expect(w.text()).toContain('本页修改')
    expect(w.text()).toContain('云端修改')
    day=fixture(version(4,TODAY,'云端修改'))
    await button(w,'保留本页编辑')
    await submit(w)
    const previous=push.mock.calls[0][0],next=push.mock.calls[1][0]
    expect(next.headers['Idempotency-Key']).not.toBe(previous.headers['Idempotency-Key'])
    expect(JSON.parse(next.body).items[0]).toMatchObject({baseRev:4,payload:{examName:'本页修改'}})
  })
  it('new account cannot see older response or draft; confirmed cache becomes stale if network fails',async()=>{
    const w=open();await flushPromises()
    request.mockRejectedValueOnce(new Error('offline'))
    window.dispatchEvent(new Event('focus'));await flushPromises()
    expect(w.text()).toContain('上次已确认进度')
    expect(w.findAll('button').find(b=>b.text().includes('继续刷题'))?.attributes('disabled')).toBeDefined()
    load.mockReturnValue({...session,accountId:'other',token:'other'})
    localStorage.setItem('qbank-server-session',JSON.stringify({...session,accountId:'other',token:'other'}))
    w.unmount();wrapper=undefined;request.mockReset()
    request.mockImplementation((_s,p)=>p==='/v1/sync/status'?Promise.resolve(cap):Promise.resolve({days:[fixture(version(1,TODAY,'另一账户'))]}))
    const second=open();await flushPromises()
    expect(second.text()).toContain('另一账户')
    expect(second.text()).not.toContain('合成计划')
  })
})