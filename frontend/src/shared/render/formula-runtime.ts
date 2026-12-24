import { formulaKey, normalizeFormulaTex } from '@fenbi/contracts/formula'
import { loadServerSession, request } from '../api/server-api'

interface FormulaAsset {
  key: string
  status: 'ready' | 'error'
  errorCode?: string | null
  widthEm: number
  heightEm: number
  depthEm: number
  baselineEm: number
  svgUrl?: string | null
}

interface FormulaBatch { items: FormulaAsset[] }
interface CachedAsset extends FormulaAsset { theme: 'light' | 'dark' }

const memory = new Map<string, CachedAsset>()
const objectUrls = new Map<string, string>()
const failed = new Set<string>()
const pending = new Map<string, Promise<void>>()
let observer: MutationObserver | null = null
let queued = false
let themeObserver: MutationObserver | null = null

function currentTheme(): 'light' | 'dark' {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

function cacheKey(key: string, theme: 'light' | 'dark') { return `${theme}:${key}` }

function safeNumber(value: unknown, max = 20): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 && n <= max ? n : 0
}

async function fetchBatch(keys: Map<string, { tex: string; display: boolean }>, theme: 'light' | 'dark') {
  const session = loadServerSession()
  if (!session || keys.size === 0) return
  const requestKey = [...keys.keys()].sort().join(',')
  if (pending.has(requestKey)) return pending.get(requestKey)
  const task = (async () => {
    try {
      const body = await request<FormulaBatch>(session, '/v1/rendering/formulas', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          items: [...keys.values()].map(x => ({ tex: x.tex, display: x.display, theme })),
        }),
      })
      for (const asset of body.items ?? []) {
        if (!asset || typeof asset.key !== 'string') continue
        const normalized: CachedAsset = {
          ...asset,
          widthEm: safeNumber(asset.widthEm),
          heightEm: safeNumber(asset.heightEm),
          depthEm: Math.max(0, Math.min(safeNumber(asset.depthEm), safeNumber(asset.heightEm))),
          baselineEm: safeNumber(asset.baselineEm),
          theme,
        }
        memory.set(cacheKey(asset.key, theme), normalized)
        if (asset.status !== 'ready') failed.add(cacheKey(asset.key, theme))
      }
    } catch {
      // 401/429/500/离线：保留 KaTeX；本批不自动重试，下一次内容重建可再次手动调度。
    }
  })().finally(() => pending.delete(requestKey))
  pending.set(requestKey, task)
  return task
}

async function svgObjectUrl(asset: CachedAsset): Promise<string | null> {
  const cacheKey = `${asset.theme}:${asset.key}`
  const existing = objectUrls.get(cacheKey)
  if (existing) return existing
  const session = loadServerSession()
  if (!session) return null
  try {
    const response = await fetch(`${session.baseUrl}/v1/rendering/formulas/${asset.key}`, {
      headers: { authorization: `Bearer ${session.token}`, accept: 'image/svg+xml' },
    })
    if (!response.ok) return null
    const blob = await response.blob()
    if (blob.size <= 0 || blob.size > 2_000_000) return null
    const url = URL.createObjectURL(blob)
    objectUrls.set(cacheKey, url)
    return url
  } catch { return null }
}

async function applyAsset(element: HTMLElement, asset: CachedAsset) {
  if (element.dataset.qbfState === 'ready' || element.dataset.qbfState === 'loading') return
  if (asset.status !== 'ready' || !asset.widthEm || !asset.heightEm || !asset.baselineEm) {
    element.dataset.qbfState = 'fallback'
    return
  }
  element.dataset.qbfState = 'loading'
  const url = await svgObjectUrl(asset)
  if (!url || !element.isConnected) {
    if (element.isConnected) element.dataset.qbfState = 'fallback'
    return
  }
  if (element.dataset.qbfState === 'ready') return
  const image = document.createElement('img')
  image.className = 'qbf-svg'
  image.src = url
  image.alt = element.dataset.qbfTex || ''
  image.loading = 'lazy'
  image.decoding = 'async'
  image.style.width = `${asset.widthEm}em`
  image.style.height = `${asset.heightEm}em`
  image.style.verticalAlign = `${-asset.depthEm}em`
  image.addEventListener('error', () => {
    element.dataset.qbfState = 'fallback'
    image.remove()
  }, { once: true })
  const fallback = document.createDocumentFragment()
  while (element.firstChild) fallback.append(element.firstChild)
  const old = document.createElement('span')
  old.className = 'qbf-katex-fallback'
  old.hidden = true
  old.append(fallback)
  element.replaceChildren(image, old)
  element.dataset.qbfState = 'ready'
}

function collect(root: ParentNode): Map<string, { tex: string; display: boolean; theme: 'light' | 'dark'; elements: HTMLElement[] }> {
  const result = new Map<string, { tex: string; display: boolean; theme: 'light' | 'dark'; elements: HTMLElement[] }>()
  root.querySelectorAll<HTMLElement>('.qbf-formula[data-qbf-state="fallback"]').forEach(element => {
    const tex = normalizeFormulaTex(element.dataset.qbfTex)
    const display = element.dataset.qbfDisplay === '1'
    if (!tex) return
    const theme = currentTheme()
    const key = formulaKey(tex, display, theme)
    const cached = memory.get(cacheKey(key, theme))
    if (cached) {
      if (cached.status === 'ready') applyAsset(element, cached)
      return
    }
    if (failed.has(cacheKey(key, theme))) return
    const entry = result.get(key) ?? { tex, display, theme, elements: [] }
    entry.elements.push(element)
    result.set(key, entry)
  })
  const batches = new Map<string, Map<string, { tex: string; display: boolean }>>()
  for (const [key, entry] of result) {
    const batch = batches.get(entry.theme) ?? new Map()
    batch.set(key, { tex: entry.tex, display: entry.display })
    batches.set(entry.theme, batch)
  }
  void Promise.all([...batches.entries()].map(async ([rawTheme, items]) => {
    const theme = rawTheme as 'light' | 'dark'
    const before = new Map<string, HTMLElement[]>()
    for (const [key, entry] of result) if (entry.theme === theme) before.set(key, entry.elements)
    await fetchBatch(items, theme)
    for (const [key, elements] of before) {
      const asset = memory.get(cacheKey(key, theme))
      if (!asset) continue
      for (const element of elements) if (element.isConnected) applyAsset(element, asset)
    }
  }))
  return new Map()
}

export function schedule(root: ParentNode = document): void {
  if (!loadServerSession()) return
  if (queued) return
  queued = true
  queueMicrotask(() => {
    queued = false
    collect(root)
  })
}

/** 全局覆盖 innerHTML 重绘；组件无需各自请求公式。 */
export function installFormulaRuntime(): void {
  if (observer || typeof MutationObserver === 'undefined') return
  observer = new MutationObserver(records => {
    if (!loadServerSession()) return
    for (const record of records) {
      if (record.type === 'childList' && record.addedNodes.length) { schedule(); break }
    }
  })
  observer.observe(document.documentElement, { childList: true, subtree: true })
  themeObserver = new MutationObserver(() => {
    document.querySelectorAll<HTMLElement>('.qbf-formula[data-qbf-state="ready"]').forEach(element => {
      const image = element.querySelector('img.qbf-svg')
      const fallback = element.querySelector<HTMLElement>('.qbf-katex-fallback')
      if (image) image.remove()
      if (fallback) fallback.hidden = false
      element.dataset.qbfState = 'fallback'
    })
    memory.clear()
    failed.clear()
    schedule()
  })
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  schedule()
}

export function uninstallFormulaRuntime(): void {
  observer?.disconnect()
  observer = null
  themeObserver?.disconnect()
  themeObserver = null
  pending.clear()
}
