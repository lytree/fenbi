import {webState} from '../../shared/api/web-state'
/**
 * 背诵学习端的稳定条目 ID 与本地进度映射。
 *
 * 关键约束（Task 10/12）：长期进度主键不能依赖数组下标或显示标题。
 * - 词条 / 大纲条目 / 常识卡片 / 导图主题优先使用服务端稳定 id；
 * - 缺 id 的旧数据用“规范化正文”的哈希兜底，顺序变化不会串进度；
 * - 导图节点没有独立 id，只能用「稳定主题 id + 节点路径」定位，路径只在同一主题内有效。
 *
 * 服务端目前没有背诵进度的统一读写端点，这里先落 localStorage 作为本机进度；
 * 上行 / 离线包接入由调用方通过 pending 计数和重试回调接入，不在这里伪造同步状态。
 */
import type { LibraryItem, MindMapTopic, ReciteCard, WordItem } from '../../types'

export type ReciteDomain = 'words' | 'politics' | 'common'

export const RECITE_DOMAIN_LABEL: Record<ReciteDomain, string> = {
  words: '词库',
  politics: '政治',
  common: '常识',
}

export type ReciteFilter = 'all' | 'read' | 'unread' | 'favorite'
export type ReciteAction = 'read' | 'unread' | 'favorite' | 'unfavorite' | 'visit'

export interface ReciteProgressItem {
  key: string
  domain: ReciteDomain
  read: boolean
  favorite: boolean
  /** 最近一次学习 / 收藏时间；进度列表用它排序。 */
  updatedAt: number
  /** 累计打开次数，供后续统计；重复打开不重复计“已背”。 */
  visits: number
}

export interface ReciteProgressData {
  version: 1
  items: Record<string, ReciteProgressItem>
  /** 每个内容域最近一次聚焦的条目，用于“继续学习”。 */
  last: Partial<Record<ReciteDomain, string>>
}

const STORAGE_KEY = 'qbank.recite.progress.v1'
let memoryFallback: ReciteProgressData | null = null

export function emptyReciteProgress(): ReciteProgressData {
  return { version: 1, items: {}, last: {} }
}

/** 规范化正文：去掉 Markdown 标记、空白差异和大小写，减少排版改动导致 ID 漂移。 */
export function normalizeReciteText(text: string): string {
  return (text || '')
    .replace(/_{2,}/g, ' ')
    .replace(/[#>*`|~\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** FNV-1a 32 位哈希，base36；只用于缺 id 的兜底键，不作为服务端标识。 */
export function hashReciteText(text: string): string {
  let hash = 0x811c9dc5
  const value = normalizeReciteText(text)
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

/** 显式 id 优先；空串 / '0' / 非整数都视为缺失，退回正文哈希。 */
export function reciteItemKey(
  domain: ReciteDomain,
  explicitId: string | number | undefined,
  fallbackText: string,
): string {
  const id = String(explicitId ?? '').trim()
  const stable = id && id !== '0' ? id : `t-${hashReciteText(fallbackText)}`
  return `${domain}:${stable}`
}

export function wordKey(word: Pick<WordItem, 'id' | 'text' | 'pinyin'>): string {
  return reciteItemKey('words', word.id > 0 ? word.id : '', `${word.text}|${word.pinyin}`)
}

export function libraryItemKey(item: Pick<LibraryItem, 'id' | 'text'>): string {
  return reciteItemKey('politics', item.id, item.text)
}

export function commonCardKey(card: Pick<ReciteCard, 'id' | 'text'>): string {
  return reciteItemKey('common', card.id, card.text)
}

export function mindMapTopicKey(topic: Pick<MindMapTopic, 'id' | 'name'>): string {
  return reciteItemKey('politics', topic.id, topic.name)
}

/** 导图节点只在所属主题内稳定；用于后续“大纲 ↔ 导图”定位，不当作跨主题全局键。 */
export function mindMapNodeKey(topic: Pick<MindMapTopic, 'id' | 'name'>, path: number[]): string {
  return `${mindMapTopicKey(topic)}:node:${path.join('.')}`
}

export function cleanReciteProgress(raw: unknown): ReciteProgressData {
  if (!raw || typeof raw !== 'object') return emptyReciteProgress()
  const src = raw as Partial<ReciteProgressData>
  const data = emptyReciteProgress()
  for (const [key, value] of Object.entries(src.items ?? {})) {
    if (!value || typeof value !== 'object') continue
    const row = value as Partial<ReciteProgressItem>
    if (typeof row.key !== 'string' || !row.key) continue
    const domain = row.domain === 'words' || row.domain === 'politics' || row.domain === 'common'
      ? row.domain : key.split(':')[0] as ReciteDomain
    if (!['words', 'politics', 'common'].includes(domain)) continue
    data.items[key] = {
      key,
      domain,
      read: row.read === true,
      favorite: row.favorite === true,
      updatedAt: Number.isFinite(row.updatedAt) ? Number(row.updatedAt) : 0,
      visits: Number.isFinite(row.visits) ? Math.max(0, Number(row.visits)) : 0,
    }
  }
  data.last = {
    ...(src.last?.words ? { words: src.last.words } : {}),
    ...(src.last?.politics ? { politics: src.last.politics } : {}),
    ...(src.last?.common ? { common: src.last.common } : {}),
  }
  return data
}

export function loadReciteProgress(): ReciteProgressData {
  try {
    const text = webState.getItem(STORAGE_KEY)
    return text ? cleanReciteProgress(JSON.parse(text)) : emptyReciteProgress()
  } catch {
    return memoryFallback ? cleanReciteProgress(memoryFallback) : emptyReciteProgress()
  }
}

export function saveReciteProgress(data: ReciteProgressData): void {
  memoryFallback = data
  try {
    webState.setItem(STORAGE_KEY, JSON.stringify(data))
  } catch {
    // 隐私模式 / 配额满时保留内存进度；刷新后需重新积累，不假装已同步。
  }
}

export function clearReciteProgress(): void {
  memoryFallback = null
  try { webState.removeItem(STORAGE_KEY) } catch { /* ignore */ }
}

/**
 * 应用一次进度动作并返回新对象，便于组件触发响应式更新。
 * 已背 / 取消已背重复点击是幂等的；打开聚焦只累计 visit 和 last。
 */
export function applyReciteAction(
  data: ReciteProgressData,
  input: { key: string; domain: ReciteDomain; action: ReciteAction },
  now = Date.now(),
): ReciteProgressData {
  if (!input.key) return data
  const items = { ...data.items }
  const previous = items[input.key]
  const row: ReciteProgressItem = previous
    ? { ...previous }
    : { key: input.key, domain: input.domain, read: false, favorite: false, updatedAt: now, visits: 0 }
  row.domain = input.domain
  if (input.action === 'read') row.read = true
  else if (input.action === 'unread') row.read = false
  else if (input.action === 'favorite') row.favorite = true
  else if (input.action === 'unfavorite') row.favorite = false
  else if (input.action === 'visit') row.visits += 1
  row.updatedAt = now
  items[input.key] = row
  const last = input.action === 'visit'
    ? { ...data.last, [input.domain]: input.key }
    : data.last
  return { ...data, items, last }
}

export function setReciteAction(
  input: { key: string; domain: ReciteDomain; action: ReciteAction },
  now = Date.now(),
): ReciteProgressData {
  const next = applyReciteAction(loadReciteProgress(), input, now)
  saveReciteProgress(next)
  return next
}

export interface ReciteProgressRow {
  key: string
  domain: ReciteDomain
  searchText: string
}

/** 搜索命中正文 / 答案 / 标签；筛选只读进度里的已背 / 收藏标记。 */
export function filterReciteRows<T extends ReciteProgressRow>(
  rows: T[],
  options: { query?: string; filter?: ReciteFilter } = {},
  data: ReciteProgressData = emptyReciteProgress(),
): T[] {
  const keyword = (options.query ?? '').trim().toLowerCase()
  const filter = options.filter ?? 'all'
  return rows.filter((row) => {
    if (keyword && !row.searchText.toLowerCase().includes(keyword)) return false
    const item = data.items[row.key]
    if (filter === 'read') return item?.read === true
    if (filter === 'unread') return item?.read !== true
    if (filter === 'favorite') return item?.favorite === true
    return true
  })
}

export interface ReciteCounts {
  total: number
  read: number
  favorite: number
}

export function reciteCounts(rows: ReciteProgressRow[], data: ReciteProgressData): ReciteCounts {
  let read = 0
  let favorite = 0
  for (const row of rows) {
    const item = data.items[row.key]
    if (item?.read) read += 1
    if (item?.favorite) favorite += 1
  }
  return { total: rows.length, read, favorite }
}

/** 继续学习：只认当前内容域最近一次聚焦，且条目仍存在（删除后不回退到错误 ID）。 */
export function lastReciteItem<T extends ReciteProgressRow>(
  rows: T[], domain: ReciteDomain, data: ReciteProgressData,
): T | null {
  const key = data.last[domain]
  if (!key) return null
  return rows.find((row) => row.key === key) ?? null
}
