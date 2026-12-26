import {assertStudyRecovery,observeStudyGeneration} from './study-recovery'
import { contrastSemanticError, summarizeContrast, type ContrastPayload, type ContrastItem, type ContrastRow } from '../../../../tools/contracts/contrast-review.mjs'
import { request, loadServerSession, type ServerSession } from '../../shared/api/server-api'
import { activeStudyRequest, studyOwner } from './study-space'
import { studyUuid } from './study-contract'
import { learningClientHeaders } from './learning-client'

export type ContrastSource = 'legacy'|'workspace'
export type ContrastSession = Exclude<ContrastPayload,{deletedAt:number}>
export interface ContrastMember {
  wordId:string; sourceItemId:string; word:string; meaning:string; comparison:string; collocation:string; example?:string|null
}
export interface ContrastGroup {
  groupGid:string; contentRev:number; contentHash:string; source:ContrastSource; library:string; path:string[]; members:ContrastMember[]
}
export interface ChoiceSnapshot {
  groupGid:string; contentRev:number; contentHash:string; source:ContrastSource; wordId:string; stem:string
  options:{wordId:string;text:string}[]; correctId:string; explanation:string
}
export interface SignedChoice { choiceId:string; confirmationHash:string; proof:string; snapshot:ChoiceSnapshot }
export interface SignedGroup { group:ContrastGroup; questions:SignedChoice[]; memberProofs:Record<string,string>; explicit:boolean }
export interface ContrastCatalog { source:ContrastSource; contentRev:number; status:string; groups:SignedGroup[]; unmappedCount:number }
export interface ContrastHistoryRow {gid:string;rev:number;updatedAt:number;payload:ContrastSession}
export interface ContrastCapabilities {studyFeatures?:{scope?:string;schemaVersions?:number[];entities?:string[];entityFilter?:boolean;entityVersions?:Record<string,number[]>;contrastStudy?:boolean}}
export const supportsContrast=(c:ContrastCapabilities|null|undefined)=>c?.studyFeatures?.scope==='study-v1'&&c.studyFeatures.schemaVersions?.includes(1)===true&&
    c.studyFeatures.entityFilter===true&&c.studyFeatures.contrastStudy===true&&c.studyFeatures.entities?.includes('contrast_session')===true&&
    c.studyFeatures.entityVersions?.contrast_session?.includes(1)===true
const copy=<T>(v:T):T=>JSON.parse(JSON.stringify(v))
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)
const nonempty=(v:unknown,max:number)=>typeof v==='string'&&v.trim()!==''&&v.length<=max
const string=(v:unknown,max:number)=>typeof v==='string'&&v.length<=max
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v)&&v!=='00000000-0000-0000-0000-000000000000'
const int=(v:unknown,min=0)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min
const source=(v:unknown):v is ContrastSource=>v==='legacy'||v==='workspace'
export function validContrastMember(v:unknown):v is ContrastMember {
  return object(v)&&nonempty(v.wordId,160)&&nonempty(v.sourceItemId,160)&&nonempty(v.word,1024)&&
    nonempty(v.meaning,16000)&&string(v.comparison,16000)&&string(v.collocation,16000)&&
    (v.example==null||string(v.example,16000))
}
function choiceOptionsValid(v:unknown,correctId:unknown,stem:unknown):v is ChoiceSnapshot['options'] {
  if(!Array.isArray(v)||v.length<2||v.length>8||!nonempty(stem,4096)||typeof stem!=='string')return false
  const words=new Set<string>(),texts=new Set<string>()
  let answer=''
  for(const o of v){
    if(!object(o)||typeof o.wordId!=='string'||typeof o.text!=='string'||!nonempty(o.wordId,160)||!nonempty(o.text,1024)||
       words.has(o.wordId)||texts.has(o.text.trim()))return false
    words.add(o.wordId);texts.add(o.text.trim())
    if(o.wordId===correctId)answer=o.text.trim()
  }
  return answer!==''&&!stem.includes(answer)
}
export function assertSignedGroup(raw:unknown):SignedGroup {
  if(!object(raw)||!object(raw.group)||!Array.isArray(raw.questions)||!object(raw.memberProofs)||typeof raw.explicit!=='boolean')throw Error('辨析词组格式无效')
  const g=raw.group
  if(!uuid(g.groupGid)||!int(g.contentRev)||!hash(g.contentHash)||!source(g.source)||!nonempty(g.library,1024)||
    !Array.isArray(g.path)||!g.path.every(x=>nonempty(x,1024))||!Array.isArray(g.members)||g.members.length<2||
    g.members.length>1000||!g.members.every(validContrastMember))throw Error('辨析词组缺少稳定成员或版本')
  const ids=new Set<string>(),sourceIds=new Set<string>()
  for(const m of g.members){
    if(ids.has(m.wordId)||sourceIds.has(m.sourceItemId)||!Object.prototype.hasOwnProperty.call(raw.memberProofs,m.wordId)||!hash(raw.memberProofs[m.wordId]))throw Error('词组成员标识重复或缺少当前版本签名')
    ids.add(m.wordId);sourceIds.add(m.sourceItemId)
  }
  if(g.source==='legacy'&&raw.questions.length)throw Error('旧词库只允许对照与自评')
  const choiceIds=new Set<string>()
  for(const q of raw.questions){
    if(!object(q)||!uuid(q.choiceId)||typeof q.choiceId!=='string'||choiceIds.has(q.choiceId)||!hash(q.confirmationHash)||!hash(q.proof)||!object(q.snapshot))throw Error('选词题缺少人工确认凭据')
    const s=q.snapshot
    if(s.groupGid!==g.groupGid||s.contentRev!==g.contentRev||s.contentHash!==g.contentHash||s.source!==g.source||
       typeof s.wordId!=='string'||s.correctId!==s.wordId||!ids.has(s.wordId)||!nonempty(s.stem,4096)||!string(s.explanation,4096)||
       !choiceOptionsValid(s.options,s.correctId,s.stem)||!s.options.every(o=>ids.has(o.wordId)))throw Error('选词题未通过版本、成员及唯一答案检查')
    choiceIds.add(q.choiceId)
  }
  return copy(raw as unknown as SignedGroup)
}
export function assertContrastCatalog(raw:unknown):ContrastCatalog {
  if(!object(raw)||!source(raw.source)||!int(raw.contentRev)||!nonempty(raw.status,100)||!Array.isArray(raw.groups)||!int(raw.unmappedCount))throw Error('辨析目录响应无效')
  const seen=new Set<string>()
  const groups=raw.groups.map(assertSignedGroup)
  for(const b of groups){
    if(b.group.source!==raw.source||seen.has(b.group.groupGid))throw Error('辨析目录来源混合或标识重复')
    seen.add(b.group.groupGid)
  }
  return {...copy(raw as unknown as ContrastCatalog),groups}
}
export function assertContrastHistoryPayload(raw:unknown):ContrastSession {
  if(!object(raw)||raw.schemaVersion!==1||!int(raw.finishedAt,1)||!uuid(raw.groupGid)||!source(raw.source)||!int(raw.contentRev)||!hash(raw.contentHash)||
    !Array.isArray(raw.items)||raw.items.length<1||raw.items.length>1000||'deletedAt'in raw)throw Error('辨析历史内容无效')
  for(const i of raw.items){
    if(!object(i)||!uuid(i.itemId)||!nonempty(i.wordId,160)||!(i.durationMs===null||int(i.durationMs))||
       !object(i.snapshot)||!hash(i.snapshot.proof))throw Error('辨析历史题次无效')
    const s=i.snapshot
    if(i.mode==='choice'){
      if(!uuid(s.choiceId)||!hash(s.confirmationHash)||!choiceOptionsValid(s.options,i.correctId,s.stem)||!string(s.explanation,4096)||
         !(i.selectedId===null||nonempty(i.selectedId,160)))throw Error('历史选词快照无效')
    }else if(i.mode==='self-assessment'){
      if(!validContrastMember(s.reveal)||!['known','unsure'].includes(String(s.value)))throw Error('历史自评快照无效')
    }else throw Error('未知辨析题次模式')
  }
  const p=copy(raw as unknown as ContrastSession)
  if(contrastSemanticError(p))throw Error('辨析历史版本或题次不一致')
  return p
}
export function historySummary(rows:ContrastHistoryRow[],spaceKey:string){
  return summarizeContrast(rows.map(r=>({spaceKey,gid:r.gid,payload:copy(r.payload)} satisfies ContrastRow)))
}

type Task={kind:'self';member:ContrastMember}|{kind:'choice';choice:SignedChoice}
export interface ContrastRecommendation {groupGid:string;source:ContrastSource;contentRev:number;contentHash:string;quantity:number;contrastMode:'self-assessment'}
export type ContrastMode='self-assessment'|'choice'|'mixed'
export const CONTRAST_PAYLOAD_LIMIT=1_048_576
const bytes=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).length
const MAX_UTC=253_402_300_799_999
function tasksFor(group:SignedGroup,mode:ContrastMode):Task[]{
  const tasks:Task[]=[]
  if(mode!=='choice')tasks.push(...group.group.members.map(member=>({kind:'self' as const,member})))
  if(mode!=='self-assessment')tasks.push(...group.questions.map(choice=>({kind:'choice' as const,choice})))
  return tasks
}
function envelope(group:SignedGroup,items:ContrastItem[],finishedAt:number){
  const {source,groupGid,contentRev,contentHash}=group.group
  return {schemaVersion:1 as const,finishedAt,source,groupGid,contentRev,contentHash,items}
}
const MAX_ID='ffffffff-ffff-ffff-ffff-ffffffffffff'
function worstItem(group:SignedGroup,task:Task):ContrastItem{
  if(task.kind==='self'){
    const m=task.member
    return {itemId:MAX_ID,wordId:m.wordId,mode:'self-assessment',correctId:null,selectedId:null,durationMs:Number.MAX_SAFE_INTEGER,
      snapshot:{word:m.word,reveal:copy(m),value:'unsure',proof:group.memberProofs[m.wordId]}}
  }
  const {choiceId,confirmationHash,proof,snapshot}=task.choice
  const selectedId=snapshot.options.reduce<string|null>((best,o)=>bytes(o.wordId)>bytes(best)?o.wordId:best,null)
  return {itemId:MAX_ID,wordId:snapshot.wordId,mode:'choice',correctId:snapshot.correctId,selectedId,durationMs:Number.MAX_SAFE_INTEGER,
    snapshot:{...copy(snapshot),choiceId,confirmationHash,proof}}
}
export interface ContrastBatch {start:number;end:number;bytes:number}
/** Contiguous, disjoint task slices. Budget includes the real payload JSON structure, escaping and UTF-8 bytes. */
export function planContrastBatches(group:SignedGroup,mode:ContrastMode,quantity?:number):ContrastBatch[]{
  const tasks=tasksFor(group,mode)
  if(quantity!==undefined){
    if(mode!=='self-assessment'||!int(quantity,1)||quantity>tasks.length||quantity>1000)throw Error('推荐数量已变化，请重新选择词组')
    tasks.splice(quantity)
  }
  const base=bytes(envelope(group,[],MAX_UTC)),batches:ContrastBatch[]=[]
  let start=0,total=base
  tasks.forEach((task,index)=>{
    const size=bytes(worstItem(group,task))
    if(base+size>CONTRAST_PAYLOAD_LIMIT)throw Error('单项内容已超出 1 MiB，请先缩小词条内容')
    if(index-start>=1000||total+size+(index===start?0:1)>CONTRAST_PAYLOAD_LIMIT){
      batches.push({start,end:index,bytes:total});start=index;total=base
    }
    total+=size+(index===start?0:1)
  })
  if(tasks.length>start)batches.push({start,end:tasks.length,bytes:total})
  return batches
}
export interface PendingContrastSubmission { gid:string;key:string;body:string;payload:ContrastSession }
export class ContrastRound {
  readonly gid:string
  readonly group:SignedGroup
  readonly tasks:Task[]
  readonly mode:ContrastMode
  private id:()=>string
  private items:ContrastItem[]=[]
  private prepared?:PendingContrastSubmission
  index=0
  revealed=false
  answered=false
  private started=0
  constructor(group:SignedGroup,mode:ContrastMode,now:number,id:()=>string=studyUuid,quantity?:number,range?:Pick<ContrastBatch,'start'|'end'>){
    this.group=assertSignedGroup(group);this.gid=id();this.id=id;this.mode=mode
    if(!uuid(this.gid))throw Error('无效场次标识')
    this.tasks=tasksFor(this.group,mode)
    if(quantity!==undefined){
      if(mode!=='self-assessment'||!int(quantity,1)||quantity>this.tasks.length||quantity>1000)throw Error('推荐数量已变化，请重新选择词组')
      this.tasks.splice(quantity)
    }
    const batches=planContrastBatches(this.group,mode,quantity)
    if(range){
      if(!batches.some(b=>b.start===range.start&&b.end===range.end))throw Error('分场范围已变化，请重新选择')
      this.tasks.splice(range.end);this.tasks.splice(0,range.start)
    }else if(batches.length>1)throw Error('词组超出 1 MiB 或 1000 项，请缩小范围或按同一版本分场练习')
    if(!this.tasks.length||this.tasks.length>1000)throw Error('当前组没有可练习内容或超出场次限制')
    this.started=now
  }
  get current(){return this.tasks[this.index]}
  get done(){return this.index>=this.tasks.length}
  get count(){return this.items.filter(i=>i.mode==='self-assessment'||i.selectedId!==null).length}
  get responses(){return copy(this.items)}
  get submission(){return this.prepared?copy(this.prepared):undefined}
  reveal():boolean{
    if(this.done||this.answered||this.prepared||this.current?.kind!=='self')return false
    this.revealed=true;return true
  }
  private duration(now:number){return Number.isFinite(now)&&Number.isFinite(this.started)&&now>=this.started?Math.min(Number.MAX_SAFE_INTEGER,Math.round(now-this.started)):null}
  assess(value:'known'|'unsure',now:number):boolean{
    if(this.done||!this.revealed||this.answered||this.prepared||this.current?.kind!=='self'||!['known','unsure'].includes(value))return false
    const m=this.current.member
    this.items.push({itemId:this.id(),wordId:m.wordId,mode:'self-assessment',correctId:null,selectedId:null,durationMs:this.duration(now),
      snapshot:{word:m.word,reveal:copy(m),value,proof:this.group.memberProofs[m.wordId]}})
    this.answered=true;return true
  }
  choose(selectedId:string|null,now:number):boolean{
    if(this.done||this.answered||this.prepared||this.current?.kind!=='choice')return false
    const {choiceId,confirmationHash,proof,snapshot}=this.current.choice
    if(selectedId!==null&&!snapshot.options.some(x=>x.wordId===selectedId))return false
    this.items.push({itemId:this.id(),wordId:snapshot.wordId,mode:'choice',correctId:snapshot.correctId,selectedId,durationMs:this.duration(now),
      snapshot:{...copy(snapshot),choiceId,confirmationHash,proof}})
    this.answered=true;this.revealed=true;return true
  }
  next(now:number):boolean{
    if(this.done||this.prepared||(!this.answered&&this.current?.kind!=='self'))return false
    // 仅浏览/揭示词面没有主动自评，不生成题次，不增加学习数量。
    this.index++;this.revealed=false;this.answered=false;this.started=now;return true
  }
  prepare(finishedAt:number):PendingContrastSubmission|null{
    if(this.prepared)return copy(this.prepared)
    if(!this.items.length)return null
    const {source,groupGid,contentRev,contentHash}=this.group.group
    const payload:ContrastSession=assertContrastHistoryPayload({schemaVersion:1,finishedAt,source,groupGid,contentRev,contentHash,items:copy(this.items)})
    if(bytes(payload)>CONTRAST_PAYLOAD_LIMIT)throw Error('冻结场次超过 1 MiB，未发送或记录，请缩小范围后重练')
    const body=JSON.stringify({items:[{entity:'contrast_session',gid:this.gid,op:'upsert',baseRev:0,payload}]})
    this.prepared={gid:this.gid,key:this.id(),body,payload}
    return copy(this.prepared)
  }
}

export interface ContrastApi {
  capabilities():Promise<ContrastCapabilities>
  groups():Promise<ContrastCatalog>
  history():Promise<ContrastHistoryRow[]>
  push(submission:PendingContrastSubmission):Promise<{rev:number}>
}
/** Independently mountable; only current same-origin authenticated account.No new persistent browser stores. */
export function sameOriginSession():ServerSession|null {
  const session=loadServerSession()
  if(!session?.accountId)return null
  try { const url=new URL(session.baseUrl)
    return url.origin===location.origin&&['','/'].includes(url.pathname)&&!url.username&&!url.password&&!url.search&&!url.hash?session:null
  } catch{return null}
}
export function contrastApi(session:ServerSession,owner=studyOwner(session)):ContrastApi {
  async function call<T>(path:string,init?:RequestInit):Promise<T>{
    if(!sameOriginSession()||!activeStudyRequest(session,owner))throw Error('学习空间已经变化，未发送请求')
    const value=await request<T>(session,path,init)
    if(!activeStudyRequest(session,owner))throw Error('学习空间已经变化，忽略迟到响应')
    return value
  }
  return {
    capabilities:async()=>{const value=await call<ContrastCapabilities>('/v1/sync/status');observeStudyGeneration(session,value);return value},
    groups:async()=>assertContrastCatalog(await call('/v1/study/contrast/groups')),
    history:async()=>{
      let cursor='0';const seen=new Set<string>();const all:ContrastHistoryRow[]=[]
      for(let page=0;page<10000;page++){
        const response=await call<{items:unknown[];nextCursor:string;hasMore:boolean}>('/v1/study/contrast-sessions?cursor='+encodeURIComponent(cursor)+'&limit=200')
        if(!response||!Array.isArray(response.items)||typeof response.nextCursor!=='string'||typeof response.hasMore!=='boolean')throw Error('辨析历史页不完整')
        for(const value of response.items){
          if(!object(value)||typeof value.gid!=='string'||!uuid(value.gid)||seen.has(value.gid.toLowerCase())||!int(value.rev,1)||!int(value.updatedAt))throw Error('辨析历史标识或版本重复')
          seen.add(value.gid.toLowerCase());all.push({gid:value.gid,rev:Number(value.rev),updatedAt:Number(value.updatedAt),payload:assertContrastHistoryPayload(value.payload)})
        }
        if(!response.hasMore)return all.sort((a,b)=>b.payload.finishedAt-a.payload.finishedAt||a.gid.localeCompare(b.gid))
        if(response.nextCursor===cursor)throw Error('辨析历史游标没有推进')
        cursor=response.nextCursor
      }
      throw Error('辨析历史页数超限')
    },
    push:async submission=>{
      await assertStudyRecovery(session)
      const result=await call<{results:{index:number;status:string;rev?:number;error?:{code?:string;message?:string}}[]}>('/v1/sync/push',{
        method:'POST',headers:{'content-type':'application/json','Idempotency-Key':submission.key,...learningClientHeaders(session)},body:submission.body
      })
      const row=result?.results?.[0]
      if(result?.results?.length!==1||row?.index!==0||row.status!=='applied'||!int(row.rev,1))throw Error(row?.error?.message||row?.error?.code||'提交未获服务确认，请重试同一请求')
      return {rev:Number(row.rev)}
    }
  }
}
