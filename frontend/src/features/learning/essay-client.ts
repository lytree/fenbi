import {loadServerSession,request,type ServerSession} from '../../shared/api/server-api'
import {assertStudyRecovery,recoveryWitness} from './study-recovery'
export type EssayAccess='editor'|'client'
export type EssayCapabilities={schemaVersion:1;scope:'essay-training-v1';enabled:boolean;serverAuthority:boolean;practice:boolean;simulation:boolean;privatePages:boolean;study:boolean;grading:boolean;recitation:boolean;statistics:boolean;studyAi:boolean;recitationQueue?:boolean}
export const essayRoot=(access:EssayAccess)=>'/v1/'+access+'/essay-attempts'
export function supportsEssay(value:unknown):value is EssayCapabilities{
 const x=value as Partial<EssayCapabilities>|null
 return !!x&&x.schemaVersion===1&&x.scope==='essay-training-v1'&&x.enabled===true&&x.serverAuthority===true&&x.practice===true&&x.simulation===true&&x.privatePages===true&&x.study===true&&x.grading===true&&x.recitation===true&&x.statistics===true
}
export async function essayCapability(session:ServerSession):Promise<EssayCapabilities|null>{
 try{const c=await request<unknown>(session,'/v1/client/essay-capabilities',{cache:'no-store'});return supportsEssay(c)?c:null}catch{return null}
}
/** Only current-account, server-published essay papers may gain a row entry. */
export async function essayPublishedPaperIds(session:ServerSession):Promise<Set<string>>{
 try{
  const catalog=await essayRequest<{learningEnabled?:boolean;papers?:unknown}>(session,'client','/catalog',{cache:'no-store'})
  const current=loadServerSession()
  if(catalog.learningEnabled!==true||!Array.isArray(catalog.papers)||!current||current.baseUrl!==session.baseUrl||current.accountId!==session.accountId||current.token!==session.token)return new Set()
  return new Set(catalog.papers.filter((p):p is {paperGid:string;publishedRevision:number}=>!!p&&typeof p.paperGid==='string'&&!!p.paperGid&&Number.isSafeInteger(p.publishedRevision)&&p.publishedRevision>0).map(p=>p.paperGid))
 }catch{return new Set()}
}
export async function essayRequest<T>(session:ServerSession,access:EssayAccess,suffix:string,init?:RequestInit):Promise<T>{
 if(access==='client'&&init?.method&&init.method.toUpperCase()!=='GET'&&recoveryWitness(session))await assertStudyRecovery(session)
 if(access==='client'){
  const current=loadServerSession()
  if(!current||current.baseUrl!==session.baseUrl||current.accountId!==session.accountId||current.token!==session.token)throw Error('学习空间已切换')
 }
 return request<T>(session,essayRoot(access)+suffix,init)
}
