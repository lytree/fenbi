import { reactive } from 'vue'
import { loadServerSession, request, type ServerSession } from '../../shared/api/server-api'
import { learningClientHeaders } from './learning-client'
import { activeStudyRequest, studyOwner, studySessionIdentity } from './study-space'
import { acquireStudyLease, confirmStudyRestore, applyStudyPage, applyStudyResult, listStudyQueue, releaseStudyLease, renewStudyLease, retryStudyLater, studyCursor, type StudyChange, type StudyPushResult } from './study-db'
import { STUDY_RESTORE_PAUSED,studyRecoveryMessage } from './study-recovery'
import { STUDY_ENTITY, STUDY_SCOPE, STUDY_SCHEMA_VERSION } from './study-contract'

export interface StudySyncSummary {
  busy:boolean
  capability:'unknown'|'supported'|'unsupported'
  pending:number
  conflicts:number
  rejected:number
  lastSyncAt:number
  complete:boolean
  message:string
}
export const studySyncStates=reactive(new Map<string,StudySyncSummary>())
function emptyState():StudySyncSummary{
  return {busy:false,capability:'unknown',pending:0,conflicts:0,rejected:0,lastSyncAt:0,complete:false,message:''}
}
export function studySyncState(owner=studyOwner()):StudySyncSummary{
  if(!studySyncStates.has(owner))studySyncStates.set(owner,emptyState())
  return studySyncStates.get(owner)!
}
export async function refreshStudySummary(owner=studyOwner()):Promise<void>{
  const rows=await listStudyQueue(owner), state=studySyncState(owner)
  state.pending=rows.filter(r=>r.state==='pending').length
  state.conflicts=rows.filter(r=>r.state==='conflict').length
  state.rejected=rows.filter(r=>r.state==='rejected').length
}
export function emitStudyChanged():void{
  if(typeof window!=='undefined')window.dispatchEvent(new Event('qbank:study-changed'))
}
type StatusResponse={studyFeatures?:{scope?:string;schemaVersions?:number[];entities?:string[];entityFilter?:boolean;restoreGeneration?:string;entityHeads?:Record<string,string>}}
type ChangesResponse={changes:StudyChange[];nextCursor:string;hasMore:boolean;restoreGeneration?:string;headCursor?:string;cursorAhead?:boolean;resetRequired?:boolean}
const active=new Map<string,Promise<void>>()
const lastUnsupported=new Map<string,number>()
const authBlocked=new Map<string,string>()
function supported(status:StatusResponse|null):boolean {
  const f=status?.studyFeatures
  return f?.scope===STUDY_SCOPE&&Array.isArray(f.schemaVersions)&&f.schemaVersions.includes(STUDY_SCHEMA_VERSION)
    &&Array.isArray(f.entities)&&f.entities.includes(STUDY_ENTITY)
}
async function timedRequest<T>(session:ServerSession,path:string,init?:RequestInit):Promise<T>{
  const controller=new AbortController()
  const timeout=setTimeout(()=>controller.abort(),15_000)
  try{return await request<T>(session,path,{...init,signal:controller.signal})}
  finally{clearTimeout(timeout)}
}

export function syncStudy(opts:{force?:boolean}={}):Promise<void>{
  const session=loadServerSession(), owner=studyOwner(studySessionIdentity())
  const previous=active.get(owner)
  if(previous)return previous
  const task=runStudySync(owner,session,opts.force===true).finally(()=>active.delete(owner))
  active.set(owner,task)
  return task
}
async function runStudySync(owner:string,session:ServerSession|null,force:boolean):Promise<void>{
  const state=studySyncState(owner)
  state.complete=false
  let lease:string|null=null
  try {
    await refreshStudySummary(owner)
    if(!session){state.message='未登录或登录已过期，数据仅保存在原学习空间';return}
    if(!session.accountId){state.message='账号身份尚未校验；此空间记录仅保留本机，不自动认领';return}
    if(typeof navigator!=='undefined'&&navigator.onLine===false){state.message='当前离线，本机记录待同步';return}
    if(!activeStudyRequest(session,owner))return
    if(authBlocked.get(owner)===session.token){state.message='登录已失效，待重新登录';return}
    authBlocked.delete(owner)
    if(!force&&Date.now()-(lastUnsupported.get(owner)??-Infinity)<600_000) {
      state.message='服务器版本暂不支持学习同步，本机记录已保留'
      return
    }
    lease=await acquireStudyLease(owner)
    if(!lease){state.message='其他页面正在同步，稍后自动刷新';return}
    state.busy=true
    state.message='同步中'
    const renew=async()=>{
      if(!activeStudyRequest(session,owner)||!await renewStudyLease(owner,lease!))throw new Error('学习会话已切换或其他页面已接管')
    }
    const status=await timedRequest<StatusResponse>(session,'/v1/sync/status')
    await renew()
    if(!supported(status)){
      lastUnsupported.set(owner,Date.now())
      state.capability='unsupported';state.message='服务器版本暂不支持学习同步，本机记录已保留'
      return
    }
    lastUnsupported.delete(owner);state.capability='supported'
    if(studyRecoveryMessage(session)){state.message=STUDY_RESTORE_PAUSED;return}
    const f=status.studyFeatures
    if(!await confirmStudyRestore(owner,lease,f?.restoreGeneration,f?.entityHeads?.[STUDY_ENTITY])){state.message=STUDY_RESTORE_PAUSED;return}
    // 单项作为固定批次，批次键和完整原请求一起落盘。拒绝项不阻塞其他项。
    for(const item of await listStudyQueue(owner)){
      if(item.state!=='pending'||(!force&&item.nextAttemptAt>Date.now()))continue
      await renew()
      if(f?.restoreGeneration){
        const latest=(await timedRequest<StatusResponse>(session,'/v1/sync/status')).studyFeatures
        await renew()
        if(!await confirmStudyRestore(owner,lease,latest?.restoreGeneration,latest?.entityHeads?.[STUDY_ENTITY])){state.message=STUDY_RESTORE_PAUSED;return}
      }
      try{
        const response=await timedRequest<{results?:StudyPushResult[]}>(session,'/v1/sync/push',{
          method:'POST',headers:{'content-type':'application/json',...learningClientHeaders(session),'Idempotency-Key':item.idempotencyKey},
          body:JSON.stringify({items:[{entity:STUDY_ENTITY,gid:item.gid,op:'upsert',baseRev:item.baseRev,payload:item.payload}]}),
        })
        await renew()
        if(!Array.isArray(response?.results)||response.results.length!==1||response.results[0]?.index!==0)throw new Error('同步确认结果不完整')
        const result=response.results[0]
        if(!['applied','merged','conflict','rejected'].includes(result.status)||(['applied','merged'].includes(result.status)&&(!Number.isSafeInteger(result.rev)||Number(result.rev)<1)))throw new Error('同步确认结果无效')
        await applyStudyResult(owner,lease,item,result)
      }catch(error){
        await renew()
        if(studyRecoveryMessage(session)){state.message=STUDY_RESTORE_PAUSED;return}
        const details=error as {status?:number;code?:string}
        const code=details?.status
        if(code&&code>=400&&code<500&&![401,408,429].includes(code)) {
          await applyStudyResult(owner,lease,item,{index:0,status:'rejected',error:{code:details.code||'HTTP_'+code}})
          continue
        }
        await retryStudyLater(owner,lease,item,code===401?'AUTH_REQUIRED':'NETWORK_OR_CONFIRMATION',code===401)
        if(code===401){authBlocked.set(owner,session.token);state.message='登录已失效，待重新登录';return}
        if(!code||code>=500||code===408||code===429)break // 网络故障时不把整条队列刷一遍；仍尝试下行确认可能已提交。
      }
    }
    let cursor=await studyCursor(owner)
    for(let n=0;n<200;n++){
      await renew()
      const page=await timedRequest<ChangesResponse>(session,'/v1/sync/changes?scope='+STUDY_SCOPE+(f?.entityFilter===true?'&entity='+STUDY_ENTITY:'')+'&expand=true&limit=200&cursor='+encodeURIComponent(cursor))
      await renew()
      if(!await confirmStudyRestore(owner,lease,page?.restoreGeneration??f?.restoreGeneration,page?.headCursor,page?.cursorAhead===true||page?.resetRequired===true)){state.message=STUDY_RESTORE_PAUSED;return}
      if(!Array.isArray(page?.changes)||typeof page.nextCursor!=='string'||typeof page.hasMore!=='boolean'||(page.hasMore&&page.nextCursor===cursor))throw new Error('学习增量响应不完整')
      await applyStudyPage(owner,lease,cursor,page.changes,page.nextCursor)
      cursor=page.nextCursor
      if(!page.hasMore){state.complete=true;state.lastSyncAt=Date.now();break}
    }
    state.message=state.complete?'已刷新中心学习记录':'学习增量尚未拉取完整，稍后继续'
  }catch(error){
    const status=(error as {status?:number})?.status
    if(status===401&&session)authBlocked.set(owner,session.token)
    state.message=status===401?'登录已失效，待重新登录':'学习记录尚未同步完整，本机数据已保留'
  }finally{
    if(lease)await releaseStudyLease(owner,lease).catch(()=>{})
    state.busy=false
    await refreshStudySummary(owner).catch(()=>{})
    if(state.complete&&(state.pending+state.conflicts+state.rejected)>0){state.complete=false;state.message='已刷新，但仍有学习记录待同步或确认'}
    if(studyOwner()===owner)emitStudyChanged()
  }
}

export function startStudyAutoSync(intervalMs=60_000):()=>void{
  const tick=()=>{void syncStudy()}
  const visible=()=>{if(document.visibilityState==='visible')tick()}
  const timer=setInterval(tick,intervalMs)
  window.addEventListener('online',tick)
  window.addEventListener('focus',tick)
  window.addEventListener('qbank:study-completed',tick)
  document.addEventListener('visibilitychange',visible)
  tick()
  return ()=>{
    clearInterval(timer)
    window.removeEventListener('online',tick)
    window.removeEventListener('focus',tick)
    window.removeEventListener('qbank:study-completed',tick)
    document.removeEventListener('visibilitychange',visible)
  }
}
