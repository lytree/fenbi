import {request,type ServerSession} from '../../shared/api/server-api'
import {activeStudyRequest,studyOwner} from './study-space'

export const STUDY_RESTORE_PAUSED='中心已恢复备份或同步代际无法确认，暂缓提交。原请求和旧记录保留，请人工核对当前中心与原备份，勿自动重放。'
type Witness={generation:string;blocked?:boolean}
const recent=new Map<string,Witness>()
const keyFor=(owner:string)=>'qbank-study-recovery-v1:'+owner
const valid=(s:unknown):s is string=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
const statusFeatures=(status:unknown)=>(status as {studyFeatures?:{restoreGeneration?:unknown}}|null)?.studyFeatures
function read(owner:string):Witness|undefined{
  if(recent.get(owner)?.blocked)return recent.get(owner)
  try{
    const raw=localStorage.getItem(keyFor(owner))
    if(!raw)return recent.get(owner)
    const value=JSON.parse(raw)
    if(valid(value?.generation)){if(value.blocked)recent.set(owner,value);return value}
    return {generation:'00000000-0000-0000-0000-000000000000',blocked:true}
  }catch{return recent.get(owner)}
}
function save(owner:string,value:Witness){
  recent.set(owner,value)
  try{localStorage.setItem(keyFor(owner),JSON.stringify(value))}
  catch{recent.set(owner,{...value,blocked:true})} // without durable witness never replay across reloads
  if(recent.get(owner)?.blocked&&typeof window!=='undefined')window.dispatchEvent(new Event('qbank:study-recovery-paused'))
}
/** Protocol witness only: no answer, plan, session body or key persisted in browser storage. */
export function observeStudyGeneration(session:ServerSession,status:unknown):boolean{
  const owner=studyOwner(session)
  if(!activeStudyRequest(session,owner))return false
  const prior=read(owner),f=statusFeatures(status),generation=f?.restoreGeneration
  if(prior?.blocked)return false
  if(generation===undefined&&!prior)return true // older server, no restore metadata negotiated
  if(!valid(generation)){
    if(prior)save(owner,{...prior,blocked:true})
    else if(generation!==undefined)save(owner,{generation:'00000000-0000-0000-0000-000000000000',blocked:true})
    return false
  }
  if(prior&&prior.generation.toLowerCase()!==generation.toLowerCase()){
    save(owner,{...prior,blocked:true});return false
  }
  if(!prior)save(owner,{generation:generation.toLowerCase()})
  return !read(owner)?.blocked
}
export function studyRecoveryMessage(session:ServerSession):string{
  return read(studyOwner(session))?.blocked?STUDY_RESTORE_PAUSED:''
}
/** Re-check a known marker immediately before any fixed-request write; never reset automatically. */
export async function assertStudyRecovery(session:ServerSession,status?:unknown):Promise<void>{
  const owner=studyOwner(session)
  if(!activeStudyRequest(session,owner))throw Error('学习空间已切换')
  if(read(owner)?.blocked)throw Error(STUDY_RESTORE_PAUSED)
  const value=status!==undefined?status:read(owner)?await request<unknown>(session,'/v1/sync/status'):undefined
  if(value!==undefined&&!observeStudyGeneration(session,value))throw Error(STUDY_RESTORE_PAUSED)
  if(!activeStudyRequest(session,owner)||read(owner)?.blocked)throw Error(STUDY_RESTORE_PAUSED)
}