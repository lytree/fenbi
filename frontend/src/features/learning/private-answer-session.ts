import {reactive} from 'vue'
import {exam,persistExamDraft,scoreOf} from '../exam/exam'
import {loadServerSession,request,privateAnswerStatus,privateAnswerManifest,uploadPrivatePage,type PrivateAnswerManifest,type ServerSession,ServerRequestError} from '../../shared/api/server-api'
import {assertStudyRecovery,recoveryWitness} from './study-recovery'
import type {Question} from '../../types'

type Item={questionGid:string;position:number;contentFingerprint:string;rev:number}
type RemoteRecord={gid:string;paperGid:string;clientSessionId:string;status:string;sourceKey?:string;rev:number;settingsJson?:unknown;selectionJson?:unknown;items?:Item[]}
export const privatePageSession=reactive({sid:'',enabled:false,busy:false,manifests:{} as Record<string,PrivateAnswerManifest>,hydrated:false})
export const privatePractice=()=>privatePageSession.enabled&&privatePageSession.sid===exam.sessionId&&exam.preset==='paper_practice'&&exam.settings.mode==='practice'&&!exam.settings.timingEnabled&&exam.settings.createsRecord
export function resetPrivatePageSession(sid:string,enabled=false){privatePageSession.sid=sid;privatePageSession.enabled=enabled;privatePageSession.busy=false;privatePageSession.manifests={};privatePageSession.hydrated=false}
export function privatePageCount(q:Question):number{return privatePageSession.sid===exam.sessionId&&q.serverGid?privatePageSession.manifests[q.serverGid]?.pages.length??0:0}
export function privateRecordGid(sid:string):string{return 'web-'+sid.replace(/[^A-Za-z0-9_-]/g,'-')}
async function sha(buffer:BufferSource):Promise<string>{
  if(!crypto.subtle)throw Error('原稿完整性校验需要 HTTPS 或本机安全上下文')
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),b=>b.toString(16).padStart(2,'0')).join('')
}
function snapshot(q:Question){return {type:q.type,stem:q.stem,material:q.material,options:q.options,answer:q.answer,analysis:q.analysis,subject:q.subject,knowledge:q.knowledge,score:scoreOf(q),keywords:q.keywords,optionLayout:q.optionLayout,responseJson:q.responseJson??q.responseSpec,gradingJson:q.gradingJson??q.gradingSpec}}
function check(session:ServerSession,sid:string){
  const auth=loadServerSession()
  if(!auth||auth.token!==session.token||auth.baseUrl!==session.baseUrl||auth.accountId!==session.accountId||exam.sessionId!==sid||exam.submitted||!exam.open||!privatePractice())throw Error('当前答卷或账号已变化')
}
async function readRecord(session:ServerSession,gid:string):Promise<RemoteRecord|null>{
  try{return await request<RemoteRecord>(session,'/v1/records/'+encodeURIComponent(gid),{cache:'no-store'})}
  catch(e){if(e instanceof ServerRequestError&&e.status===404)return null;throw e}
}
function requireRecord(row:RemoteRecord,sid:string){
  const settings=typeof row.settingsJson==='string'?JSON.parse(row.settingsJson):row.settingsJson
  const selection=typeof row.selectionJson==='string'?JSON.parse(row.selectionJson):row.selectionJson
  if(row.status!=='ongoing'||row.clientSessionId!==sid||row.paperGid!==exam.paperGid||row.sourceKey!=='private-paper'||settings?.timingEnabled!==false||
      JSON.stringify(selection?.questionGids)!==JSON.stringify(exam.questions.map(q=>q.serverGid)))throw Error('已有记录并非本次非计时纸质练习，不能绑定原稿')
}
async function pushOne(s:ServerSession,key:string,item:unknown){
  const response=await request<{results:Array<{status:string;error?:{message?:string}}> }>(s,'/v1/sync/push',{
    method:'POST',headers:{'content-type':'application/json','x-qbank-device':'web','Idempotency-Key':key},body:JSON.stringify({items:[item]})})
  const result=response.results?.[0]
  if(!result||!['applied','merged'].includes(result.status))throw Error(result?.error?.message||'原稿会话同步未确认，刷新后再试')
}
/** Explicit non-timed private practice only. Never fabricate a record for the normal exam path. */
export async function ensurePrivateQuestionRecord(q:Question):Promise<{session:ServerSession;recordGid:string;manifest:PrivateAnswerManifest}>{
  const s=loadServerSession(),sid=exam.sessionId
  if(!s||!sid||q.type!=='subjective'||!q.serverGid||!exam.paperGid||exam.questions.some(x=>!x.serverGid)||!privatePractice())throw Error('仅支持已连接服务的非计时纸质练习')
  check(s,sid);const capability=await privateAnswerStatus(s)
  if(!capability.enabled||!capability.sessionModes.includes('practice'))throw Error('当前服务未开放私有原稿收件')
  check(s,sid)
  if(recoveryWitness(s))await assertStudyRecovery(s)
  if(!await persistExamDraft())throw Error('答卷草稿尚未确认保存，不能关联原稿')
  check(s,sid)
  const gid=privateRecordGid(sid),qgid=q.serverGid,position=exam.questions.findIndex(x=>x.serverGid===qgid)
  if(position<0)throw Error('原始题集已变化')
  const content=snapshot(q),fp=await sha(new TextEncoder().encode(JSON.stringify(content)))
  let record=await readRecord(s,gid);check(s,sid)
  if(!record){
    const selection={questionGids:exam.questions.map(x=>x.serverGid)}
    const recordPayload={paperGid:exam.paperGid,paperName:exam.paperName,name:exam.title,mode:'practice',status:'ongoing',scope:'paper',startedAt:exam.startedAt,submittedAt:0,durationSec:0,score:0,fullScore:exam.questions.reduce((n,x)=>n+scoreOf(x),0),correctRate:0,
      session:{schemaVersion:1,clientSessionId:sid,sessionMode:'practice',sourceType:'paper',sourceKey:'private-paper',preset:exam.preset,settings:{...exam.settings},selection,settingsJson:JSON.stringify(exam.settings),selectionJson:JSON.stringify(selection),contentFingerprint:exam.paperGid+':private-paper:'+selection.questionGids.join(','),lastPosition:0,lastSavedAt:exam.startedAt}}
    await pushOne(s,'web-private-record:'+gid,{entity:'record',gid,op:'upsert',baseRev:0,payload:recordPayload})
    check(s,sid);record=await readRecord(s,gid)
  }
  if(!record)throw Error('记录尚未确认创建')
  requireRecord(record,sid)
  const existing=record.items?.find(x=>x.questionGid===qgid)
  if(existing&&(existing.position!==position||existing.contentFingerprint!==fp))throw Error('原稿题次或题面版本已变化，当前不允许继续关联')
  if(!existing){
    await pushOne(s,'web-private-item:'+gid+':'+qgid,{entity:'record_item',gid:gid+':'+qgid,op:'upsert',baseRev:0,payload:{recordGid:gid,questionGid:qgid,position,sourcePaperGid:exam.paperGid,sourcePaperNameSnapshot:exam.paperName,sourceSubjectSnapshot:q.subject,sourceScopeKey:'private-paper',contentFingerprint:fp,questionSnapshot:content}})
    check(s,sid);record=await readRecord(s,gid)
    if(!record)throw Error('原稿记录尚未确认')
    requireRecord(record,sid)
    if(!record.items?.some(x=>x.questionGid===qgid&&x.position===position&&x.contentFingerprint===fp))throw Error('历史题面快照尚未确认')
  }
  check(s,sid)
  const m=await privateAnswerManifest(s,gid,qgid);check(s,sid)
  if(m.frozenAt>0)throw Error('原稿已冻结')
  privatePageSession.manifests[qgid]=m
  return {session:s,recordGid:gid,manifest:m}
}

/** On resume or submit, read authoritative manifests. No write, no guessing photo counts from client. */
export async function refreshPrivatePageSession(){
  if(!privatePractice())return
  const s=loadServerSession(),sid=exam.sessionId
  if(!s)throw Error('纸质练习需要联网核对原稿')
  const gid=privateRecordGid(sid),record=await readRecord(s,gid)
  check(s,sid)
  if(!record){privatePageSession.manifests={};privatePageSession.hydrated=true;return}
  requireRecord(record,sid)
  const known=new Set((record.items??[]).map(x=>x.questionGid))
  const manifests:Record<string,PrivateAnswerManifest>={}
  for(const q of exam.questions.filter(x=>x.type==='subjective'&&x.serverGid&&known.has(x.serverGid))){
    const m=await privateAnswerManifest(s,gid,q.serverGid!);check(s,sid);manifests[q.serverGid!]=m
  }
  privatePageSession.manifests=manifests;privatePageSession.hydrated=true
}

export async function receivePrivatePages(q:Question,files:File[]){
  if(privatePageSession.busy||!files.length)return
  if(files.some(f=>!['image/png','image/jpeg'].includes(f.type)||!f.size||f.size>10*1024*1024))throw Error('请使用每页不超过 10 MiB 的 PNG 或 JPEG 原稿')
  privatePageSession.busy=true;const sid=exam.sessionId
  try{
    const {session,recordGid,manifest}=await ensurePrivateQuestionRecord(q)
    let m=manifest
    // Existing missing pages are filled in order before any new pages are appended.
    const missing=Array.isArray(m.missingPages)?[...m.missingPages]:[]
    const extra=Math.max(0,files.length-missing.length),expected=m.expectedPages+extra
    if(expected>40)throw Error('最多 40 页原稿')
    for(let i=0;i<files.length;i++){
      check(session,sid);const file=files[i]!
      const stableOrder=missing[i]??(manifest.expectedPages+1+i-missing.length)
      const hash=await sha(await file.arrayBuffer());check(session,sid)
      const id='page-'+crypto.randomUUID()+'-'+hash
      try{m=await uploadPrivatePage(session,recordGid,q.serverGid!,id,m.revision,stableOrder,expected,file)}catch(error){
        const latest=await privateAnswerManifest(session,recordGid,q.serverGid!).catch(()=>null)
        if(!latest?.pages.some(x=>x.pageId===id&&x.sha256===hash&&x.order===stableOrder))throw error
        m=latest
      }
      check(session,sid);privatePageSession.manifests[q.serverGid!]=m
    }
  }finally{if(privatePageSession.sid===sid)privatePageSession.busy=false}
}
