import { shallowRef } from 'vue'
import { currentOfflineOwner, loadCatalog, saveCatalog } from './offline-db'
import { loadServerSession, request, ServerRequestError } from './server-api'
import type { MindMapNode, MindMapPair } from './types'

export const kinds = { words: '词库', cards: '知识卡片', outline: '结构笔记', map: '结构笔记', qa: '问答', pairs: '配对' }
export type Kind = keyof typeof kinds
export type Space = { archived?: boolean; canDelete?: boolean; id: string; kind: Kind; name: string; icon: string; color: string }
export type CustomQuestion = {
  id: string; type: 'single' | 'multiple' | 'judge'; stem: string
  options: string[]; answer: string; explanation: string
}
export type Entry = {
  canDelete?: boolean; customQuestionCount?: number
  id: string; workspaceId: string; directoryId: string; title: string; tags: string[]
  body: { customQuestions?: CustomQuestion[]; nodes?: MindMapNode[]; pairs?: MindMapPair[]; answers?: string[]; [key: string]: unknown }
}
export type WorkspaceDraft = { row: Entry; links: string[]; fresh: boolean; base?: string; version?: number; pending?: boolean }
export type Folder = { id: string; workspaceId: string; name: string; parentId?: string }
export type Snapshot = {
  cursor: number; spaces: Space[]; folders: Folder[]; tags: Folder[]; items: Entry[]
  links: { firstId: string; secondId: string }[]
}
type Delta = Snapshot & { since: number; removed: string[] }

export function merge(previous: Snapshot | null, delta: Delta): Snapshot {
  // since 为 0 表示完整快照。增量只能应用到请求时的版本，否则可能漏掉两次刷新之间的删除。
  if (!delta.since || !previous) return delta
  if (previous.cursor !== delta.since) throw new Error('缓存版本不一致，请重新加载')
  const items = new Map(previous.items.map(i => [i.id, i]))
  delta.removed.forEach(id => items.delete(id))
  delta.items.forEach(i => items.set(i.id, i))
  return { ...delta, items: [...items.values()] }
}

export function useWorkspaces() {
  const data = shallowRef<Snapshot | null>(null)
  const owner = currentOfflineOwner()
  const key = 'recite:v2'
  const warning = shallowRef('')
  async function refresh() {
    const session = loadServerSession()
    const cached = data.value ?? (await loadCatalog(owner, key).catch(() => null))?.items?.[0] as Snapshot | undefined
    if (cached) data.value = cached
    if (!session || currentOfflineOwner().account !== owner.account || currentOfflineOwner().baseUrl !== owner.baseUrl) return
    try {
      const delta = await request<Delta>(session, '/v1/recite/v2/changes?after=' + (cached?.cursor ?? 0))
      warning.value = ''
      // 游标相同时服务端只返回 cursor。并发刷新较晚到达的旧响应也不能覆盖当前工作集。
      if (delta.spaces && (!data.value || delta.cursor >= data.value.cursor)) {
        const next = merge(cached ?? null, delta)
        data.value = next
        await saveCatalog(owner, key, [next]).catch(() => { warning.value = '本机缓存写入失败' })
      }
    } catch (e) {
      if (e instanceof ServerRequestError && e.status === 404) data.value = null
      else warning.value = '暂时无法同步，请检查网络'
    }
  }
  async function download(id: string) {
    const session = loadServerSession()
    if (!session || currentOfflineOwner().account !== owner.account || currentOfflineOwner().baseUrl !== owner.baseUrl)
      throw new Error('请重新登录')
    await refresh()
    const snapshot = data.value
    if (warning.value || !snapshot?.spaces.some(w => w.id === id)) throw new Error(warning.value || '工作集不可用')
    // Web 离线库按账号保存完整快照，游标未变化时也需要确认快照已落盘。
    await saveCatalog(owner, key, [snapshot])
  }
  function activeSession() {
    const session = loadServerSession()
    if (!session || currentOfflineOwner().account !== owner.account || currentOfflineOwner().baseUrl !== owner.baseUrl)
      throw new Error('请登录原账号后同步')
    return session
  }
  async function drafts() {
    const result = await request<{ draft: WorkspaceDraft; version: number }[]>(activeSession(), '/v1/recite/v2/drafts')
    activeSession()
    return result.map(({draft,version}) => ({...draft,version,pending:false}))
  }
  async function commit(change: object) {
    const session = loadServerSession()
    if (!session || currentOfflineOwner().account !== owner.account || currentOfflineOwner().baseUrl !== owner.baseUrl)
      throw new Error('账号已切换，请刷新')
    const result = await request<{ id: string; cursor: number }>(session, '/v1/recite/v2/edit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...change, cursor: data.value?.cursor }),
    })
    await refresh()
    return result
  }
  async function edit(change: object) { return (await commit(change)).id }
  return { data, edit, drafts, commit, download, refresh, warning, progressKey: JSON.stringify([key, owner.baseUrl, owner.account]) }
}
