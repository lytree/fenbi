import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearServerSession, loadServerSession, normalizeBaseUrl, saveServerSession,
} from '../shared/api/server-api'

describe('服务端只读客户端', () => {
  beforeEach(() => localStorage.clear())

  it('地址归一化：补协议、去尾斜杠、保留端口与路径', () => {
    expect(normalizeBaseUrl('192.168.1.10:8787')).toBe('http://192.168.1.10:8787')
    expect(normalizeBaseUrl('http://example.com/')).toBe('http://example.com')
    expect(normalizeBaseUrl('https://example.com/qbank/')).toBe('https://example.com/qbank')
    expect(normalizeBaseUrl('  ')).toBe('')
  })

  it('会话只在有效期内复用', () => {
    const session = {
      baseUrl: 'http://host:8787',
      identifier: 'admin',
      token: 't',
      expiresAt: Date.now() + 60_000,
    }
    saveServerSession(session)
    expect(loadServerSession()?.token).toBe('t')

    saveServerSession({ ...session, expiresAt: Date.now() - 1 })
    expect(loadServerSession()).toBeNull()

    saveServerSession(session)
    clearServerSession()
    expect(loadServerSession()).toBeNull()
  })
})
