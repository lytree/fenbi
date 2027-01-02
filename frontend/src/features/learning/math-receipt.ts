import {loadServerSession,request,type ServerSession,type PrivateAnswerManifest} from '../../shared/api/server-api'
import {assertStudyRecovery,recoveryWitness} from './study-recovery'
export const mathRoot='/v1/client/math-attempts'
export type MathQuestion={questionGid:string;position:number;stem:string;material:string;type:'subjective'|'fill';full:number;text:string;revision:number;receivedAt:number;pages:PrivateAnswerManifest|null;result?:{earned:number;pendingReview:number;correct:number;pending:number;answer:string;analysis:string}}
export type MathAttempt={recordGid:string;paperGid:string;startedAt:number;deadlineAt:number;submittedAt:number;revision:number;serverNow:number;canReceive:boolean;questions:MathQuestion[]}
export type MathCatalog={newStartsEnabled?:boolean;papers:{gid:string;name:string;contentRev:number;durationMin:number}[];attempts:{recordGid:string;paperGid:string;name:string;startedAt:number;deadlineAt:number;submittedAt:number}[]}
export const sameMathSession=(s:ServerSession)=>{const a=loadServerSession();return !!a&&a.accountId===s.accountId&&a.token===s.token&&a.baseUrl===s.baseUrl}
export async function mathCapability(s:ServerSession):Promise<boolean>{try{const c=await request<{enabled?:boolean;resumeExisting?:boolean;schemaVersion?:number;scope?:string;serverAuthority?:boolean;privatePages?:boolean}>(s,'/v1/client/math-receipt-capabilities',{cache:'no-store'});return sameMathSession(s)&&(c?.enabled===true||c?.resumeExisting===true)&&c.schemaVersion===1&&c.scope==='math-timed-v1'&&c.serverAuthority===true&&c.privatePages===true}catch{return false}}
export async function mathCall<T>(s:ServerSession,path:string,method='GET',body?:unknown):Promise<T>{
 if(!sameMathSession(s))throw Error('学习空间已切换');if(method!=='GET'&&recoveryWitness(s))await assertStudyRecovery(s);if(!sameMathSession(s))throw Error('学习空间已切换')
 const r=await request<T>(s,mathRoot+path,{method,cache:'no-store',...(body===undefined?{}:{headers:{'content-type':'application/json'},body:JSON.stringify(body)})});if(!sameMathSession(s))throw Error('学习空间已切换');return r
}
