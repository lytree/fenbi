import {reactive} from 'vue'
import {exam,persistExamDraft,scoreOf} from '../exam/exam'
import {loadServerSession,request,privateAnswerStatus,privateAnswerManifest,uploadPrivatePage,type PrivateAnswerManifest,type PrivateAnswerCapability,type ServerSession,ServerRequestError} from '../../shared/api/server-api'
import {assertStudyRecovery,recoveryWitness} from './study-recovery'
import type {Question} from '../../types'

type Item={recordGid?:string;questionGid:string;position:number;sourcePaperGid?:string;sourceScopeKey?:string;contentFingerprint:string;rev:number;privateSnapshotVersion?:number;sourceQuestionRev?:number}
type RemoteRecord={gid:string;paperGid:string;clientSessionId:string;status:string;sourceKey?:string;rev:number;settingsJson?:unknown;selectionJson?:unknown;items?:Item[]}
export const privatePageSession=reactive({sid:'',generation:0,enabled:false,busy:false,manifests:{} as Record<string,PrivateAnswerManifest>,hydrated:false})
export const privatePractice=()=>privatePageSession.enabled&&privatePageSession.sid===exam.sessionId&&exam.preset==='paper_practice'&&exam.settings.mode==='practice'&&!exam.settings.timingEnabled&&exam.settings.createsRecord
export function resetPrivatePageSession(sid:string,enabled=false){privatePageSession.sid=sid;privatePageSession.generation++;privatePageSession.enabled=enabled;privatePageSession.busy=false;privatePageSession.manifests={};privatePageSession.hydrated=false}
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
  if(row.gid!==privateRecordGid(sid)||row.status!=='ongoing'||row.clientSessionId!==sid||row.paperGid!==exam.paperGid||row.sourceKey!=='private-paper'||settings?.timingEnabled!==false||
      JSON.stringify(selection?.questionGids)!==JSON.stringify(exam.questions.map(q=>q.serverGid)))throw Error('已有记录并非本次非计时纸质练习，不能绑定原稿')
}
async function pushOne(s:ServerSession,key:string,item:unknown){
  const response=await request<{results:Array<{status:string;index?:number;rev?:number;value?:Item;error?:{message?:string}}> }>(s,'/v1/sync/push',{
    method:'POST',headers:{'content-type':'application/json','x-qbank-device':'web','Idempotency-Key':key},body:JSON.stringify({items:[item]})})
  const result=response.results?.[0]
  if(!result||!['applied','merged'].includes(result.status))throw Error(result?.error?.message||'原稿会话同步未确认，刷新后再试')
  if(result.index!==undefined&&result.index!==0)throw Error('原稿回执与请求不匹配')
  return result
}
/** A version is accepted only if explicitly advertised; old servers remain legacy. */
export function snapshotCapability(c:{authoritativeSnapshotVersion?:number;privateSnapshotVersion?:number}):boolean{
  const a=c.authoritativeSnapshotVersion,b=c.privateSnapshotVersion
  if(a===undefined&&b===undefined)return false
  if((a!==undefined&&a!==2)||(b!==undefined&&b!==2))throw Error('服务端原稿冻结协议版本不匹配，请更新客户端')
  return true
}
export function downloadRevision(q:Question,paperGid:string):number{
  if(!Number.isSafeInteger(q.serverQuestionRev)||q.serverQuestionRev!<=0||q.serverQuestionPaperGid!==paperGid||!q.serverGid)throw Error('缺少该题真实下载版本，请重新下载试卷后开始纸质练习；不会生成无法验证的迁移证据')
  return q.serverQuestionRev!
}
export function verifyCanonicalPrivateItem(x:Item|undefined,r:string,q:string,position:number,paper:string,sourceRev:number):Item{
  if(!x||x.recordGid!==r||x.questionGid!==q||x.position!==position||x.sourcePaperGid!==paper||x.sourceScopeKey!=='private-paper'||x.privateSnapshotVersion!==2||x.sourceQuestionRev!==sourceRev||!Number.isSafeInteger(x.rev)||x.rev<=0||!(/^[0-9a-f]{64}$/).test(x.contentFingerprint))throw Error('权威原稿冻结元数据未确认，不能挂接原稿')
  return x
}
const mixedTypes=['subjective','single','multi','judge','truefalse'] as const
/** No inference from version 2 alone: objective source freezing is a distinct advertised capability. */
export function mixedSnapshotCapability(c:PrivateAnswerCapability):boolean{
  if(c.authoritativeSnapshotQuestionTypes===undefined)return false
  if(!Array.isArray(c.authoritativeSnapshotQuestionTypes)||c.authoritativeSnapshotQuestionTypes.length!==mixedTypes.length||!mixedTypes.every(t=>c.authoritativeSnapshotQuestionTypes!.includes(t)))return false
  return snapshotCapability(c)
}
/** Explicit non-timed private practice only. Never fabricate a record for the normal exam path. */
async function ensurePrivateQuestionItem(q:Question,capabilityOverride?:PrivateAnswerCapability):Promise<{session:ServerSession;recordGid:string}>{
  const s=loadServerSession(),sid=exam.sessionId
  if(!s||!sid||!q.serverGid||!exam.paperGid||exam.questions.some(x=>!x.serverGid)||!privatePractice())throw Error('仅支持已连接服务的非计时纸质练习')
  check(s,sid);const capability=capabilityOverride??await privateAnswerStatus(s)
  if(!capability.enabled||!capability.sessionModes.includes('practice'))throw Error('当前服务未开放私有原稿收件')
  if(q.type!=='subjective'&&(!mixedSnapshotCapability(capability)||!mixedTypes.some(t=>t===q.type)))throw Error('服务未开放该题型权威冻结')
  check(s,sid)
  if(recoveryWitness(s))await assertStudyRecovery(s)
  if(!await persistExamDraft())throw Error('答卷草稿尚未确认保存，不能关联原稿')
  check(s,sid)
  const gid=privateRecordGid(sid),qgid=q.serverGid,position=exam.questions.findIndex(x=>x.serverGid===qgid)
  if(position<0)throw Error('原始题集已变化')
  const content=snapshot(q),fp=await sha(new TextEncoder().encode(JSON.stringify(content)))
  const v2=snapshotCapability(capability)
  let record=await readRecord(s,gid);check(s,sid)
  if(!record&&v2)downloadRevision(q,exam.paperGid)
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
  const authoritative=existing?existing.privateSnapshotVersion===2:v2
  if(existing&&existing.privateSnapshotVersion!==undefined&&existing.privateSnapshotVersion!==0&&existing.privateSnapshotVersion!==2)throw Error('当前原稿冻结版本不受支持，请更新客户端')
  if(authoritative){
    if(!v2)throw Error('当前服务未确认支持权威原稿冻结，请更新服务后再继续')
    const sourceRev=downloadRevision(q,exam.paperGid)
    if(existing)verifyCanonicalPrivateItem(existing,gid,qgid,position,exam.paperGid,sourceRev)
    const itemPayload={recordGid:gid,questionGid:qgid,position,sourcePaperGid:exam.paperGid,sourcePaperNameSnapshot:exam.paperName,sourceSubjectSnapshot:q.subject,sourceScopeKey:'private-paper',contentFingerprint:fp,questionSnapshot:content,privateSnapshotVersion:2,sourceQuestionRev:sourceRev}
    // An exact opt-in re-acknowledgement validates historical semantics; the server merges without modifying frozen evidence.
    const receipt=await pushOne(s,'web-private-item-v2:'+gid+':'+qgid,{entity:'record_item',gid:gid+':'+qgid,op:'upsert',baseRev:0,payload:itemPayload})
    check(s,sid);const canonical=verifyCanonicalPrivateItem(receipt.value,gid,qgid,position,exam.paperGid,sourceRev)
    if(existing&&canonical.contentFingerprint!==existing.contentFingerprint)throw Error('权威原稿冻结回执与既有快照不一致')
    record=await readRecord(s,gid);check(s,sid);if(!record)throw Error('原稿记录尚未确认')
    requireRecord(record,sid)
    const verified=verifyCanonicalPrivateItem(record.items?.find(x=>x.questionGid===qgid),gid,qgid,position,exam.paperGid,sourceRev)
    if(verified.contentFingerprint!==canonical.contentFingerprint||verified.rev!==canonical.rev||receipt.rev!==canonical.rev)throw Error('权威原稿回执与实际冻结元数据不一致')
  }else{
    // Legacy completed / created items remain exactly as originally stored. Never upgrade their evidence.
    if(existing&&(existing.position!==position||existing.contentFingerprint!==fp))throw Error('原稿定位的题面版本已变化，请先恢复原试题版本')
    if(!existing){
      await pushOne(s,'web-private-item:'+gid+':'+qgid,{entity:'record_item',gid:gid+':'+qgid,op:'upsert',baseRev:0,payload:{recordGid:gid,questionGid:qgid,position,sourcePaperGid:exam.paperGid,sourcePaperNameSnapshot:exam.paperName,sourceSubjectSnapshot:q.subject,sourceScopeKey:'private-paper',contentFingerprint:fp,questionSnapshot:content}})
      check(s,sid);record=await readRecord(s,gid)
      if(!record)throw Error('原稿记录尚未确认')
      requireRecord(record,sid)
      if(!record.items?.some(x=>x.questionGid===qgid&&x.position===position&&x.contentFingerprint===fp))throw Error('历史题面快照尚未确认')
    }
  }
  check(s,sid)
  return {session:s,recordGid:gid}
}
/** The image route stays strictly subjective, even when objective item freezing is supported. */
export async function ensurePrivateQuestionRecord(q:Question):Promise<{session:ServerSession;recordGid:string;manifest:PrivateAnswerManifest}>{
  if(q.type!=='subjective'||!q.serverGid)throw Error('仅主观题可上传私有原稿')
  const sid=exam.sessionId,{session:s,recordGid:gid}=await ensurePrivateQuestionItem(q)
  check(s,sid)
  const qgid=q.serverGid,m=await privateAnswerManifest(s,gid,qgid);check(s,sid)
  if(m.frozenAt>0)throw Error('原稿已冻结')
  privatePageSession.manifests[qgid]=m
  return {session:s,recordGid:gid,manifest:m}
}

/** New mixed-transfer evidence: freeze every real downloaded question before final submission.
 * Never call the private page endpoint for objective questions, and never alter legacy items.
 * A paper with unrelated/unsupported question types retains the ordinary submission workflow.
 */
export async function freezeMixedPrivateItems(){
  if(!privatePractice()||!exam.questions.some(q=>q.type==='subjective')||!exam.questions.some(q=>q.type!=='subjective')||exam.questions.some(q=>!mixedTypes.some(t=>t===q.type)))return
  const s=loadServerSession(),sid=exam.sessionId
  if(!s)throw Error('纸质练习需要联网核对冻结题面')
  const c=await privateAnswerStatus(s);check(s,sid)
  if(!c.enabled||!mixedSnapshotCapability(c))return
  const record=await readRecord(s,privateRecordGid(sid));check(s,sid)
  if(record){requireRecord(record,sid);if(record.items?.some(i=>i.privateSnapshotVersion!==2))return} // never upgrade legacy evidence
  for(const q of exam.questions)downloadRevision(q,exam.paperGid)
  for(const q of exam.questions){check(s,sid);await ensurePrivateQuestionItem(q,c)}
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
  const known=new Map((record.items??[]).map(x=>[x.questionGid,x]))
  const manifests:Record<string,PrivateAnswerManifest>={}
  for(const q of exam.questions.filter(x=>x.type==='subjective'&&x.serverGid&&known.has(x.serverGid))){
    const item=known.get(q.serverGid!)!
    if(item.privateSnapshotVersion===2)verifyCanonicalPrivateItem(item,gid,q.serverGid!,exam.questions.findIndex(x=>x.serverGid===q.serverGid),exam.paperGid,downloadRevision(q,exam.paperGid))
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
