import {assertStudyRecovery} from './study-recovery'
import {request,type ServerSession} from '../../shared/api/server-api'
import {activeStudyRequest,studyOwner} from './study-space'
import {studyUuid} from './study-contract'

export type StudyPaperTemplate='redo-paper'|'review-book'
export type StudyExportTemplate=StudyPaperTemplate|'fold-memorization'
export interface StudyExportRef {recordGid:string;recordRev:number;position:number;questionGid:string;contentRev:number;snapshotFingerprint:string;useCurrentIfMissing?:boolean}
export interface StudyFoldRef {source:'legacy'|'workspace';groupGid:string;contentRev:number;contentHash:string;wordId:string}
export interface StudyPaperRequest {template:StudyPaperTemplate;templateVersion:'study-redo-v1';refs:StudyExportRef[];options:{includePersonalNotes:false}}
export interface StudyFoldRequest {template:'fold-memorization';templateVersion:'study-fold-v1';refs:StudyFoldRef[];options:{includePersonalNotes:false}}
export type StudyExportRequest=StudyPaperRequest|StudyFoldRequest
export interface StudyExportIssue {index:number;code:string}
export interface StudyExportPreflight {ready:boolean;issues:StudyExportIssue[];itemCount:number;template:StudyExportTemplate;templateVersion:string}
export interface StudyExportJob {jobId:string;template:StudyExportTemplate;templateVersion:string;status:'queued'|'rendering'|'ready'|'failed'|'cancelled'|'expired';createdAt:number;expiresAt:number;pageCount:number|null;errorCode?:string|null;replayed?:boolean}

export function makeStudyExportRequest(template:StudyPaperTemplate,refs:readonly StudyExportRef[]):StudyPaperRequest {
  if(template!=='redo-paper'&&template!=='review-book')throw Error('当前模板尚未开放')
  if(refs.length<1||refs.length>1000)throw Error('请选择 1–1000 个题次')
  const seen=new Set<string>()
  const items=refs.map(r=>{
    if(!r.recordGid||r.recordGid.length>256||!r.questionGid||r.questionGid.length>256||!Number.isSafeInteger(r.recordRev)||r.recordRev<1||
      !Number.isSafeInteger(r.contentRev)||r.contentRev<0||!Number.isSafeInteger(r.position)||r.position<0||!/^[a-f\d]{64}$/i.test(r.snapshotFingerprint))
      throw Error('历史快照标识、版本或题序缺失')
    const identity=JSON.stringify([r.recordGid,r.position])
    if(seen.has(identity))throw Error('重复选择同一题次')
    seen.add(identity)
    // Do not transmit personal notes, user-entered paths, answer or arbitrary options.
    return {recordGid:r.recordGid,recordRev:r.recordRev,position:r.position,questionGid:r.questionGid,
      contentRev:r.contentRev,snapshotFingerprint:r.snapshotFingerprint,useCurrentIfMissing:r.useCurrentIfMissing===true}
  })
  return {template,templateVersion:'study-redo-v1',refs:items,options:{includePersonalNotes:false}}
}
export function makeStudyFoldRequest(refs:readonly StudyFoldRef[]):StudyFoldRequest {
  if(refs.length<1||refs.length>1000)throw Error('请选择 1–1000 个词条')
  const seen=new Set<string>()
  const items=refs.map(r=>{
    if(!['legacy','workspace'].includes(r.source)||!r.groupGid||r.groupGid.length>256||!Number.isSafeInteger(r.contentRev)||r.contentRev<0||
      !/^[a-f\d]{64}$/i.test(r.contentHash)||!r.wordId||r.wordId.length>160)throw Error('词组快照标识或版本无效')
    const identity=JSON.stringify([r.source,r.groupGid,r.wordId])
    if(seen.has(identity))throw Error('重复选择同一组词条')
    seen.add(identity)
    return {source:r.source,groupGid:r.groupGid,contentRev:r.contentRev,contentHash:r.contentHash,wordId:r.wordId}
  })
  return {template:'fold-memorization',templateVersion:'study-fold-v1',refs:items,options:{includePersonalNotes:false}}
}
export function supportsStudyExports(capability:unknown):boolean {
  return (capability as {studyFeatures?:{studyExports?:unknown}}|null)?.studyFeatures?.studyExports===true
}


function jobPath(gid:string){
  if(!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(gid))throw Error('导出作业标识无效')
  return '/v1/study/exports/'+gid
}
export class StudyExportClient {
  private readonly owner:string
  private fixed:{body:string;key:string}|null=null
  constructor(private readonly session:ServerSession){
    if(!session.accountId)throw Error('请先确认学习账号')
    this.owner=studyOwner(session)
  }
  private active(){
    if(!activeStudyRequest(this.session,this.owner))throw Error('学习空间已切换')
  }
  async preflight(value:StudyExportRequest){
    this.active()
    if(value.template==='fold-memorization'&&new URL(this.session.baseUrl).origin!==window.location.origin)throw Error('请登录当前学习空间')
    const result=await request<StudyExportPreflight>(this.session,'/v1/study/exports/preflight',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)})
    this.active();return result
  }
  get pending(){return !!this.fixed}
  async create(value:StudyExportRequest){
    this.active()
    if(value.template==='fold-memorization'&&new URL(this.session.baseUrl).origin!==window.location.origin)throw Error('请登录当前学习空间')
    await assertStudyRecovery(this.session)
    const body=JSON.stringify(value)
    if(this.fixed&&this.fixed.body!==body)throw Error('之前的作业创建尚未确认，请先重试原请求')
    const retrying=!!this.fixed
    this.fixed??={body,key:studyUuid()}
    try{
      const result=await request<StudyExportJob>(this.session,'/v1/study/exports',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':this.fixed.key},body:this.fixed.body})
      this.active()
      jobPath(result.jobId);this.fixed=null
      return result
    }catch(e){
      // These specific server outcomes happen AFTER the receipt lookup. Generic HTTP status,
      // proxy/network failures, and storage errors do not prove absence of an accepted job.
      const {status,code}=e as {status?:number;code?:string}
      const rejectedAfterReplay=(status===503&&code==='RENDERER_UNAVAILABLE')||
        (status===429&&code==='QUEUE_LIMIT')||(status===422&&['PRECHECK_FAILED','MEDIA_UNAVAILABLE'].includes(code||''))
      // Feature/validation checks happen before receipt lookup: after a lost response, they cannot
      // disprove prior acceptance. Only release those on the initial attempt.
      const initialRejection=!retrying&&((status===400&&code==='VALIDATION_FAILED')||(status===503&&code==='FEATURE_DISABLED'))
      if(rejectedAfterReplay||initialRejection)this.fixed=null
      throw e
    }
  }
  async read(gid:string){this.active();const value=await request<StudyExportJob>(this.session,jobPath(gid));this.active();return value}
  async cancel(gid:string){this.active();const value=await request<StudyExportJob>(this.session,jobPath(gid)+'/cancel',{method:'POST'});this.active();return value}
  async artifact(gid:string,page?:number){
    this.active()
    if(page!==undefined&&(!Number.isSafeInteger(page)||page<1||page>500))throw Error('页码无效')
    const path=jobPath(gid)+(page===undefined?'/pdf':'/pages/'+page)
    const response=await fetch(this.session.baseUrl+path,{redirect:'error',headers:{Authorization:'Bearer '+this.session.token}})
    this.active()
    if(!response.ok)throw Error(response.status===410?'作业已过期，请重新生成':'文件尚未就绪或无访问权限')
    const mime=page===undefined?'application/pdf':'image/svg+xml'
    if(!(response.headers.get('Content-Type')||'').toLowerCase().startsWith(mime))throw Error('文件类型错误')
    const size=Number(response.headers.get('Content-Length')||0),limit=page===undefined?100*1024*1024:10*1024*1024
    if(size>limit)throw Error('文件超过页面预览限制')
    const blob=await response.blob();this.active()
    if(!blob.size||blob.size>limit)throw Error('文件大小无效')
    return blob
  }
}
