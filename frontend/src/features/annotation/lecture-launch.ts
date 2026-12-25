import { loadServerSession, request } from '../../shared/api/server-api'

export interface LectureTarget { paperGid: string; questionGid?: string; lessonStep?: number }
export interface LectureLaunch { uri: string; expiresAt: number }
const tokenPattern = /^[A-Za-z0-9_-]{43}$/

export function normalizeLectureOrigin(base: string): string {
  const url = new URL(base)
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== ''))
    throw new Error('桌面端只允许明确的中心服务地址')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
    throw new Error('远程桌面讲解需 HTTPS；可继续网页讲解')
  return url.origin.toLowerCase()
}

export function createLectureLaunchUri(profile: string, ticket: string): string {
  if (!tokenPattern.test(profile) || !tokenPattern.test(ticket)) throw new Error('桌面启动票据格式不合法')
  return 'qbank-lecture://launch?v=1&profile=' + profile + '&ticket=' + ticket
}

async function profileKey(base: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('当前浏览器无法安全识别服务器，请继续网页讲解')
  const bytes = new TextEncoder().encode(normalizeLectureOrigin(base))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function prepareDesktopLecture(target: LectureTarget, deck?:Blob, signal?:AbortSignal): Promise<LectureLaunch> {
  const session = loadServerSession()
  if (!session) throw new Error('请先登录中心管理账号')
  if (!target.paperGid) throw new Error('请选择已发布试卷')
  const profile = await profileKey(session.baseUrl)
  const route = '/v1/editor/lecture-launches'
  const query=new URLSearchParams({paperGid:target.paperGid,questionGid:target.questionGid||'',lessonStep:String(target.lessonStep??-1)})
  if(deck&&deck.size>24*1024*1024)throw new Error('课件超过 24 MiB，请直接下载 PPTX')
  const result = await request<{ticket: string; expiresAt: number}>(session, deck?route+'/pptx?'+query:route, deck?{
    method:'POST',headers:{'Content-Type':'application/vnd.openxmlformats-officedocument.presentationml.presentation'},body:deck,signal,
  }:{
    method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({
      paperGid: target.paperGid, questionGid: target.questionGid || '', lessonStep: target.lessonStep ?? -1,
    }),
  })
  if (!Number.isFinite(result.expiresAt) || result.expiresAt <= Date.now()) throw new Error('启动票据已过期，请重试')
  return { uri: createLectureLaunchUri(profile, result.ticket), expiresAt: result.expiresAt }
}
