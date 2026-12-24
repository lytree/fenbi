import {
  clearServerSession, loadServerSession, saveServerSession, type ServerSession,
} from './server-api'

const isLoopback = () => /^(127\.0\.0\.1|localhost|\[::1\])$/i.test(window.location.hostname)

async function validSession(session: ServerSession): Promise<boolean> {
  try {
    const res = await fetch(`${session.baseUrl}/v1/me`, {
      headers: { accept: 'application/json', authorization: `Bearer ${session.token}` },
    })
    return res.ok
  } catch {
    // 网络离线时保留会话，让已有草稿/错误提示正常工作，不误清登录态。
    return true
  }
}

/**
 * QBank.Web / Desktop 的本机自动登录。
 *
 * 只有回环宿主提供这个端点；中心 Server 不提供。已有远端服务器会话时优先保留，
 * 避免用户在本地客户端里切换到中心 Server 后又被本机令牌覆盖。
 */
export async function ensureClientSession(): Promise<ServerSession | null> {
  const existing = loadServerSession()
  if (existing && await validSession(existing)) return existing
  const local = isLoopback()
  if (existing) clearServerSession()
  if (!local) return null
  try {
    const res = await fetch('/v1/client/local-session', {
      headers: { accept: 'application/json' },
    })
    if (!res.ok) return null
    const data = await res.json() as {
      accessToken?: string
      token?: string
      expiresAt?: number
      identifier?: string
    }
    const token = data.accessToken ?? data.token
    if (!token) return null
    const session: ServerSession = {
      baseUrl: window.location.origin,
      identifier: data.identifier ?? 'local',
      token,
      expiresAt: data.expiresAt ?? Date.now() + 24 * 60 * 60 * 1000,
    }
    saveServerSession(session)
    return session
  } catch {
    return null
  }
}
