import { ref } from 'vue'
import { loadServerSession, normalizeBaseUrl, type ServerSession } from '../../shared/api/server-api'

export interface DesktopStudySpace {
  installationId:string
  localOrigin:string
  previousOrigin?:string|null
  centerOrigin?:string|null
  embeddedCenter:boolean
}
export const calcStudyActive=ref(false)
let desktop:DesktopStudySpace|null=null
export function desktopStudySpace():DesktopStudySpace|null{return desktop}
export async function detectDesktopStudySpace():Promise<void>{
  // 仅同源本机。中心账号页面无权探测或调用桌面桥。
  if(!/^127\.0\.0\.1$|^localhost$|^\[::1\]$/i.test(window.location.hostname))return
  try {
    const response=await fetch('/desktop/study-space',{headers:{accept:'application/json'}})
    if(!response.ok||!response.headers.get('content-type')?.includes('application/json'))return
    const value=await response.json() as DesktopStudySpace
    if(typeof value.installationId==='string'&&value.installationId&&value.localOrigin===window.location.origin&&typeof value.embeddedCenter==='boolean')desktop=value
  }catch{/* 非桌面宿主 */}
}
export function studySessionIdentity():ServerSession|null{
  // 过期令牌不能发请求；保留原身份供当前页面离线保存，不按 LAST_OWNER 推断注销用户。
  try {
    const value=JSON.parse(localStorage.getItem('qbank-server-session')??'null') as ServerSession|null
    return value?.baseUrl&&value.identifier&&value.token?value:null
  }catch{return null}
}
export function isLocalStudySpace(s:ServerSession|null=studySessionIdentity()):boolean{
  return !s||!!s.localSpaceId||(!!desktop&&normalizeBaseUrl(s.baseUrl)===desktop.localOrigin)
}
export function studyOwner(s:ServerSession|null=studySessionIdentity()):string{
  if(!s)return JSON.stringify(['local-anonymous',window.location.origin])
  if(!s.accountId)return JSON.stringify(['unverified:'+normalizeBaseUrl(s.baseUrl),s.unverifiedStudyId||s.identifier])
  const account=s.accountId
  const localId=desktop&&normalizeBaseUrl(s.baseUrl)===desktop.localOrigin?desktop.installationId:s.localSpaceId
  return JSON.stringify([localId?'local:'+localId:normalizeBaseUrl(s.baseUrl),account])
}
export function unverifiedStudyOwner(s=studySessionIdentity()):string|null{
  return s?.accountId&&s.unverifiedStudyId?JSON.stringify(['unverified:'+normalizeBaseUrl(s.baseUrl),s.unverifiedStudyId]):null
}
export function activeStudyRequest(s:ServerSession,owner:string):boolean{
  const current=loadServerSession()
  return !!s.accountId&&!!current?.accountId&&current.accountId===s.accountId&&current.token===s.token&&studyOwner(current)===owner
}
export function centerStudyUrl(raw:string):URL{
  const text=raw.trim()
  if(!text)throw new Error('请输入中心服务地址')
  const url=new URL(/^https?:\/\//i.test(text)?text:'http://'+text)
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||!['','/','/client','/client/'].includes(url.pathname))throw new Error('请输入中心服务根地址，不含账号、密码或查询参数')
  if(url.origin===window.location.origin)throw new Error('当前已经在这个学习空间')
  return new URL('/client/',url.origin)
}
export function returnLocalStudyUrl():URL|null{
  try {
    const value=new URL(window.location.href).searchParams.get('returnLocal')||sessionStorage.getItem('qbank-study-return-local')
    if(!value)return null
    const url=new URL(value)
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||url.pathname!=='/client/'||!/^127\.0\.0\.1$|^localhost$|^\[::1\]$/i.test(url.hostname))return null
    sessionStorage.setItem('qbank-study-return-local',url.href)
    return url
  }catch{return null}
}
export async function navigateCenterStudy(raw:string):Promise<void>{
  const url=centerStudyUrl(raw)
  if(desktop) {
    const response=await fetch('/desktop/study-space/center',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({centerOrigin:url.origin})})
    if(!response.ok)throw new Error('桌面中心窗口创建失败，请重试')
    const body=await response.json()
    if(body.ok!==true)throw new Error('桌面中心窗口未确认')
    return
  }
  if(isLocalStudySpace()&&/^127\.0\.0\.1$|^localhost$|^\[::1\]$/i.test(window.location.hostname))url.searchParams.set('returnLocal',window.location.origin+'/client/')
  // 不将可能带桌面原生桥的本机页面导航到远程站点；正常浏览器以新标签打开。
  window.open(url.href,'_blank','noopener,noreferrer')
}
