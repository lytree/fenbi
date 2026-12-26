import {
  clearServerSession, loadServerSession, saveServerSession, type ServerSession,
} from './server-api'

const isLoopback = () => /^(127\.0\.0\.1|localhost|\[::1\])$/i.test(window.location.hostname)

async function validSession(session: ServerSession): Promise<boolean> {
  try {
    const res = await fetch(`${session.baseUrl}/v1/me`, {
      headers: { accept: 'application/json', authorization: `Bearer ${session.token}` },
    })
    if(!res.ok)return false
    const account=await res.json() as {accountId?:string;identifier?:string}
    if(account.accountId && session.accountId && session.accountId!==account.accountId)return false
    if(account.accountId)session.accountId=account.accountId
    if(account.identifier)session.identifier=account.identifier
    return true
  } catch {
    // 网络离线时保留会话，让已有草稿/错误提示正常工作，不误清登录态。
    return true
  }
}
type LocalSessionResponse={accessToken?:string;token?:string;expiresAt?:number;identifier?:string;accountId?:string;localSpaceId?:string}
async function localSession():Promise<LocalSessionResponse|null>{
  try{
    const res=await fetch('/v1/client/local-session',{headers:{accept:'application/json'}})
    if(!res.ok||!res.headers.get('content-type')?.includes('application/json'))return null
    return await res.json() as LocalSessionResponse
  }catch{return null}
}

/**
 * QBank.Web / Desktop 的本机自动登录。中心服务不提供该端点。
 * 旧已登录会话在首次联网时补齐稳定账号身份；不把不同账号认作本机账号。
 */
export async function ensureClientSession(): Promise<ServerSession | null> {
  const existing=loadServerSession()
  if(existing&&await validSession(existing)){
    if(isLoopback()&&existing.baseUrl===window.location.origin&&!existing.localSpaceId){
      const data=await localSession()
      if((data?.accessToken||data?.token)&&data.identifier===existing.identifier&&(!data.localSpaceId||!existing.accountId||existing.accountId===data.localSpaceId)) {
        existing.localSpaceId=data.localSpaceId||existing.accountId
        existing.accountId=data.accountId||data.localSpaceId||existing.accountId
      }
    }
    if(!existing.accountId&&!existing.unverifiedStudyId)existing.unverifiedStudyId=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')
    saveServerSession(existing)
    return existing
  }
  if(existing)clearServerSession()
  if(!isLoopback())return null
  const data=await localSession()
  const token=data?.accessToken??data?.token
  if(!data||!token)return null
  const session:ServerSession={
    baseUrl:window.location.origin,
    identifier:data.identifier??'local',
    accountId:data.accountId??data.localSpaceId,
    localSpaceId:data.localSpaceId,
    unverifiedStudyId:!data.accountId&&!data.localSpaceId?Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join(''):undefined,
    token,expiresAt:data.expiresAt??Date.now()+24*60*60*1000,
  }
  if(!session.accountId)await validSession(session)
  if(session.accountId&&!session.localSpaceId)session.localSpaceId=session.accountId
  saveServerSession(session)
  return session
}
