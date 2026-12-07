package com.lytree.qbank.data.formula

import android.content.Context
import com.lytree.qbank.data.cloud.CloudSync
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.ConcurrentHashMap

/**
 * 公式资源的统一入口：先查本地缓存，缺的再按批向服务端要，成功后写盘并通知等待者。
 *
 * 约定：
 * - **无会话（离线 / 本地题库）时一律返回 null**，调用方继续用本地 RaTeX，不做无谓请求；
 * - 同一批进行中的请求只发一次，避免列表滚动时把同一个公式重复渲染；
 * - 失败的键记在这次会话里，不无限重试，但下次启动会重新尝试。
 */
object FormulaRepository {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutex = Mutex()
    private val inFlight = ConcurrentHashMap.newKeySet<String>()
    private val failed = ConcurrentHashMap.newKeySet<String>()
    private val waiters = ConcurrentHashMap<String, MutableList<() -> Unit>>()

    /** 同步读缓存；命中即可直接上屏，不需要等网络。 */
    fun cached(context: Context, request: FormulaRequest): FormulaStore.CachedSvg? =
        FormulaStore.cached(context, request.key, request.theme)

    /**
     * 注册「该公式就绪」的一次性回调；已经缓存时立即回调。
     * 回调在调用线程执行，UI 线程请自行 post。
     */
    fun await(context: Context, request: FormulaRequest, callback: () -> Unit) {
        if (cached(context, request) != null) {
            callback()
            return
        }
        waiters.getOrPut(request.key) { mutableListOf() }.let { list ->
            synchronized(list) { list.add(callback) }
        }
    }

    /**
     * 预取一批公式，返回本次新就绪的键。
     * 断网、未登录、服务端不可用时静默返回空集合，绝不抛给 UI。
     */
    suspend fun ensure(context: Context, requests: List<FormulaRequest>): Set<String> {
        if (requests.isEmpty()) return emptySet()
        val session = CloudSync.load(context) ?: return emptySet()
        val distinct = requests.asSequence()
            .filter { FormulaKey.isValid(it.key) }
            .distinctBy { it.key }
            .toList()
        val missing = distinct.filter { request ->
            cached(context, request) == null && request.key !in failed
        }
        if (missing.isEmpty()) return emptySet()

        val claimed = mutex.withLock { missing.filter { inFlight.add(it.key) } }
        if (claimed.isEmpty()) return emptySet()
        val ready = LinkedHashSet<String>()
        try {
            val assets = runCatching { FormulaClient.render(session, claimed) }.getOrElse { emptyList() }
            val byKey = assets.associateBy { it.key }
            for (request in claimed) {
                val asset = byKey[request.key]
                if (asset == null || !asset.usable) {
                    failed.add(request.key)
                    continue
                }
                val bytes = FormulaClient.downloadSvg(session, asset)
                if (bytes == null || FormulaStore.store(context, asset, bytes) == null) {
                    failed.add(request.key)
                    continue
                }
                ready.add(request.key)
            }
        } finally {
            mutex.withLock { claimed.forEach { inFlight.remove(it.key) } }
        }
        ready.forEach(::notifyReady)
        return ready
    }

    /** 后台预取：不阻塞调用方，适合列表绑定后顺手把一屏公式拿到。 */
    fun prefetch(context: Context, requests: List<FormulaRequest>) {
        if (requests.isEmpty()) return
        if (CloudSync.load(context) == null) return
        scope.launch { runCatching { ensure(context, requests) } }
    }

    fun clearMemory() {
        waiters.clear()
        failed.clear()
    }

    private fun notifyReady(key: String) {
        val list = waiters.remove(key) ?: return
        val callbacks = synchronized(list) { list.toList().also { list.clear() } }
        callbacks.forEach { runCatching(it) }
    }
}
