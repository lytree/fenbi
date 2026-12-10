/**
 * 离线能力检测与 Service Worker 注册。
 *
 * 只缓存应用壳（HTML/JS/CSS/字体等静态资源），不把带 Authorization 的 API
 * 当作离线唯一数据源；业务数据由 IndexedDB 内容包与 outbox 负责。
 */

export interface OfflineCapability {
  indexedDb: boolean
  serviceWorker: boolean
  secureContext: boolean
  /** 关闭页面后还能冷启动打开应用壳。 */
  coldStart: boolean
  reason: string
}

export function offlineCapabilities(input: {
  indexedDb?: boolean
  serviceWorker?: boolean
  secureContext?: boolean
} = {}): OfflineCapability {
  const indexedDb = input.indexedDb ?? (typeof indexedDB !== 'undefined')
  const serviceWorker = input.serviceWorker
    ?? (typeof navigator !== 'undefined' && 'serviceWorker' in navigator)
  const secureContext = input.secureContext
    ?? (typeof window !== 'undefined' ? window.isSecureContext !== false : true)
  if (!indexedDb) {
    return { indexedDb, serviceWorker, secureContext, coldStart: false, reason: '当前浏览器不支持 IndexedDB，离线内容无法保存。' }
  }
  if (!secureContext) {
    return {
      indexedDb,
      serviceWorker,
      secureContext,
      coldStart: false,
      reason: '当前是 HTTP 局域网访问：可在线学习并本地保存成绩，但不支持关闭页面后的离线冷启动。请使用 HTTPS 或桌面端。',
    }
  }
  if (!serviceWorker) {
    return {
      indexedDb,
      serviceWorker,
      secureContext,
      coldStart: false,
      reason: '当前浏览器不支持 Service Worker：可本地保存成绩，但应用壳不能离线冷启动。',
    }
  }
  return { indexedDb, serviceWorker, secureContext, coldStart: true, reason: '' }
}

export interface OfflineShellRegistration {
  registered: boolean
  reason: string
  registration?: ServiceWorkerRegistration
}

let registration: Promise<OfflineShellRegistration> | null = null

export function registerOfflineShell(): Promise<OfflineShellRegistration> {
  if (registration) return registration
  registration = (async () => {
    const capability = offlineCapabilities()
    if (!capability.indexedDb) return { registered: false, reason: capability.reason }
    if (!capability.secureContext) return { registered: false, reason: capability.reason }
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return { registered: false, reason: capability.reason }
    }
    try {
      const base = import.meta.env.BASE_URL || '/'
      const scope = base.endsWith('/') ? base : `${base}/`
      const result = await navigator.serviceWorker.register(`${scope}sw.js`, { scope })
      return { registered: true, reason: '', registration: result }
    } catch (error) {
      return {
        registered: false,
        reason: error instanceof Error ? error.message : 'Service Worker 注册失败',
      }
    }
  })()
  return registration
}

/** 测试与「退出离线模式」使用；下一次注册会重新尝试。 */
export function resetOfflineShellRegistration(): void {
  registration = null
}
