import {beforeEach,afterEach,describe,expect,it,vi} from 'vitest'
import {mount,flushPromises} from '@vue/test-utils'
import type {Question} from '../types'
import type {ServerSession} from '../shared/api/server-api'
import PaceSetup,{mapPaceRanges,type EditSection} from '../components/learning/PaceSetup'
import {beginPace,transitionPace,checkpointPace,freezePaceSubmission,paceParentConfirmed,retryPaceResults,releasePace,paceRuntime} from '../features/learning/pace-learning'
import {paceReportOf} from '../components/learning/PaceReportPanel'
import type {LearningRecord} from '../features/learning/learning-model'
const {request,load}=vi.hoisted(()=>({request:vi.fn(),load:vi.fn()}))
vi.mock('../shared/api/server-api',async original=>({...await original<typeof import('../shared/api/server-api')>(),request,loadServerSession:load}))
const session:ServerSession={baseUrl:'http://pace.test',identifier:'qa',accountId:'account-qa',token:'qa',expiresAt:Date.now()+3600000}
const cap={studyFeatures:{scope:'study-v1',entityFilter:true,paceControl:true,entityVersions:{pace_profile:[1],pace_result:[1]}}}
const qs=[{_uid:1,serverGid:'q1',subject:'A'},{_uid:2,serverGid:'q2',subject:'B'},{_uid:3,serverGid:'q1',subject:'A'}] as Question[]
const sections:EditSection[]=[{key:'a',name:'A',budgetSec:20,range:'1,3'},{key:'b',name:'B',budgetSec:30,range:'2'}]
const profile={schemaVersion:1 as const,name:'M4 QA',warningSec:5,sections:sections.map(({range,...item})=>item)}
let state:Map<string,{key:string;rev:number;value:string|null}>,profiles:unknown[],time:number,failResult:boolean,pushes:{key:string;body:string}[]
beforeEach(()=>{
  state=new Map();profiles=[];pushes=[];time=0;failResult=true
  vi.spyOn(performance,'now').mockImplementation(()=>time)
  localStorage.clear();localStorage.setItem('qbank-server-session',JSON.stringify(session));load.mockReturnValue(session)
  request.mockReset().mockImplementation((_s,path,init)=>{
    if(path==='/v1/sync/status')return Promise.resolve(cap)
    if(path==='/v1/study/pace-profiles')return Promise.resolve(profiles)
    if(path==='/v1/web-state'){
      if(!init?.method)return Promise.resolve([...state.values()])
      const p=JSON.parse(init.body),old=state.get(p.key)
      if((old?.rev??0)!==p.baseRev&&old?.value!==p.value)return Promise.reject({status:409})
      const rev=old&&old.value===p.value?old.rev:(old?.rev??0)+1
      state.set(p.key,{key:p.key,rev,value:p.value})
      return Promise.resolve({rev})
    }
    if(path==='/v1/sync/push'){
      const item=JSON.parse(init.body).items[0]
      if(item.entity==='pace_profile'){profiles=[{gid:item.gid,rev:1,updatedAt:1,payload:item.payload}];return Promise.resolve({results:[{index:0,status:'applied',rev:1}]})}
      pushes.push({key:init.headers['Idempotency-Key'],body:init.body})
      if(failResult){failResult=false;return Promise.reject(Error('lost confirmation'))}
      return Promise.resolve({results:[{index:0,status:'applied',rev:1}]})
    }
    if(path==='/v1/records/web-test')return Promise.resolve({gid:'web-test',clientSessionId:'web:test',status:'done'})
    throw Error(path)
  })
})
afterEach(()=>{releasePace();vi.restoreAllMocks();localStorage.clear()})
describe('M4 Web controlled exam',()=>{
  it('preflight maps actual positions (including repeated question id) and rejects gaps, overlaps, bad gid or budgets',()=>{
    expect(mapPaceRanges(sections,qs,60)).toEqual([
      {position:0,questionGid:'q1',sectionKey:'a'},
      {position:1,questionGid:'q2',sectionKey:'b'},
      {position:2,questionGid:'q1',sectionKey:'a'}
    ])
    expect(()=>mapPaceRanges(sections,qs,40)).toThrow('预算')
    expect(()=>mapPaceRanges([{...sections[0],range:'1-2'},sections[1]],qs)).toThrow('重复')
    expect(()=>mapPaceRanges([{...sections[0],range:'1'},sections[1]],qs)).toThrow('缺少')
    expect(()=>mapPaceRanges(sections,[...qs.slice(0,2),{...qs[2],serverGid:''}])).toThrow('缺少')
  })
  it('template editor persists then freezes exact profile identity and position map',async()=>{
    const launch=vi.fn().mockResolvedValue(undefined)
    const w=mount(PaceSetup,{props:{questions:qs,title:'M4 QA',durationMin:1,onStart:launch,onCancel:vi.fn()}})
    await flushPromises()
    expect(w.findAll('.pace-section')).toHaveLength(2)
    await w.findAll('button').find(b=>b.text()==='保存模板')!.trigger('click');await flushPromises()
    expect(w.text()).toContain('模板已保存')
    await w.findAll('button').find(b=>b.text()==='开始控时考试')!.trigger('click');await flushPromises()
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({profileSnapshot:expect.objectContaining({profileGid:expect.any(String),profileRev:1}),questionMap:[{position:0,questionGid:'q1',sectionKey:'section-1'},{position:1,questionGid:'q2',sectionKey:'section-2'},{position:2,questionGid:'q1',sectionKey:'section-1'}]}))
    w.unmount()
  })
  it('exact checkpoint timer, separate navigation, frozen result journal before parent and fixed key after lost result receipt',async()=>{
    await beginPace('web:test',{profileSnapshot:profile,questionMap:mapPaceRanges(sections,qs)})
    state.set('learn:exam:web:test',{key:'learn:exam:web:test',rev:1,value:'{}'})
    transitionPace(0);time=600;transitionPace(1)
    time=2600;transitionPace(2);time=3200;transitionPace('navigation')
    time=4000;transitionPace(null);time=14000
    expect(await checkpointPace()).toBe(true)
    const journal=await freezePaceSubmission('web:test','web-test')
    expect(journal?.payload).toMatchObject({activeMs:4000,navigationMs:800,itemTimes:[{durationMs:600},{durationMs:2000},{durationMs:600}]})
    expect(journal?.state).toBe('waiting')
    expect(state.get('learn:pace-submit:web:test')?.value).toContain(journal?.gid)
    expect(pushes).toHaveLength(0)
    expect(await paceParentConfirmed('web:test','web-test')).toBe(false)
    expect(pushes).toHaveLength(1)
    await retryPaceResults()
    expect(pushes).toHaveLength(2);expect(pushes[1]).toEqual(pushes[0])
    expect(JSON.parse(state.get('learn:pace-submit:web:test')!.value!).state).toBe('done')
  })
})
