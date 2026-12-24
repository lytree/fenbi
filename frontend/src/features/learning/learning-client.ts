import { request, type ServerSession } from '../../shared/api/server-api'

export interface LearningClient {
  id: string
  name: string
  platform: 'android' | 'web'
  createdAt?: number
  lastSeenAt?: number
}

function key(s: ServerSession) { return 'qbank-learning-client:' + JSON.stringify([s.baseUrl, s.identifier]) }
function freshId() {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 15) | 64; b[8] = (b[8]! & 63) | 128
  const h = [...b].map(n => n.toString(16).padStart(2, '0')).join('')
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-')
}

export function learningClient(s: ServerSession): LearningClient & { registered?: boolean } {
  try {
    const saved = JSON.parse(localStorage.getItem(key(s)) || 'null')
    if (saved?.id && saved?.name) return saved
  } catch { /* start with a new identity */ }
  const id = freshId()
  const value = { id, name: 'Web-' + id.slice(0,8), platform: 'web' as const }
  localStorage.setItem(key(s), JSON.stringify(value))
  return value
}

export async function registerLearningClient(s: ServerSession, name?: string): Promise<LearningClient> {
  const current = learningClient(s)
  const value = await request<LearningClient>(s, '/v1/learning-clients/' + encodeURIComponent(current.id), {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: name ?? current.name, platform: 'web' }),
  })
  if (value?.id !== current.id || !value.name) throw new Error('服务器未确认学习端名称')
  localStorage.setItem(key(s), JSON.stringify({...value, registered: true}))
  return value
}

export function learningClientHeaders(s: ServerSession): Record<string,string> {
  try {
    const value = learningClient(s)
    return value.registered ? { 'x-qbank-device': value.id } : {}
  } catch { return {} }
}

export function listLearningClients(s: ServerSession) {
  return request<{clients: LearningClient[]}>(s, '/v1/learning-clients')
}

export function migrateLearningBackup(s: ServerSession, snapshotId: string, targetClientId: string) {
  return request<{id:string;targetClientId:string}>(s, '/v1/record-backups/' + encodeURIComponent(snapshotId) + '/migrate', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ targetClientId }),
  })
}