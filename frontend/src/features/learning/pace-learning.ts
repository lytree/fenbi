import {assertStudyRecovery,observeStudyGeneration,studyRecoveryMessage,registerRecoveryPending} from './study-recovery'
import {reactive} from 'vue'
import {loadServerSession,request,type ServerSession} from '../../shared/api/server-api'
import {activeStudyRequest,studyOwner} from './study-space'
import {studyUuid} from './study-contract'
import {adoptConfirmedExamDraft} from '../../shared/api/web-state'
import {setExamPaceLease,type ExamDraft} from '../exam/exam-draft'
import {PaceCheckpointController,servicePaceCheckpointStore,type FrozenPaceProfile,type PacePosition,type PaceDraftSnapshot} from './pace-checkpoint'
import {paceSectionTotals,type PaceCheckpoint,type PaceTarget} from '@fenbi/contracts/pace-timer'

export interface PaceVersion<T> {gid:string;rev:number;updatedAt:number;payload:T}
export interface PaceResult {
  schemaVersion:1;recordGid:string;profileSnapshot:FrozenPaceProfile;questionMap:PacePosition[];
  activeMs:number|null;navigationMs:number|null;itemTimes:{position:number;questionGid:string;durationMs:number|null}[]
}
export type PaceInitial={profileSnapshot:FrozenPaceProfile;questionMap:PacePosition[]}
interface Features {studyFeatures?:{scope?:string;entityFilter?:boolean;paceControl?:boolean;entityVersions?:Record<string,number[]>}}
export async function paceCapability(session=loadServerSession()):Promise<boolean>{
  if(!session?.accountId)return false
  const owner=studyOwner(session)
  try{
    const status=await request<Features>(session,'/v1/sync/status')
    observeStudyGeneration(session,status)
    const f=status?.studyFeatures
    return activeStudyRequest(session,owner)&&f?.scope==='study-v1'&&f.entityFilter===true&&f.paceControl===true
      && f.entityVersions?.pace_profile?.includes(1)===true&&f.entityVersions?.pace_result?.includes(1)===true
  }catch{return false}
}
export async function getPaceProfiles(session:ServerSession):Promise<PaceVersion<FrozenPaceProfile>[]>{
  const owner=studyOwner(session)
  if(!await paceCapability(session))throw Error('当前服务未开放模块控时')
  const rows=await request<PaceVersion<FrozenPaceProfile>[]>(session,'/v1/study/pace-profiles')
  if(!activeStudyRequest(session,owner)||!Array.isArray(rows))throw Error('模板读取尚未确认')
  return rows
}
type StateRow={key:string;rev:number;value:string|null}
async function serviceRows(session:ServerSession,key?:string,prefix?:string):Promise<StateRow[]>{
  const owner=studyOwner(session),rows=await request<StateRow[]>(session,'/v1/web-state'+(key?'?key='+encodeURIComponent(key):prefix?'?prefix='+encodeURIComponent(prefix):''))
  if(!activeStudyRequest(session,owner)||!Array.isArray(rows))throw Error('学习空间已切换或后端读取未确认')
  return rows
}
async function saveServiceRow(session:ServerSession,key:string,rev:number,value:string|null):Promise<number>{
  const owner=studyOwner(session)
  if(!activeStudyRequest(session,owner))throw Error('学习空间已切换')
  await assertStudyRecovery(session)
  const r=await request<{rev:number}>(session,'/v1/web-state',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key,baseRev:rev,value})})
  if(!activeStudyRequest(session,owner)||!Number.isSafeInteger(r.rev)||r.rev<1)throw Error('后端保存尚未确认')
  return r.rev
}
async function confirmedDraftRev(session:ServerSession,id:string):Promise<number>{
  return (await serviceRows(session,'learn:exam:'+id)).find(r=>r.key==='learn:exam:'+id)?.rev??0
}

export const paceRuntime=reactive({
  enabled:false,status:'closed' as 'closed'|'readonly'|'ready'|'unconfirmed'|'conflict',error:'',
  profile:null as FrozenPaceProfile|null,map:[] as PacePosition[],activeMs:0,navigationMs:0,
  itemTimes:{} as Record<string,number>,remainingMs:0,sectionName:'',warning:''
})
let current:{id:string;session:ServerSession;owner:string;controller:PaceCheckpointController;initial:Omit<PaceDraftSnapshot,'schemaVersion'|'sessionId'|'writerId'>}|null=null
let checkpointTail:Promise<unknown>=Promise.resolve()
let previousRemaining:Record<string,number>={}
let pendingFreeze:Promise<Journal>|null=null
let freezeCandidate:Journal|null=null
registerRecoveryPending(owner=>current?.owner===owner&&paceRuntime.enabled?1:0)
function refreshState(){
  if(!current){paceRuntime.enabled=false;paceRuntime.status='closed';return}
  const controller=current.controller
  paceRuntime.enabled=true;paceRuntime.status=controller.status;paceRuntime.error=controller.error||paceRuntime.error
  const frozen=controller.current?.value??current.initial
  if(controller.status==='ready'||controller.status==='unconfirmed'){
    const lease=controller.current?.value
    if(lease)setExamPaceLease(current.id,lease.writerId,lease.takeoverVersion??0)
  }
  paceRuntime.profile=frozen.profileSnapshot;paceRuntime.map=frozen.questionMap
  let snap
  try{snap=controller.snapshot()}catch{if(!activeStudyRequest(current.session,current.owner)){paceRuntime.status='conflict';paceRuntime.error='学习空间已切换'};return}
  if(snap){paceRuntime.activeMs=snap.activeMs;paceRuntime.navigationMs=snap.navigationMs;paceRuntime.itemTimes={...snap.itemTimes}}
}
function resetState(){Object.assign(paceRuntime,{enabled:false,status:'closed',error:'',profile:null,map:[],activeMs:0,navigationMs:0,itemTimes:{},remainingMs:0,sectionName:'',warning:''});previousRemaining={};pendingFreeze=null;freezeCandidate=null}
const tabWriters=new Map<string,string>()
function makeController(id:string,session:ServerSession,initial:Omit<PaceDraftSnapshot,'schemaVersion'|'sessionId'|'writerId'>){
  const owner=studyOwner(session),store=servicePaceCheckpointStore(session,id)
  const key=owner+":"+id,writer=tabWriters.get(key)??studyUuid()
  tabWriters.set(key,writer)
  current={id,session,owner,initial,controller:new PaceCheckpointController(store,id,writer,()=>performance.now(),()=>activeStudyRequest(session,owner))}
  return current
}
export async function beginPace(id:string,value:PaceInitial):Promise<void>{
  const session=loadServerSession()
  if(!session||!await paceCapability(session))throw Error('当前服务未开放模块控时')
  releasePace()
  resetState()
  const c=makeController(id,session,{...value,draftVersion:0,checkpoint:{itemTimes:{},navigationMs:0},reminders:{}})
  try{await c.controller.open(c.initial);refreshState()}
  catch(error){releasePace();resetState();throw error}
}
/** 仅有明确存量控时检查点才恢复，不因连接失败给普通考试添加新计时器。 */
export async function restorePace(id:string,questionGids:string[],known:boolean):Promise<boolean>{
  if(current?.id===id){refreshState();return true}

  const session=loadServerSession()
  if(!session?.accountId){if(!known)return false;paceRuntime.enabled=true;paceRuntime.status='conflict';paceRuntime.error='原控时学习空间不可用';return true}
  releasePace();resetState();paceRuntime.enabled=true
  try{
    const saved=await servicePaceCheckpointStore(session,id).read()
    if(!saved){
      const row=(await serviceRows(session,'learn:exam:'+id)).find(r=>r.key==='learn:exam:'+id)
      const draft=row?.value?JSON.parse(row.value) as ExamDraft:null
      if(!known&&!draft?.paceWriterId){resetState();return false}
      throw Error('原控时检查点缺失，不能猜测时长')
    }
    if(saved.value.questionMap.length!==questionGids.length||saved.value.questionMap.some((row,i)=>row.position!==i||row.questionGid!==questionGids[i]))throw Error('原考试题序已变化，无法恢复控时')
    const actualRev=await confirmedDraftRev(session,id)
    const initial={...saved.value,draftVersion:actualRev}
    const c=makeController(id,session,initial)
    await c.controller.open(initial)
    refreshState()
  }catch(error){paceRuntime.status='conflict';paceRuntime.error=String(error)}
  return true
}
/** Read the authoritative same-owner draft, not the stale startup cache. */
export async function readConfirmedPaceDraft():Promise<ExamDraft|null>{
  const c=current
  if(!c)return null
  try{
    const row=(await serviceRows(c.session,'learn:exam:'+c.id)).find(r=>r.key==='learn:exam:'+c.id)
    if(!row?.value)return null
    const draft=JSON.parse(row.value) as ExamDraft
    if(draft.sessionId!==c.id)throw Error('原考试草稿身份变化')
    if(c.controller.status==='ready'){
      await adoptConfirmedExamDraft(c.session,'exam:'+c.id,row.value,row.rev)
    }
    return draft
  }catch(e){paceRuntime.status='conflict';paceRuntime.error=String(e);return null}
}
export async function takeoverPace():Promise<ExamDraft|null>{
  if(!current)return null
  const c=current
  try{
    const draft=(await serviceRows(c.session,'learn:exam:'+c.id)).find(r=>r.key==='learn:exam:'+c.id)
    if(!draft?.value)throw Error('已确认的考试草稿不存在')
    const value=JSON.parse(draft.value) as ExamDraft
    if(value.sessionId!==c.id||!value.questionGids||value.questionGids.length!==c.initial.questionMap.length||value.questionGids.some((g,i)=>g!==c.initial.questionMap[i].questionGid))throw Error('已确认草稿题序有变化')
    const pace=await servicePaceCheckpointStore(c.session,c.id).read()
    if(!pace)throw Error('原控时检查点缺失')
    await assertStudyRecovery(c.session)
    const result=await request<{draft:StateRow;pace:StateRow}>(c.session,'/v1/web-state/pace-takeover',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId:c.id,baseRev:draft.rev,paceBaseRev:pace.rev,writerId:c.controller.writerId})
    })
    if(!activeStudyRequest(c.session,c.owner)||!result.draft.value||!result.pace.value)throw Error('接管未确认')
    const moved=JSON.parse(result.pace.value) as PaceDraftSnapshot
    c.initial={...moved,draftVersion:result.draft.rev}
    await c.controller.open(c.initial)
    await adoptConfirmedExamDraft(c.session,'exam:'+c.id,result.draft.value,result.draft.rev)
    paceRuntime.error='';refreshState();return JSON.parse(result.draft.value) as ExamDraft
  }catch(e){paceRuntime.error=String(e);refreshState();return null}
}
export const paceBlocksAnswers=()=>paceRuntime.enabled&&(paceRuntime.status==='readonly'||paceRuntime.status==='conflict'||paceRuntime.status==='closed')
export function transitionPace(target:PaceTarget){
  if(!current||paceBlocksAnswers())return
  try{current.controller.transition(target);refreshState()}catch(error){paceRuntime.error=String(error);refreshState()}
}
export function releasePace(){
  if(current){current.controller.release();current=null}
  resetState()
}
export function tickPace(position:number){
  if(!current)return
  refreshState()
  const sectionKey=paceRuntime.map[position]?.sectionKey
  const section=paceRuntime.profile?.sections.find(s=>s.key===sectionKey)
  if(!section||!paceRuntime.profile)return
  const total=paceSectionTotals(paceRuntime.itemTimes,paceRuntime.map,paceRuntime.profile.sections)[section.key]??0
  const remaining=section.budgetSec*1000-total
  paceRuntime.sectionName=section.name;paceRuntime.remainingMs=remaining
  if(paceBlocksAnswers())return
  try{
    const alarm=current.controller.warning(section.key,previousRemaining[section.key]??section.budgetSec*1000,remaining)
    previousRemaining[section.key]=remaining
    if(alarm){paceRuntime.warning=section.name+(alarm==='zero'?'预算时间已耗尽':'即将耗尽预算时间');void checkpointPace()}
  }catch(error){paceRuntime.error=String(error)}
}
export function checkpointPace():Promise<boolean>{
  const c=current
  if(!c||paceBlocksAnswers())return Promise.resolve(!paceRuntime.enabled)
  const task=checkpointTail.catch(()=>{}).then(async()=>{
    if(current!==c)return false
    try{
      const rev=await confirmedDraftRev(c.session,c.id)
      await c.controller.checkpoint(rev)
      paceRuntime.error='';refreshState();return true
    }catch(error){paceRuntime.error='控时检查点未确认：'+String(error);refreshState();return false}
  })
  checkpointTail=task
  return task
}
type Journal={
  schemaVersion:1;sessionId:string;writerId:string;takeoverVersion:number;gid:string;recordCandidate:string;recordGid?:string;
  idempotencyKey:string;payload:Omit<PaceResult,'recordGid'>;state:'waiting'|'pending'|'done'|'rejected';error?:string;newKeyOnReady?:boolean
}
const journalKey=(sessionId:string)=>'learn:pace-submit:'+sessionId
function readJournal(row:StateRow):Journal|null{
  try{const j=JSON.parse(row.value||'null') as Journal;return j?.schemaVersion===1&&j.gid&&j.sessionId&&j.idempotencyKey&&j.payload?j:null}catch{return null}
}
async function getJournal(session:ServerSession,id:string){
  const row=(await serviceRows(session,journalKey(id))).find(r=>r.key===journalKey(id))
  return row?{row,journal:readJournal(row)}:null
}
/** 成绩提交之前确认不可变计时结果和固定 UUID 的依赖日志。 */
export async function freezePaceSubmission(sessionId:string,recordCandidate:string):Promise<Journal|null>{
  const c=current
  if(!c||c.id!==sessionId){if(paceRuntime.enabled)throw Error('控时检查点尚未恢复');return null}
  if(paceBlocksAnswers())throw Error('控时未拥有写入权限')
  if(pendingFreeze)return pendingFreeze
  c.controller.transition(null)
  const task=(async()=>{
    const old=await getJournal(c.session,sessionId)
    if(old?.journal)return old.journal
    if(freezeCandidate&&freezeCandidate.sessionId===sessionId){await saveServiceRow(c.session,journalKey(sessionId),old?.row.rev??0,JSON.stringify(freezeCandidate));return freezeCandidate}
    if(!await checkpointPace())throw Error('控时检查点尚未确认')
    const rev=await confirmedDraftRev(c.session,sessionId)
    const result=await c.controller.finish(rev)
    const lease=c.controller.current!.value
    const journal:Journal={schemaVersion:1,sessionId,writerId:lease.writerId,takeoverVersion:lease.takeoverVersion??0,gid:studyUuid(),recordCandidate,idempotencyKey:studyUuid(),
      payload:{schemaVersion:1,...result},state:'waiting'}
    // 避免回执丢失后重新生成 id：内存保留原始对象，服务器也可按 key 回读。
    freezeCandidate=journal
    await saveServiceRow(c.session,journalKey(sessionId),old?.row.rev??0,JSON.stringify(journal))
    refreshState();return journal
  })()
  pendingFreeze=task
  try{return await task}catch(error){pendingFreeze=null;throw error}
}
interface PushResult {index:number;status:string;rev?:number;error?:{code?:string;message?:string}}
async function confirmParent(session:ServerSession,journal:Journal):Promise<string|null>{
  const gid=journal.recordGid||journal.recordCandidate
  try{
    const p=await request<{gid:string;clientSessionId?:string;status?:string}>(session,'/v1/records/'+encodeURIComponent(gid))
    return p?.status==='done'&&p.clientSessionId===journal.sessionId&&p.gid?p.gid:null
  }catch(error){if((error as {status?:number})?.status!==404)throw error;return null}
}
async function uploadJournal(session:ServerSession,row:StateRow,journal:Journal,confirmedGid?:string):Promise<void>{
  if(journal.state==='done'||journal.state==='rejected')return
  await assertStudyRecovery(session)
  const owner=studyOwner(session)
  const gid=confirmedGid||await confirmParent(session,journal)
  if(!gid)return
  let rev=row.rev
  if(journal.recordGid!==gid||journal.state==='waiting'||journal.newKeyOnReady){
    journal={...journal,recordGid:gid,state:'pending',newKeyOnReady:false,
      idempotencyKey:journal.newKeyOnReady?studyUuid():journal.idempotencyKey}
    rev=await saveServiceRow(session,row.key,rev,JSON.stringify(journal))
  }
  if(!activeStudyRequest(session,owner))throw Error('学习空间已切换')
  const response=await request<{results:PushResult[]}>(session,'/v1/sync/push',{
    method:'POST',headers:{'content-type':'application/json','Idempotency-Key':journal.idempotencyKey},
    body:JSON.stringify({items:[{entity:'pace_result',gid:journal.gid,baseRev:0,op:'upsert',payload:{...journal.payload,recordGid:gid}}]})
  })
  if(!activeStudyRequest(session,owner)||!Array.isArray(response?.results)||response.results.length!==1||response.results[0].index!==0)throw Error('控时结果回执尚未确认')
  const r=response.results[0]
  if(r.status==='applied'&&Number.isSafeInteger(r.rev)&&r.rev!>0){
    await saveServiceRow(session,row.key,rev,JSON.stringify({...journal,state:'done',error:undefined}))
  }else if(r.status==='rejected'){
    const code=r.error?.code||'VALIDATION_FAILED'
    await saveServiceRow(session,row.key,rev,JSON.stringify({...journal,state:code==='PARENT_NOT_READY'?'pending':'rejected',
      newKeyOnReady:code==='PARENT_NOT_READY',error:r.error?.message||code}))
  }else throw Error('控时结果未获确认')
}
export async function paceParentConfirmed(sessionId:string,recordGid:string):Promise<boolean>{
  const session=loadServerSession()
  if(!session)return false
  try{
    const found=await getJournal(session,sessionId)
    if(!found?.journal)return true
    if(!await paceCapability(session))return false
    await uploadJournal(session,found.row,found.journal,recordGid)
    return (await getJournal(session,sessionId))?.journal?.state==='done'
  }catch{return false}
}
let syncBusy=false
export async function retryPaceResults(){
  const session=loadServerSession()
  if(syncBusy||!session?.accountId)return
  syncBusy=true
  try{
    const rows=(await serviceRows(session,undefined,'learn:pace-submit:')).filter(r=>r.key.startsWith('learn:pace-submit:')&&r.value)
    if(!rows.length||!await paceCapability(session))return
    for(const row of rows){
      const j=readJournal(row)
      if(j)try{await uploadJournal(session,row,j)}catch{/* 后续同 key 重试 */}
    }
  }catch{/* 当前服务不可用，日志仍保留 */}
  finally{syncBusy=false}
}
export async function loadPaceResult(recordGid:string):Promise<{result:PaceVersion<PaceResult>|null;pending:string}>{
  const session=loadServerSession()
  if(!session?.accountId)return {result:null,pending:''}
  // Candidate hosts keep previously saved reports readable even when new starts are disabled.
  const cap=await request<Features>(session,'/v1/sync/status').catch(()=>null)
  if(cap)observeStudyGeneration(session,cap)
  if(!cap?.studyFeatures||!('paceControl' in cap.studyFeatures))return {result:null,pending:''}
  const owner=studyOwner(session)
  const rows=await request<PaceVersion<PaceResult>[]>(session,'/v1/study/pace-results?recordGid='+encodeURIComponent(recordGid))
  if(!activeStudyRequest(session,owner))return {result:null,pending:''}
  if(rows.length)return {result:rows[0],pending:''}
  const journal=(await serviceRows(session,undefined,'learn:pace-submit:')).filter(r=>r.key.startsWith('learn:pace-submit:')).map(readJournal).find(r=>r?.recordGid===recordGid||r?.recordCandidate===recordGid)
  return {result:null,pending:journal&&journal.state!=='done'&&studyRecoveryMessage(session)?studyRecoveryMessage(session):journal?.state==='rejected'?'控时结果需处理：'+(journal.error||'被拒绝'):journal&&journal.state!=='done'?'成绩已交，控时待同步':''}
}
