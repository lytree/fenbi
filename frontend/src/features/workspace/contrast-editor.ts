import {assertStudyRecovery,observeStudyGeneration} from '../learning/study-recovery'
import { request, type ServerSession } from '../../shared/api/server-api'
import { activeStudyRequest, studyOwner } from '../learning/study-space'
import { sameOriginSession, supportsContrast, validContrastMember, type ContrastMember, type ChoiceSnapshot, type ContrastCapabilities } from '../learning/contrast-study'
import { studyUuid } from '../learning/study-contract'

export interface ChoiceDefinition {
  choiceId:string;stem:string;optionMemberIds:string[];correctMemberId:string;explanation:string;confirmed:boolean;confirmationHash?:string
}
export interface ContrastGroupDefinition {
  groupGid:string;workspaceId:string;title:string;directoryId:string|null;tagIds:string[];memberIds:string[];choices:ChoiceDefinition[]
}
export interface ContrastEditorGroup {groupGid:string;rev:number;definition:ContrastGroupDefinition;projection:unknown}
export interface ContrastEditorCatalog {
  status:string;cursor:string|number;workspace:{id:string;kind:string;name:string;archived:boolean}
  folders:{id:string;workspaceId:string;parentId:string|null;name:string}[]
  labels:{id:string;workspaceId:string;name:string}[]
  chooseMembers:ContrastMember[];groups:ContrastEditorGroup[]
}
export interface ContrastEditRequest {
  action:'upsert'|'delete';groupGid:string;workspaceId:string;expectedCursor:string|number;expectedGroupRev:number
  definition?:ContrastGroupDefinition;confirmDelete?:boolean
}
export interface ConfirmationOption {choiceId:string;fingerprint:string;candidate:ChoiceSnapshot}
export interface ContrastProjection {
  group:unknown;questions:unknown[];issues:{code:string;itemId?:string}[];confirmationOptions:ConfirmationOption[]
}
export interface ContrastPreview {
  status:'ready'|'needs-confirmation'|'saved';cursor:string|number;groupRev:number;current:ContrastGroupDefinition|null;
  proposed:ContrastProjection|null;committed?:boolean
}
const copy=<T>(v:T):T=>JSON.parse(JSON.stringify(v))
const key=(v:unknown):string=>Array.isArray(v)?'['+v.map(key).join(',')+']':
  v&&typeof v==='object'?'{'+Object.keys(v as object).sort().map(k=>JSON.stringify(k)+':'+key((v as Record<string,unknown>)[k])).join(',')+'}':JSON.stringify(v)
const nonblank=(v:unknown,max:number)=>typeof v==='string'&&v.trim()!==''&&v.length<=max
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v)&&v!=='00000000-0000-0000-0000-000000000000'
const fingerprint=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const int=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0
const cursor=(v:unknown)=>typeof v==='string'&&v.length>0||int(v)
const distinct=(values:string[])=>new Set(values).size===values.length
export function validateDefinition(catalog:ContrastEditorCatalog,d:ContrastGroupDefinition):string|null{
  if(catalog.workspace.archived||catalog.workspace.kind!=='words'||d.workspaceId!==catalog.workspace.id||!uuid(d.groupGid)||!nonblank(d.title,160))return '请选择当前未归档工作集，并填写词组名称'
  if(d.directoryId!==null&&!catalog.folders.some(f=>f.id===d.directoryId&&f.workspaceId===d.workspaceId))return '目录不属于当前工作集'
  if(d.tagIds.length>100||!distinct(d.tagIds)||d.tagIds.some(id=>!catalog.labels.some(l=>l.id===id&&l.workspaceId===d.workspaceId)))return '标签不属于当前工作集或重复'
  const available=new Map(catalog.chooseMembers.map(m=>[m.sourceItemId,m]))
  if(d.memberIds.length<2||d.memberIds.length>100||!distinct(d.memberIds)||d.memberIds.some(id=>!available.has(id)))return '请选择 2 至 100 个不同的有效成员'
  if(d.choices.length>100||!distinct(d.choices.map(c=>c.choiceId)))return '选词题标识重复'
  const selected=new Set(d.memberIds)
  for(const c of d.choices){
    if(!uuid(c.choiceId)||!nonblank(c.stem,4096)||typeof c.explanation!=='string'||c.explanation.length>4096||
      c.optionMemberIds.length<2||c.optionMemberIds.length>8||!distinct(c.optionMemberIds)||
      c.optionMemberIds.some(id=>!selected.has(id))||!c.optionMemberIds.includes(c.correctMemberId))return '选词题需要正文、2 至 8 个不同成员选项与唯一正确项'
    const display=c.optionMemberIds.map(id=>available.get(id)!.word.trim())
    if(!distinct(display)||c.stem.includes(available.get(c.correctMemberId)!.word.trim()))return '选词题不能有重复显示词面或在题干直接写出正确词'
    if(c.confirmed&&!fingerprint(c.confirmationHash))return '缺少人工确认指纹，请重新预览'
  }
  return null
}
function clearConfirmations(d:ContrastGroupDefinition){
  d.choices=d.choices.map(({confirmationHash:_old,...c})=>({...c,confirmed:false}))
}
export class ContrastEditorDraft {
  catalog:ContrastEditorCatalog
  definition:ContrastGroupDefinition
  readonly original:ContrastGroupDefinition|null
  base:ContrastGroupDefinition|null
  expectedGroupRev:number
  action:'upsert'|'delete'='upsert'
  dirty=false
  preview?:ContrastPreview
  previewBody?:string
  pendingBody?:string
  constructor(catalog:ContrastEditorCatalog,existing?:ContrastEditorGroup,id:()=>string=studyUuid){
    this.catalog=copy(catalog);this.original=existing?copy(existing.definition):null;this.base=this.original?copy(this.original):null;this.expectedGroupRev=existing?.rev??0
    this.definition=existing?copy(existing.definition):{groupGid:id(),workspaceId:catalog.workspace.id,title:'',directoryId:null,tagIds:[],memberIds:[],choices:[]}
    if(!existing)this.dirty=true
  }
  mutate(edit:(d:ContrastGroupDefinition)=>void):boolean{
    if(this.pendingBody||this.action==='delete')return false
    edit(this.definition);clearConfirmations(this.definition);this.preview=undefined;this.previewBody=undefined;this.dirty=true
    return true
  }
  request():ContrastEditRequest{
    return {action:this.action,groupGid:this.definition.groupGid,workspaceId:this.definition.workspaceId,expectedCursor:this.catalog.cursor,
      expectedGroupRev:this.expectedGroupRev,...(this.action==='delete'?{confirmDelete:true}:{definition:copy(this.definition)})}
  }
  deleteConfirmed():boolean{
    if(!this.expectedGroupRev||this.pendingBody)return false
    this.action='delete';this.preview=undefined;this.previewBody=undefined;this.dirty=true;return true
  }
  validate():string|null{return this.action==='delete'?this.expectedGroupRev?null:'词组尚未保存':validateDefinition(this.catalog,this.definition)}
  requestPreview():string{
    if(this.pendingBody)throw Error('保存响应未确认，请先对照当前版本')
    const invalid=this.validate();if(invalid)throw Error(invalid)
    return JSON.stringify(this.request())
  }
  acceptPreview(body:string,response:ContrastPreview):boolean{
    if(body!==JSON.stringify(this.request())||response.cursor!==this.catalog.cursor||response.groupRev!==this.expectedGroupRev||
       !['ready','needs-confirmation'].includes(response.status))return false
    this.preview=copy(response);this.previewBody=body;return true
  }
  confirmChoice(choiceId:string):boolean{
    if(this.pendingBody||!this.preview||this.previewBody!==JSON.stringify(this.request()))return false
    const option=this.preview.proposed?.confirmationOptions?.find(c=>c.choiceId===choiceId)
    const choice=this.definition.choices.find(c=>c.choiceId===choiceId)
    if(!option||!choice||!fingerprint(option.fingerprint))return false
    choice.confirmationHash=option.fingerprint;choice.confirmed=true
    this.preview=undefined;this.previewBody=undefined;this.dirty=true;return true
  }
  prepareSave():string{
    if(this.pendingBody)return this.pendingBody
    if(!this.preview||this.preview.status!=='ready'||this.previewBody!==JSON.stringify(this.request())||
       this.preview.proposed?.issues?.length)throw Error('请完成人工确认并重新预览，确认无问题后保存')
    this.pendingBody=this.previewBody;return this.pendingBody
  }
  currentMatches(catalog:ContrastEditorCatalog):boolean{
    const found=catalog.groups.find(g=>g.groupGid===this.definition.groupGid)
    if(this.action==='delete')return !found
    return !!found&&found.rev>this.expectedGroupRev&&key(found.definition)===key(this.definition)
  }
  /** Only after explicit user selection; never auto-overwrite a changed server baseline. */
  rebase(catalog:ContrastEditorCatalog):boolean{
    if(catalog.workspace.id!==this.definition.workspaceId||catalog.workspace.archived)return false
    const found=catalog.groups.find(g=>g.groupGid===this.definition.groupGid)
    // If a formerly existing group is removed, don't resurrect it by silently rebasing to zero.
    if(this.expectedGroupRev>0&&!found)return false
    this.catalog=copy(catalog);this.base=found?copy(found.definition):null;this.expectedGroupRev=found?.rev??0
    this.pendingBody=undefined;this.preview=undefined;this.previewBody=undefined;clearConfirmations(this.definition);return true
  }
}
export interface ContrastEditorApi {
  capabilities():Promise<boolean>
  load(workspaceId:string):Promise<ContrastEditorCatalog>
  preview(body:string):Promise<ContrastPreview>
  save(body:string):Promise<ContrastPreview>
}
export function contrastEditorApi(session:ServerSession,owner=studyOwner(session)):ContrastEditorApi{
  async function call<T>(path:string,init?:RequestInit):Promise<T>{
    if(!sameOriginSession()||!activeStudyRequest(session,owner))throw Error('编辑账号或当前服务已变化')
    const v=await request<T>(session,path,init)
    if(!activeStudyRequest(session,owner))throw Error('编辑账号已变化，忽略迟到响应')
    return v
  }
  const post=(action:'preview'|'save',body:string)=>call<ContrastPreview>('/v1/editor/study/contrast/'+action,{method:'POST',headers:{'content-type':'application/json'},body})
  return {
    capabilities:async()=>{const value=await call<ContrastCapabilities>('/v1/sync/status');observeStudyGeneration(session,value);return supportsContrast(value)},
    load:async workspaceId=>{
      const c=await call<ContrastEditorCatalog>('/v1/editor/study/contrast/configurations?workspaceId='+encodeURIComponent(workspaceId))
      if(!c||!cursor(c.cursor)||c.workspace?.id!==workspaceId||!Array.isArray(c.folders)||!Array.isArray(c.labels)||
        !Array.isArray(c.groups)||!Array.isArray(c.chooseMembers)||!c.chooseMembers.every(validContrastMember))throw Error('工作集辨析配置响应不完整')
      return c
    },
    preview:body=>post('preview',body),
    save:async body=>{await assertStudyRecovery(session);return post('save',body)}
  }
}
