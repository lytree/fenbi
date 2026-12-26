import {loadServerSession,request,type ServerSession} from '../../shared/api/server-api'
import {assertStudyRecovery,recoveryWitness} from './study-recovery'
const root='/v1/private-answer-packages'
const zip='application/zip'
const MAX=101*1024*1024
export interface PrivatePackageStatus {enabled:boolean;schemaVersion:number;archiveType:string;maxArchiveBytes:number;requiresExistingFrozenCommitment:boolean;requiresSameAccountId:boolean;explicitImport:boolean}
export interface PrivatePackagePreview {packageSha256:string;recordGid:string;questionGid:string;expectedPages:number;missingPages:number[];pageCount:number;totalBytes:number;restorablePages:number;existingPages:number}
export interface PreparedPrivatePackage {file:File;sha:string;preview:PrivatePackagePreview;session:ServerSession}
export const samePrivatePackageSession=(a:ServerSession)=>{const b=loadServerSession();return !!b&&b.token===a.token&&b.baseUrl===a.baseUrl&&b.accountId===a.accountId}
function validSession(s:ServerSession){if(!samePrivatePackageSession(s))throw Error('当前账户或服务已变化，请重新预检')}
export async function sha256(data:ArrayBuffer){if(!crypto.subtle)throw Error('文件校验需要 HTTPS 或本机安全环境');return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),x=>x.toString(16).padStart(2,'0')).join('')}
export async function privatePackageStatus(s:ServerSession):Promise<PrivatePackageStatus|null>{
 validSession(s);const c=await request<PrivatePackageStatus>(s,root+'/status',{cache:'no-store'});validSession(s)
 return c?.enabled&&c.schemaVersion===1&&c.archiveType==='fenbi-private-answer-pages'&&c.requiresExistingFrozenCommitment===true&&c.requiresSameAccountId===true&&c.explicitImport===true&&Number.isSafeInteger(c.maxArchiveBytes)&&c.maxArchiveBytes>0&&c.maxArchiveBytes<=MAX?c:null
}
function validPreview(p:PrivatePackagePreview,r:string,q:string,sha:string){if(!p||p.packageSha256!==sha||p.recordGid!==r||p.questionGid!==q||!Number.isInteger(p.expectedPages)||p.expectedPages<1||p.expectedPages>40||!Array.isArray(p.missingPages)||!Number.isInteger(p.pageCount)||p.pageCount<1||p.pageCount>p.expectedPages||!Number.isInteger(p.restorablePages)||p.restorablePages<0||!Number.isInteger(p.existingPages)||p.existingPages<0||p.restorablePages+p.existingPages!==p.pageCount||!Number.isSafeInteger(p.totalBytes)||p.totalBytes<=0)throw Error('预检结果与本题、文件或冻结原稿不一致，未进行恢复')}
export async function previewPrivatePackage(s:ServerSession,r:string,q:string,file:File,capability:PrivatePackageStatus):Promise<PreparedPrivatePackage>{
 validSession(s);if(!capability.enabled||!file.name.toLowerCase().endsWith('.zip')||file.size<=0||file.size>Math.min(MAX,capability.maxArchiveBytes))throw Error('请选择大小符合限制的专用 ZIP 原稿包')
 const bytes=await file.arrayBuffer(),sha=await sha256(bytes);validSession(s)
 const preview=await request<PrivatePackagePreview>(s,root+'/preview',{method:'POST',headers:{'content-type':zip},body:bytes,cache:'no-store'});validSession(s);validPreview(preview,r,q,sha)
 return {file,sha,preview,session:s}
}
export async function restorePrivatePackage(prepared:PreparedPrivatePackage,r:string,q:string):Promise<PrivatePackagePreview>{
 const {session:s,file,sha,preview}=prepared;validSession(s);validPreview(preview,r,q,sha)
 const bytes=await file.arrayBuffer();if(await sha256(bytes)!==sha)throw Error('文件内容已变化，请重新预检')
 if(recoveryWitness(s))await assertStudyRecovery(s);validSession(s)
 const result=await request<PrivatePackagePreview>(s,root+'/import',{method:'POST',headers:{'content-type':zip,'X-Private-Package-Sha256':sha},body:bytes,cache:'no-store'});validSession(s)
 if(!result||result.packageSha256!==sha||result.recordGid!==r||result.questionGid!==q)throw Error('恢复回执未确认，请重新预检，不自动重发')
 return result
}
export async function exportPrivatePackage(s:ServerSession,r:string,q:string,capability:PrivatePackageStatus):Promise<Blob>{
 validSession(s);if(!capability.enabled)throw Error('当前服务未开启专用原稿包')
 const response=await fetch(s.baseUrl+root+'/export/'+encodeURIComponent(r)+'/'+encodeURIComponent(q),{method:'POST',cache:'no-store',redirect:'error',headers:{accept:zip,authorization:'Bearer '+s.token}})
 if(!response.ok)throw Error('专用原稿包导出失败（'+response.status+'）')
 return verifiedPrivateZip(s,response,capability.maxArchiveBytes)
}
export async function verifiedPrivateZip(s:ServerSession,response:Response,maxArchiveBytes:number):Promise<Blob>{
 validSession(s)
 const sha=response.headers.get('X-Private-Package-Sha256');if(response.headers.get('content-type')?.split(';')[0]?.trim()!==zip||!sha||!(/^[0-9a-f]{64}$/).test(sha))throw Error('服务器未返回有效的 ZIP/校验值')
 const bytes=await response.arrayBuffer();validSession(s);if(bytes.byteLength<=0||bytes.byteLength>Math.min(MAX,maxArchiveBytes)||await sha256(bytes)!==sha)throw Error('原稿包长度或 SHA256 校验失败，未下载');validSession(s)
 return new Blob([bytes],{type:zip})
}