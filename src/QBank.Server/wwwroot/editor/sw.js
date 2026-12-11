/* 应用壳缓存：不缓存授权 API，也不把网络响应当成用户数据。 */
const VERSION = 'qbank-shell-v1'
const SHELL_CACHE = `${VERSION}-shell`
const RUNTIME_CACHE = `${VERSION}-runtime`
const PRECACHE = ['./', './index.html', './client.html']

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE)
    await cache.addAll(PRECACHE).catch(() => {})
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys
      .filter((key) => !key.startsWith(VERSION))
      .map((key) => caches.delete(key)))
    await self.clients.claim()
  })())
})

function isPrivateApi(url) {
  return url.pathname.startsWith('/v1/')
    || url.pathname.startsWith('/api/')
    || url.pathname.includes('/auth/')
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (isPrivateApi(url)) return
  // 带 Authorization 的请求永远走网络，避免把个人数据写进共享缓存。
  if (request.headers.has('authorization')) return

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request)
        const cache = await caches.open(RUNTIME_CACHE)
        cache.put(request, response.clone()).catch(() => {})
        return response
      } catch {
        const cached = await caches.match(request)
        if (cached) return cached
        const fallback = url.pathname.includes('/client')
          ? await caches.match('./client.html')
          : await caches.match('./index.html')
        return fallback
          || (await caches.match('./'))
          || Response.error()
      }
    })())
    return
  }

  event.respondWith((async () => {
    const cached = await caches.match(request)
    if (cached) {
      // 后台刷新静态资源，失败不影响当前页面。
      fetch(request).then(async (response) => {
        if (response && response.ok) {
          const cache = await caches.open(RUNTIME_CACHE)
          cache.put(request, response.clone()).catch(() => {})
        }
      }).catch(() => {})
      return cached
    }
    const response = await fetch(request)
    if (response && response.ok) {
      const cache = await caches.open(RUNTIME_CACHE)
      cache.put(request, response.clone()).catch(() => {})
    }
    return response
  })())
})
