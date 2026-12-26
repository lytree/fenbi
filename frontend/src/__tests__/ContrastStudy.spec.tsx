import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest'
import {mount,flushPromises,type VueWrapper} from '@vue/test-utils'
import vectors from '../../../tools/contracts/study-contrast-vectors.json'
import {assertSignedGroup,assertContrastCatalog,ContrastRound,historySummary,supportsContrast,planContrastBatches,CONTRAST_PAYLOAD_LIMIT,type ContrastHistoryRow,type ContrastCatalog} from '../features/learning/contrast-study'
import {ContrastEditorDraft,validateDefinition,type ContrastEditorCatalog,type ContrastPreview} from '../features/workspace/contrast-editor'
import ContrastStudy from '../components/learning/ContrastStudy'
import ContrastGroupEditor from '../components/workspace/ContrastGroupEditor'
import type {ServerSession} from '../shared/api/server-api'
const {request,load}=vi.hoisted(()=>({request:vi.fn(),load:vi.fn()}))
vi.mock('../shared/api/server-api',async importOriginal=>{
 const actual=await importOriginal<typeof import('../shared/api/server-api')>()
 return {...actual,request,loadServerSession:load}
})
const clone=<T,>(x:T):T=>JSON.parse(JSON.stringify(x))
const raw=()=>clone(vectors.catalog)
const group=()=>assertSignedGroup(raw().groups[0])
const cap={studyFeatures:{scope:'study-v1',schemaVersions:[1],entities:['calc_session','study_plan','contrast_session'],entityFilter:true,
 entityVersions:{contrast_session:[1]},contrastStudy:true}}
let ids=100
const nextId=()=>'12345678-1234-4234-9234-'+String(++ids).padStart(12,'0')
const time=1798230010000
const editor=():ContrastEditorCatalog=>{
 const g=group()
 return {status:'ready',cursor:10,workspace:{id:'words-ws',kind:'words',name:'词库',archived:false},
 folders:[],labels:[],chooseMembers:g.group.members,groups:[{groupGid:g.group.groupGid,rev:1,projection:null,
  definition:{groupGid:g.group.groupGid,workspaceId:'words-ws',title:'旧组',directoryId:null,tagIds:[],memberIds:g.group.members.map(m=>m.sourceItemId),
    choices:[{choiceId:g.questions[0].choiceId,stem:g.questions[0].snapshot.stem,optionMemberIds:g.group.members.map(m=>m.sourceItemId),correctMemberId:g.group.members[0].sourceItemId,explanation:'人工确认',confirmed:false}]}}]}
}
const preview=(status:ContrastPreview['status'],d:ContrastEditorDraft):ContrastPreview=>({
 status,cursor:d.catalog.cursor,groupRev:d.expectedGroupRev,current:d.base,
 proposed:{group:null,questions:[],issues:[],confirmationOptions:status==='needs-confirmation'?[{choiceId:d.definition.choices[0].choiceId,fingerprint:'c'.repeat(64),candidate:group().questions[0].snapshot}]:[]}
})
describe('M5 signed contrast controller',()=>{
 it('requires explicit contrast entity/version/filter and proof; rejects implicit or mixed source',()=>{
   expect(supportsContrast(cap)).toBe(true);expect(supportsContrast({studyFeatures:{scope:'study-v1',schemaVersions:[1],entities:['calc_session']}})).toBe(false)
   expect(supportsContrast({...cap,studyFeatures:{...cap.studyFeatures,contrastStudy:false}})).toBe(false)
   const broken=raw();delete (broken.groups[0].memberProofs as Record<string,string>)['word-a']
   expect(()=>assertContrastCatalog(broken)).toThrow('签名')
   const mixed=raw();Object.assign(mixed.groups[0].group,{source:'legacy'})
   expect(()=>assertContrastCatalog(mixed)).toThrow()
   const badChoice=raw();badChoice.groups[0].questions[0].snapshot.options[1].text=badChoice.groups[0].questions[0].snapshot.options[0].text
   expect(()=>assertContrastCatalog(badChoice)).toThrow()
 })
 it('mere reveal does not count; self-assessment is explicit and stable replay freezes payload',()=>{
   const g=group(),r=new ContrastRound(g,'self-assessment',0,nextId)
   expect(r.assess('known',10)).toBe(false)
   expect(r.reveal()).toBe(true);expect(r.count).toBe(0);expect(r.next(100)).toBe(true)
   r.reveal();expect(r.assess('unsure',1100)).toBe(true);expect(r.assess('known',1101)).toBe(false)
   expect(r.count).toBe(1);r.next(1200)
   const s=r.prepare(time)!;expect(s.payload.items).toHaveLength(1);expect(s.payload.items[0].correctId).toBeNull()
   expect(s.payload.items[0].snapshot.proof).toBe(g.memberProofs['word-b'])
   expect(s.payload.items[0].durationMs).toBe(1000)
   expect(r.prepare(time+10000)).toEqual(s);expect(r.reveal()).toBe(false)
 })
 it('choice retains server order and proof, records skip with null, never duplicates',()=>{
   const g=group(),r=new ContrastRound(g,'choice',0,nextId)
   expect(r.choose('unknown',100)).toBe(false);expect(r.choose('word-b',500)).toBe(true);expect(r.choose('word-a',501)).toBe(false)
   r.next(600);expect(r.choose('word-a',900)).toBe(true);r.next(901);r.choose(null,950);r.next(951)
   const p=r.prepare(time)!.payload
   expect(p.items).toHaveLength(3);expect(r.count).toBe(2)
   expect(p.items[0].snapshot.options).toEqual(g.questions[0].snapshot.options)
   expect(p.items[0].snapshot.proof).toBe(g.questions[0].proof)
   expect(p.items[2].selectedId).toBeNull()
   const result=historySummary([{gid:r.gid,rev:1,updatedAt:time,payload:p}],'account')[0]
   expect(result.objectiveAnswered).toBe(2);expect(result.objectiveCorrect).toBe(0);expect(result.choicesSkipped).toBe(1)
   expect(result.directions.map(x=>[x.correctId,x.selectedId])).toEqual([['word-a','word-b'],['word-b','word-a']])
 })
 it('new source version does not mutate frozen round; recommended quantity strict',()=>{
   const g=group(),r=new ContrastRound(g,'self-assessment',0,nextId,1)
   g.group.contentRev+=1;g.group.members[0].meaning='新含义'
   r.reveal();r.assess('known',500);r.next(501)
   expect(r.done).toBe(true)
   expect(r.prepare(time)!.payload.contentRev).toBe(3)
   expect((r.responses[0].snapshot.reveal as {meaning:string}).meaning).not.toBe('新含义')
   expect(()=>new ContrastRound(g,'self-assessment',0,nextId,3)).toThrow()
 })
})
describe('M5 editor draft controller',()=>{
 it('selects explicit members, requires proof from current preview and locks fixed save',()=>{
   const c=editor(),d=new ContrastEditorDraft(c,c.groups[0])
   expect(validateDefinition(c,d.definition)).toBeNull()
   const body=d.requestPreview()
   expect(d.acceptPreview(body,preview('needs-confirmation',d))).toBe(true)
   expect(()=>d.prepareSave()).toThrow()
   expect(d.confirmChoice(d.definition.choices[0].choiceId)).toBe(true)
   expect(()=>d.prepareSave()).toThrow()
   const b2=d.requestPreview();expect(d.acceptPreview(b2,preview('ready',d))).toBe(true)
   expect(d.prepareSave()).toBe(b2);expect(d.prepareSave()).toBe(b2)
   expect(d.mutate(x=>{x.title='changed'})).toBe(false)
 })
 it('any edit invalidates confirmation and stale preview cannot enable save; explicit rebase retains draft',()=>{
   const c=editor(),d=new ContrastEditorDraft(c,c.groups[0])
   const b=d.requestPreview();d.acceptPreview(b,preview('needs-confirmation',d));d.confirmChoice(d.definition.choices[0].choiceId)
   d.mutate(v=>{v.title='本机新草稿'})
   expect(d.definition.choices[0].confirmed).toBe(false)
   expect(d.acceptPreview(b,preview('ready',d))).toBe(false)
   const b2=d.requestPreview();d.acceptPreview(b2,preview('ready',d));d.prepareSave()
   const remote=editor();remote.cursor=11;remote.groups[0].rev=2;remote.groups[0].definition.title='服务器新版'
   expect(d.rebase(remote)).toBe(true);expect(d.definition.title).toBe('本机新草稿');expect(d.expectedGroupRev).toBe(2)
   expect(d.base!.title).toBe('服务器新版');expect(()=>d.prepareSave()).toThrow()
   const removed={...remote,groups:[]}
   expect(d.rebase(removed)).toBe(false)
 })
 it('explicit unavailable membership and answer leakage are rejected before API',()=>{
   const c=editor(),d=new ContrastEditorDraft(c,c.groups[0])
   d.mutate(v=>{v.memberIds=['item-a']})
   expect(()=>d.requestPreview()).toThrow('2 至 100')
   const fresh=new ContrastEditorDraft(c,c.groups[0])
   fresh.mutate(v=>{v.choices[0].stem='甲词 应选择哪个词'})
   expect(()=>fresh.requestPreview()).toThrow('直接写出正确词')
 })
 it('response loss comparison exact current values, not overwrite',()=>{
   const c=editor(),d=new ContrastEditorDraft(c,c.groups[0])
   const found=editor();found.cursor=11;found.groups[0].rev=2
   expect(d.currentMatches(found)).toBe(true)
   found.groups[0].definition.title='别的内容';expect(d.currentMatches(found)).toBe(false)
 })
})
let account=0,session:ServerSession,wrapper:VueWrapper<any>|undefined
function calls(path:string){return request.mock.calls.filter(c=>String(c[1]).startsWith(path))}
async function button(w:VueWrapper<any>,name:string){
 const b=w.findAll('button').find(x=>x.text().trim()===name);expect(b,name).toBeTruthy()
 await b!.trigger('click');await flushPromises()
}
beforeEach(()=>{
 localStorage.clear();account++
 session={baseUrl:location.origin,identifier:'qa-'+account,accountId:'qa-'+account,token:'synthetic',expiresAt:Date.now()+100000}
 load.mockReturnValue(session);localStorage.setItem('qbank-server-session',JSON.stringify(session));request.mockReset()
 vi.spyOn(window,'confirm').mockReturnValue(true)
})
afterEach(()=>{wrapper?.unmount();wrapper=undefined;vi.restoreAllMocks();localStorage.clear()})
describe('M5 independent real Vue interaction (mock current service)',()=>{
 it('default off and legacy server do not read groups or push',async()=>{
   wrapper=mount(ContrastStudy);await flushPromises();expect(request).not.toHaveBeenCalled();wrapper.unmount()
   request.mockResolvedValue({studyFeatures:{scope:'study-v1',schemaVersions:[1],entities:['calc_session']}})
   wrapper=mount(ContrastStudy,{props:{enabled:true}});await flushPromises()
   expect(wrapper.text()).toContain('当前服务版本尚未开放')
   expect(calls('/v1/study/contrast/groups')).toHaveLength(0);expect(calls('/v1/sync/push')).toHaveLength(0)
 })
 it('actual click reveal/no score, unsure submit lost response then exact same fixed request',async()=>{
   let fail=true
   const rows:ContrastHistoryRow[]=[]
   request.mockImplementation(async (_s,path,init)=>{
     if(path==='/v1/sync/status')return cap
     if(path==='/v1/study/contrast/groups')return raw()
     if(String(path).startsWith('/v1/study/contrast-sessions'))return {items:rows,nextCursor:'1',hasMore:false}
     if(path==='/v1/sync/push'){
       const item=JSON.parse(init.body).items[0]
       if(fail){fail=false;rows.push({gid:item.gid,rev:1,updatedAt:time,payload:item.payload});throw Error('模拟回执丢失')}
       return {results:[{index:0,status:'applied',rev:1}]}
     }
     throw Error(String(path))
   })
   wrapper=mount(ContrastStudy,{props:{enabled:true},attachTo:document.body});await flushPromises()
   await button(wrapper,'查看词组');await button(wrapper,'揭示自评')
   await button(wrapper,'揭示释义');await button(wrapper,'仅浏览，下一项')
   await button(wrapper,'揭示释义');await button(wrapper,'不确定');await button(wrapper,'下一项');await button(wrapper,'提交本组')
   expect(wrapper.text()).toContain('等待服务确认');await button(wrapper,'重试原请求')
   const push=calls('/v1/sync/push');expect(push).toHaveLength(2);expect(push[0][2].body).toBe(push[1][2].body)
   expect(push[0][2].headers['Idempotency-Key']).toBe(push[1][2].headers['Idempotency-Key'])
   expect(wrapper.get('[data-contrast-stats]').attributes('data-completed')).toBe('1')
   expect(wrapper.text()).toContain('不确定 1')
   await wrapper.get('[data-contrast-session]').trigger('click');await flushPromises()
   expect(wrapper.get('[data-contrast-detail]').attributes('data-content-rev')).toBe('3')
   expect(wrapper.text()).toContain('乙的含义')
 })
 it('plan recommendation version mismatch not stale start',async()=>{
   request.mockImplementation(async(_s,path)=>path==='/v1/sync/status'?cap:raw())
   wrapper=mount(ContrastStudy,{props:{enabled:true,recommendation:{groupGid:group().group.groupGid,source:'workspace',contentRev:99,contentHash:'a'.repeat(64),quantity:1,contrastMode:'self-assessment'}}});await flushPromises()
   expect(wrapper.text()).toContain('推荐词组的版本已变化');expect(calls('/v1/sync/push')).toHaveLength(0)
 })
 it('editor renders preview and explicit confirmation before save, conflict preserves draft',async()=>{
   const c=editor();let remote=false
   request.mockImplementation(async (_s,path,init)=>{
     if(path==='/v1/sync/status')return cap
     if(String(path).startsWith('/v1/editor/study/contrast/configurations')){
       const copy=clone(c);if(remote){copy.cursor=11;copy.groups[0].rev=2;copy.groups[0].definition.title='服务器新版本'}return copy
     }
     if(path==='/v1/editor/study/contrast/preview'){
       const d=JSON.parse(init.body).definition,choice=d.choices[0]
       return {status:choice.confirmed?'ready':'needs-confirmation',cursor:10,groupRev:1,current:c.groups[0].definition,
         proposed:{group:null,questions:[],issues:[],confirmationOptions:choice.confirmed?[]:[{choiceId:choice.choiceId,fingerprint:'c'.repeat(64),candidate:group().questions[0].snapshot}]}}
     }
     if(path==='/v1/editor/study/contrast/save'){remote=true;throw Error('CAS 409 冲突')}
     throw Error(String(path))
   })
   wrapper=mount(ContrastGroupEditor,{props:{enabled:true,workspaceId:'words-ws'},attachTo:document.body});await flushPromises()
   await button(wrapper,'编辑')
   await wrapper.get('input[maxlength="160"]').setValue('我的词组编辑')
   await button(wrapper,'预览变更')
   expect(wrapper.find('[data-confirm-choice]').exists()).toBe(true)
   expect(calls('/v1/editor/study/contrast/save')).toHaveLength(0)
   await button(wrapper,'确认唯一正确答案');await button(wrapper,'预览变更');await button(wrapper,'确认保存')
   expect(wrapper.text()).toContain('保留本页草稿');expect(calls('/v1/editor/study/contrast/save')).toHaveLength(1)
   await button(wrapper,'读取当前版本对照');expect(wrapper.text()).toContain('服务器新版本');expect(wrapper.text()).toContain('我的词组编辑')
   await button(wrapper,'以当前版本为基线保留本稿');expect((wrapper.get('input[maxlength="160"]').element as HTMLInputElement).value).toBe('我的词组编辑')
   expect(calls('/v1/editor/study/contrast/save')).toHaveLength(1)
 })
})

describe('M5 additional source and account isolation checks',()=>{
 it('legacy signed catalog only exposes comparison/self-assessment; no fabricated choice',async()=>{
  const legacy=raw() as unknown as ContrastCatalog
  legacy.source='legacy';legacy.groups[0].group.source='legacy';legacy.groups[0].questions=[]
  request.mockImplementation(async(_s,path)=>{
   if(path==='/v1/sync/status')return cap
   if(path==='/v1/study/contrast/groups')return legacy
   throw Error(path)
  })
  wrapper=mount(ContrastStudy,{props:{enabled:true}});await flushPromises()
  await button(wrapper,'查看词组')
  expect(wrapper.text()).toContain('旧词库')
  expect(wrapper.findAll('button').some(b=>b.text()==='选词练习')).toBe(false)
  await button(wrapper,'揭示自评');await button(wrapper,'揭示释义');await button(wrapper,'仅浏览，下一项')
  expect(calls('/v1/sync/push')).toHaveLength(0);await button(wrapper,'退出本页练习')
 })
 it('cross-origin session never requests plan, group or editor content',async()=>{
  session={...session,baseUrl:'https://other.invalid'}
  localStorage.setItem('qbank-server-session',JSON.stringify(session));load.mockReturnValue(session)
  wrapper=mount(ContrastStudy,{props:{enabled:true}});await flushPromises()
  expect(request).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('请登录当前服务')
 })
 it('late catalog result from previous account never appears in switched UI',async()=>{
  let resolve:(value:unknown)=>void=()=>{}
  const waiting=new Promise(r=>{resolve=r})
  request.mockImplementation(async(_s,path)=>path==='/v1/sync/status'?cap:waiting)
  wrapper=mount(ContrastStudy,{props:{enabled:true}});await flushPromises()
  expect(calls('/v1/study/contrast/groups')).toHaveLength(1)
  session={...session,identifier:'other-test',accountId:'other-test'};load.mockReturnValue(session)
  localStorage.setItem('qbank-server-session',JSON.stringify(session))
  resolve(raw());await flushPromises()
  expect(wrapper.text()).toContain('学习账号已变化')
  expect(wrapper.find('[data-contrast-group]').exists()).toBe(false)
 })
})

describe('M5 directional history reactive Vue boundary',()=>{
 it('renders wrong-choice directions, correct/skip and detail from reactive rows',async()=>{
  const r=new ContrastRound(group(),'choice',0,nextId)
  r.choose('word-b',100);r.next(101);r.choose('word-b',200);r.next(201);r.choose(null,300);r.next(301)
  const row={gid:r.gid,rev:1,updatedAt:time,payload:r.prepare(time)!.payload}
  request.mockImplementation(async(_s,path)=>{
   if(path==='/v1/sync/status')return cap
   if(path==='/v1/study/contrast/groups')return raw()
   if(String(path).startsWith('/v1/study/contrast-sessions'))return {items:[row],nextCursor:'1',hasMore:false}
   throw Error(path)
  })
  wrapper=mount(ContrastStudy,{props:{enabled:true}});await flushPromises()
  await button(wrapper,'学习历史')
  expect(wrapper.get('[data-contrast-stats]').attributes('data-objective-answered')).toBe('2')
  expect(wrapper.get('[data-contrast-stats]').attributes('data-objective-correct')).toBe('1')
  expect(wrapper.get('[data-correct-id="word-a"][data-selected-id="word-b"]').attributes('data-count')).toBe('1')
  await wrapper.get('[data-contrast-session]').trigger('click');await flushPromises()
  expect(wrapper.find('[data-contrast-detail]').exists()).toBe(true)
 })
})

describe('M6 fold route is available only on negotiated capability',()=>{
 it('does not expose on M5-only server; opens from current group when explicitly enabled',async()=>{
  let allow=false
  request.mockImplementation(async(_s,path)=>{
   if(path==='/v1/sync/status')return {...cap,studyFeatures:{...cap.studyFeatures,studyExports:allow}}
   if(path==='/v1/study/contrast/groups')return raw()
   throw Error(path)
  })
  wrapper=mount(ContrastStudy,{props:{enabled:true}});await flushPromises()
  expect(wrapper.findAll('button').some(b=>b.text()==='对折记忆纸')).toBe(false)
  allow=true
  await button(wrapper,'词组')
  await button(wrapper,'查看词组')
  await button(wrapper,'对折记忆纸')
  expect(wrapper.find('[data-fold-word="word-a"]').exists()).toBe(true)
 })
})

describe('A13 exact UTF-8 contrast budget and explicit disjoint rounds',()=>{
 function longGroup(text:string,n=80){
  const g=clone(group());g.group.source='legacy';g.questions=[];g.memberProofs={}
  const base=g.group.members[0]
  g.group.members=Array.from({length:n},(_,i)=>{
    const id='long-'+i;g.memberProofs[id]='a'.repeat(64)
    return {...base,wordId:id,sourceItemId:'source-'+i,word:'词'+i,meaning:text,comparison:'',collocation:'',example:null}
  })
  return g
 }
 it.each(['A'.repeat(14000),'汉'.repeat(14000)])('preflights actual encoded UTF-8, never counts a task twice across batches',text=>{
  const g=longGroup(text),batches=planContrastBatches(g,'self-assessment')
  expect(batches.length).toBeGreaterThan(1)
  expect(()=>new ContrastRound(g,'self-assessment',0,nextId)).toThrow('1 MiB')
  expect(()=>new ContrastRound(g,'self-assessment',0,nextId,undefined,{start:1,end:2})).toThrow('范围')
  const all:string[]=[]
  for(const b of batches){
   expect(b.bytes).toBeLessThanOrEqual(CONTRAST_PAYLOAD_LIMIT)
   const r=new ContrastRound(g,'self-assessment',0,nextId,undefined,b)
   while(!r.done){r.reveal();r.assess('unsure',0);r.next(1)}
   const s=r.prepare(time)!
   expect(new TextEncoder().encode(JSON.stringify(s.payload)).length).toBeLessThanOrEqual(b.bytes)
   expect(r.prepare(time+1)).toEqual(s)
   all.push(...s.payload.items.map(x=>x.wordId))
  }
  expect(all).toEqual(g.group.members.map(x=>x.wordId));expect(new Set(all).size).toBe(g.group.members.length)
 })
 it('accepts a worst-case budget exactly 1 MiB but one extra byte requires another explicit batch',()=>{
  const g=longGroup('A'.repeat(12000),80)
  const original=planContrastBatches(g,'self-assessment');expect(original).toHaveLength(1)
  let remaining=CONTRAST_PAYLOAD_LIMIT-original[0].bytes
  for(const m of g.group.members){const add=Math.min(remaining,16000-m.meaning.length);m.meaning+='A'.repeat(add);remaining-=add;if(!remaining)break}
  expect(remaining).toBe(0)
  const exact=planContrastBatches(g,'self-assessment');expect(exact).toHaveLength(1);expect(exact[0].bytes).toBe(CONTRAST_PAYLOAD_LIMIT)
  g.group.members[g.group.members.length-1].meaning+='A'
  expect(planContrastBatches(g,'self-assessment')).toHaveLength(2)
 })
 it('real Vue cannot start oversized catalog without explicit batch choice',async()=>{
  const g=longGroup('汉'.repeat(14000))
  request.mockImplementation(async(_s,path)=>{
   if(path==='/v1/sync/status')return cap
   if(path==='/v1/study/contrast/groups')return {source:'legacy',contentRev:3,status:'ready',groups:[g],unmappedCount:0}
   throw Error(path)
  })
  wrapper=mount(ContrastStudy,{props:{enabled:true}});await flushPromises()
  await button(wrapper,'查看词组');await button(wrapper,'揭示自评')
  expect(wrapper.findAll('[data-contrast-batch]').length).toBeGreaterThan(1)
  expect(calls('/v1/sync/push')).toHaveLength(0)
  await wrapper.get('[data-contrast-batch="2"]').trigger('click');await flushPromises()
  expect(wrapper.text()).toContain('进度 1/')
  expect(wrapper.text()).not.toContain('选择本次练习范围')
  await button(wrapper,'退出本页练习')
 })
})
