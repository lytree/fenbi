import {sha256Hex} from '@fenbi/contracts/offline'
import {request,type ServerSession} from '../../shared/api/server-api'
import {activeStudyRequest,studyOwner} from './study-space'

export const STUDY_RESTORE_PAUSED='中心已恢复备份或同步代际无法确认，暂缓提交。原请求和旧记录保留，请人工核对当前中心与原备份，勿自动重放。'
export type Witness={generation:string;blocked?:boolean;acceptedHeads?:Record<string,string>;backupHash?:string}
const recent=new Map<string,Witness>()
const fresh=new Map<string,{generation:string,at:number}>()
export const keyFor=(owner:string)=>'qbank-study-recovery-v1:'+owner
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
  const current=read(owner);if(current)fresh.set(owner,{generation:current.generation,at:Date.now()})
}
export function recoveryWitness(session:ServerSession):Witness|undefined{return read(studyOwner(session))}
export const RECOVERY_ENTITIES=['calc_session','study_plan','pace_profile','pace_result','contrast_session'] as const
export interface RecoveryPending {id:string;generation:string;kind:string;key?:string;requestHash?:string;state:'unconfirmed'|'conflict';createdAt:number}
const pendingPrefix=(owner:string)=>'qbank-study-pending-v1:'+owner+':'
export function pendingStudyRequests(session:ServerSession):RecoveryPending[]{
  const owner=studyOwner(session),prefix=pendingPrefix(owner)
  const items:RecoveryPending[]=[]
  for(const key of Object.keys(localStorage)){
    if(!key.startsWith(prefix))continue
    const v=JSON.parse(localStorage.getItem(key)||'null') as RecoveryPending
    if(!v||typeof v.id!=='string'||!valid(v.generation)||!['unconfirmed','conflict'].includes(v.state))throw Error('待发元数据无法核对')
    items.push(v)
  }
  return items
}
export async function sha256Text(text:string){return sha256Hex(text)}
function rawItems(body:string):string|undefined{
  const m=/"items"\s*:\s*\[/.exec(body);if(!m)return
  const start=m.index+m[0].lastIndexOf('[');let depth=0,quoted=false,escape=false
  for(let i=start;i<body.length;i++){
    const c=body[i]
    if(quoted){if(escape)escape=false;else if(c.charCodeAt(0)===92)escape=true;else if(c.charCodeAt(0)===34)quoted=false;continue}
    if(c==='"'){quoted=true;continue}
    if(c==='[')depth++;else if(c===']'&&--depth===0)return body.slice(start,i+1)
  }
}
/** Only protocol metadata, never the fixed business body, is persisted. A lost receipt stays until manual reconciliation. */
export async function beginTrackedStudyWrite(session:ServerSession,path:string,init?:RequestInit):Promise<((response:unknown,httpStatus?:number)=>void)|undefined>{
  const owner=studyOwner(session),prior=read(owner)
  if(!prior||init?.method?.toUpperCase()!=='POST'||typeof init.body!=='string')return
  const body=init.body,parsed=JSON.parse(body)
  const learningEntities=[...RECOVERY_ENTITIES,'record','record_answer','record_item','record_tombstone','draft_answer','review_event','favorite','note']
  const isPush=path==='/v1/sync/push'&&Array.isArray(parsed.items)&&parsed.items.some((i:{entity?:string})=>learningEntities.includes(i.entity??''))
  const kind=isPush?'study-push':path==='/v1/study/exports'?'export':path==='/v1/web-state'&&typeof parsed.key==='string'&&parsed.key.startsWith('learn:')?'learning-state':path==='/v1/editor/study/contrast/save'?'contrast-editor':''
  if(!kind){if(path==='/v1/learning-package?apply=true'||/^\/v1\/study\/exports\/[^/]+\/cancel$/.test(path))await assertStudyRecovery(session);return}
  const recentCheck=fresh.get(owner);fresh.delete(owner)
  if(!recentCheck||recentCheck.generation!==prior.generation||Date.now()-recentCheck.at>100){await assertStudyRecovery(session);fresh.delete(owner)}
  if(!activeStudyRequest(session,owner)||prior.blocked)throw Error(STUDY_RESTORE_PAUSED)
  const key=new Headers(init.headers).get('Idempotency-Key')||undefined
  const raw=isPush?rawItems(body):undefined
  const hash=raw?await sha256Text(raw):undefined
  if(!activeStudyRequest(session,owner)||read(owner)?.blocked)throw Error(STUDY_RESTORE_PAUSED)
  const id=key?await sha256Text(kind+':'+key):await sha256Text(kind+':'+body)
  if(!activeStudyRequest(session,owner)||read(owner)?.blocked||read(owner)?.generation!==prior.generation)throw Error(STUDY_RESTORE_PAUSED)
  const storage=pendingPrefix(owner)+id,existing=localStorage.getItem(storage)
  const previous=existing?JSON.parse(existing) as RecoveryPending:undefined
  if(previous&&(previous.generation!==prior.generation||previous.requestHash!==hash))throw Error(STUDY_RESTORE_PAUSED)
  const v:RecoveryPending=previous||{id,generation:prior.generation,kind,key,requestHash:hash,state:'unconfirmed',createdAt:Date.now()}
  localStorage.setItem(storage,JSON.stringify(v))
  return (response:unknown,httpStatus?:number)=>{
    if(!activeStudyRequest(session,owner))return
    const r=response as {error?:{code?:string};results?:{status:string;rev?:number}[];rev?:number;jobId?:string;committed?:boolean;status?:string}
    if(httpStatus&&httpStatus>=400){
      const code=r?.error?.code
      const notAccepted=kind==='export'&&((httpStatus===503&&code==='RENDERER_UNAVAILABLE')||(httpStatus===429&&code==='QUEUE_LIMIT')||
        (httpStatus===422&&['PRECHECK_FAILED','MEDIA_UNAVAILABLE'].includes(code||''))||(!previous&&((httpStatus===400&&code==='VALIDATION_FAILED')||(httpStatus===503&&code==='FEATURE_DISABLED'))))
      if(notAccepted)localStorage.removeItem(storage)
      else if(httpStatus===409)localStorage.setItem(storage,JSON.stringify({...v,state:'conflict'}))
      return
    }
    if((kind==='study-push'&&r?.results?.length===parsed.items.length&&r.results?.every(x=>x.status==='rejected'||['applied','merged'].includes(x.status)&&Number.isSafeInteger(x.rev)&&x.rev!>0))||
       (kind==='export'&&typeof r?.jobId==='string')||(kind==='learning-state'&&Number.isSafeInteger(r?.rev)&&r.rev!>0)||(kind==='contrast-editor'&&r?.committed===true)){
      localStorage.removeItem(storage)
    }else if(r?.results?.some(x=>x.status==='conflict'))localStorage.setItem(storage,JSON.stringify({...v,state:'conflict'}))
  }
}
/** Used only by controller after independent backup and last stable-head/queue verification. */
export function acceptControlledRecovery(session:ServerSession,oldGeneration:string,newGeneration:string,heads:Record<string,string>,backupHash:string){
  const owner=studyOwner(session),prior=read(owner)
  if(!activeStudyRequest(session,owner)||!prior?.blocked||prior.generation!==oldGeneration||!valid(newGeneration)||pendingStudyRequests(session).length)throw Error(STUDY_RESTORE_PAUSED)
  const witness:Witness={generation:newGeneration,acceptedHeads:heads,backupHash}
  const storage=keyFor(owner)
  localStorage.setItem(storage,JSON.stringify(witness))
  if(localStorage.getItem(storage)!==JSON.stringify(witness))throw Error('恢复见证未确认')
  recent.set(owner,witness)
  window.dispatchEvent(new Event('qbank:study-recovery-paused'))
}

const localPendingChecks=new Set<(owner:string)=>number>()
export function registerRecoveryPending(check:(owner:string)=>number){localPendingChecks.add(check);return ()=>localPendingChecks.delete(check)}
export function recoveryLocalPending(session:ServerSession){const owner=studyOwner(session);let total=0;for(const check of localPendingChecks)total+=check(owner);return total}