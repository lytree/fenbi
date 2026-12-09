package com.lytree.qbank.data.cloud

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.InterfaceAddress
import java.net.NetworkInterface
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URL
import java.util.Collections
import kotlin.coroutines.resume

/**
 * 局域网自动发现（docs/21 §16）：不用再手输 `http://192.168.x.x:8787`。
 *
 * 三条路，先快后稳：
 *  1. **UDP 广播**：往各网卡的广播地址发 `QBANK/1 DISCOVER`，服务端（UDP 48787）回一条 JSON，
 *     源 IP + 广告端口就是服务地址。通常几十毫秒就有结果。
 *  2. **mDNS 浏览**：服务端广告 `_qbank._tcp.local`，这里用系统 [NsdManager] 浏览并解析。
 *     路由器的广播过滤常拦广播但不拦组播，这条路能补上；也顺带验证服务端 DNS-SD 广告是否正常。
 *  3. **同网段扫描**：前两条都没有回应时，按 /24 逐个试探 8787 端口，再用 `/healthz` 确认。
 *     慢一点（约 2~4 秒），但对老版本服务端也有效——它不需要服务端做任何改动。
 *
 * 所有候选最后都只认 `/healthz` 里 `ok=true` 的服务：避免把同一网段里恰好开了同号端口的其他服务当题库服务器。
 */
object ServerDiscovery {

    /** 服务端 DiscoveryService 监听的固定 UDP 端口。 */
    const val DISCOVERY_PORT = 48787

    /** 服务端 mDNS 广告的服务类型（DNS-SD）。 */
    const val MDNS_SERVICE_TYPE = "_qbank._tcp"

    /** 文档与服务端包默认的 HTTP 端口；扫描兜底时用它猜。 */
    const val DEFAULT_HTTP_PORT = 8787

    private const val MAGIC = "QBANK/1 DISCOVER"
    private const val APP_ID = "qbank"
    private const val BROADCAST_TIMEOUT_MS = 1_600L
    private const val MDNS_TIMEOUT_MS = 2_000L
    private const val MDNS_RESOLVE_TIMEOUT_MS = 1_500L
    private const val MDNS_MAX_SERVICES = 4
    private const val HEALTH_TIMEOUT_MS = 1_200
    private const val SCAN_TIMEOUT_MS = 250
    private const val SCAN_CONCURRENCY = 24
    private const val SCAN_HOST_LIMIT = 512

    /** 一台被发现的服务器。`verified` 表示 `/healthz` 已确认可连。 */
    data class Server(
        val name: String,
        val host: String,
        val port: Int,
        val version: String = "",
        val tls: Boolean = false,
        val verified: Boolean = false,
    ) {
        val baseUrl: String
            get() {
                // IPv6 字面量要加方括号，否则 http://fe80::1:8787 会被当成非法 URL
                val hostPart = if (host.contains(':')) "[$host]" else host
                return "${if (tls) "https" else "http"}://$hostPart:$port"
            }

        /** 选择列表里的一行：机器名 · IP:端口（同机名与 IP 相同时只留地址）。 */
        val label: String
            get() {
                val address = "$host:$port"
                return if (name.isBlank() || name == host) address else "$name · $address"
            }
    }

    /**
     * 找局域网内的题库服务端。返回已确认可连的优先，其次是探测到但健康检查失败的。
     *
     * [context] 不为空时同时用系统 NsdManager 浏览 mDNS 广告（广播被路由器拦掉时靠它）；
     * 传 null 就只走 UDP + 扫描，不碰 Android 的 NSD / 组播锁。
     *
     * 调用方应在 IO 线程外调用（内部已切到 [Dispatchers.IO]）；[onStep] 用来更新进度文案。
     */
    suspend fun discover(
        context: Context? = null,
        broadcastTimeoutMs: Long = BROADCAST_TIMEOUT_MS,
        onStep: (String) -> Unit = {},
    ): List<Server> = withContext(Dispatchers.IO) {
        onStep("正在搜索局域网服务器…")
        // 广播与 mDNS 同时跑：广播通常几十毫秒就有答复，mDNS 慢一点但能穿过广播过滤。
        val announced = coroutineScope {
            val udp = async { probeBroadcast(broadcastTimeoutMs) }
            val mdns = if (context != null) {
                async { browseMdns(context, MDNS_TIMEOUT_MS) }
            } else {
                null
            }
            (udp.await() + (mdns?.await() ?: emptyList())).distinctBy { it.host to it.port }
        }
        val confirmed = verifyAll(announced)
        if (confirmed.isNotEmpty()) return@withContext confirmed

        // 广播与 mDNS 都没有回应（或回应了但连不上）：退回同网段扫描，老版本服务端也能被找到。
        onStep("广播与 mDNS 没有回应，正在扫描同网段…")
        val scanned = scanSubnet()
        val confirmedByScan = verifyAll(scanned)
        if (confirmedByScan.isNotEmpty()) return@withContext confirmedByScan

        // 探测到但 /healthz 不通：把地址交回去，由界面提示"发现但连不上"。
        announced
    }

    // ---------------------------------------------------------------- UDP 广播

    /** 往每个在用网卡的广播地址发一次探测，收集 [timeoutMs] 内的应答。 */
    private fun probeBroadcast(timeoutMs: Long): List<Server> {
        val targets = broadcastTargets()
        if (targets.isEmpty()) return emptyList()

        val found = LinkedHashMap<String, Server>()
        val magic = MAGIC.toByteArray(Charsets.US_ASCII)
        try {
            DatagramSocket().use { socket ->
                socket.broadcast = true

                for (target in targets) {
                    runCatching {
                        socket.send(DatagramPacket(magic, magic.size, InetSocketAddress(target, DISCOVERY_PORT)))
                    }
                }

                val deadline = System.currentTimeMillis() + timeoutMs
                val buffer = ByteArray(2048)
                while (true) {
                    val left = deadline - System.currentTimeMillis()
                    if (left <= 0) break
                    socket.soTimeout = left.toInt().coerceAtLeast(1)
                    val packet = DatagramPacket(buffer, buffer.size)
                    try {
                        socket.receive(packet)
                    } catch (e: SocketTimeoutException) {
                        break
                    } catch (e: IOException) {
                        // 有些 ROM 在无网卡 / 仅蜂窝时直接抛 IOException，继续等下一条
                        continue
                    }
                    val host = packet.address?.hostAddress ?: continue
                    val text = String(packet.data, packet.offset, packet.length, Charsets.UTF_8)
                    val server = parseReply(text, host) ?: continue
                    found.getOrPut("${server.host}:${server.port}") { server }
                }
            }
        } catch (e: IOException) {
            // 广播发不出去（被系统策略拦掉）：交给扫描兜底，这里不打断流程。
        }
        return found.values.toList()
    }

    /** 解析应答体；不是本项目的包返回 null。 */
    internal fun parseReply(text: String, host: String): Server? {
        val json = runCatching { JSONObject(text) }.getOrNull() ?: return null
        if (json.optString("app") != APP_ID) return null

        var port = json.optInt("port", 0)
        if (port !in 1..65535) {
            port = json.optJSONArray("ports")?.optJSONObject(0)?.optInt("port", 0) ?: 0
        }
        if (port !in 1..65535) port = DEFAULT_HTTP_PORT

        val name = json.optString("name").trim().ifBlank { host }
        val version = json.optString("version").trim()
        // 顶层 tls 优先；旧格式只写了 ports[0].tls 时也跟着它走
        val tls = if (json.has("tls")) {
            json.optBoolean("tls", false)
        } else {
            json.optJSONArray("ports")?.optJSONObject(0)?.optBoolean("tls", false) ?: false
        }
        return Server(name = name, host = host, port = port, version = version, tls = tls)
    }

    /** 所有在用 IPv4 网卡的广播地址；`255.255.255.255` 只作最后兜底。 */
    internal fun broadcastTargets(): List<InetAddress> {
        val out = LinkedHashSet<InetAddress>()
        for (nic in interfaces()) {
            if (!runCatching { nic.isUp }.getOrDefault(false)) continue
            if (runCatching { nic.isLoopback }.getOrDefault(true)) continue
            for (entry in runCatching { nic.interfaceAddresses }.getOrDefault(emptyList())) {
                if (entry.address !is Inet4Address) continue
                val broadcast = entry.broadcast ?: continue
                out.add(broadcast)
            }
        }
        runCatching { InetAddress.getByName("255.255.255.255") }.getOrNull()?.let(out::add)
        return out.toList()
    }

    // ---------------------------------------------------------------- mDNS / DNS-SD

    /**
     * 用系统 NsdManager 浏览 `_qbank._tcp`，把找到的实例解析成候选地址。
     *
     * 两个平台细节：
     *  - 组播接收要拿 [WifiManager.MulticastLock]，否则不少机型在息屏后的省电策略下收不到包；
     *  - `resolveService` 已被标废弃但没有替代品（registerServiceInfoCallback 要求 API 34），
     *    这里按单个串行解析，任何一步失败都只丢这一台，不影响 UDP / 扫描。
     */
    private suspend fun browseMdns(context: Context, timeoutMs: Long): List<Server> {
        val nsd = context.getSystemService(Context.NSD_SERVICE) as? NsdManager ?: return emptyList()
        val lock = acquireMulticastLock(context)
        return try {
            discoverServices(nsd, timeoutMs)
                .take(MDNS_MAX_SERVICES)
                .mapNotNull { resolveService(nsd, it) }
        } finally {
            runCatching { lock?.release() }
        }
    }

    private suspend fun discoverServices(nsd: NsdManager, timeoutMs: Long): List<NsdServiceInfo> {
        val found = Collections.synchronizedList(ArrayList<NsdServiceInfo>())
        // 浏览不会自己结束：要么等超时，要么启动/停止失败时提前收尾。
        val finished = CompletableDeferred<Unit>()
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) = Unit

            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                found.add(serviceInfo)
            }

            override fun onServiceLost(serviceInfo: NsdServiceInfo) = Unit

            override fun onDiscoveryStopped(serviceType: String) {
                finished.complete(Unit)
            }

            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                finished.complete(Unit)
            }

            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {
                finished.complete(Unit)
            }
        }

        val started = runCatching {
            nsd.discoverServices(MDNS_SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        }
        if (started.isFailure) return emptyList()

        try {
            withTimeoutOrNull(timeoutMs) { finished.await() }
        } finally {
            runCatching { nsd.stopServiceDiscovery(listener) }
        }
        return synchronized(found) { found.toList() }
    }

    @Suppress("DEPRECATION")
    private suspend fun resolveService(nsd: NsdManager, info: NsdServiceInfo): Server? =
        withTimeoutOrNull(MDNS_RESOLVE_TIMEOUT_MS) {
            suspendCancellableCoroutine<Server?> { cont ->
                val listener = object : NsdManager.ResolveListener {
                    override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                        cont.resume(null)
                    }

                    override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                        val host = serviceInfo.host?.hostAddress
                        if (host.isNullOrBlank()) {
                            cont.resume(null)
                        } else {
                            cont.resume(
                                Server(
                                    name = serviceInfo.serviceName.orEmpty(),
                                    host = host,
                                    port = serviceInfo.port,
                                )
                            )
                        }
                    }
                }
                runCatching { nsd.resolveService(info, listener) }
                    .onFailure { cont.resume(null) }
            }
        }

    private fun acquireMulticastLock(context: Context): WifiManager.MulticastLock? = runCatching {
        val wifi = context.getSystemService(Context.WIFI_SERVICE) as WifiManager
        wifi.createMulticastLock("qbank-discovery").apply {
            setReferenceCounted(false)
            acquire()
        }
    }.getOrNull()

    // ---------------------------------------------------------------- 同网段扫描

    /** 逐个试探 /24 网段里的 8787 端口；只保留 TCP 能连上的候选，再由 [verifyAll] 核实。 */
    private suspend fun scanSubnet(): List<Server> = coroutineScope {
        val hosts = subnetHosts()
        if (hosts.isEmpty()) return@coroutineScope emptyList()

        val gate = Semaphore(SCAN_CONCURRENCY)
        hosts.map { host ->
            async {
                gate.withPermit {
                    if (canConnect(host, DEFAULT_HTTP_PORT)) {
                        Server(name = "", host = host, port = DEFAULT_HTTP_PORT)
                    } else {
                        null
                    }
                }
            }
        }.awaitAll().filterNotNull()
    }

    /** 每个 IPv4 网卡的可用主机地址（仅 /24~/30，跳过自身与网络/广播地址）。 */
    internal fun subnetHosts(): List<String> {
        val out = LinkedHashSet<String>()
        for (nic in interfaces()) {
            if (!runCatching { nic.isUp }.getOrDefault(false)) continue
            if (runCatching { nic.isLoopback }.getOrDefault(true)) continue
            for (entry in runCatching { nic.interfaceAddresses }.getOrDefault(emptyList())) {
                out += hostsOf(entry) ?: continue
                if (out.size >= SCAN_HOST_LIMIT) return out.take(SCAN_HOST_LIMIT)
            }
        }
        return out.toList()
    }

    private fun hostsOf(entry: InterfaceAddress): List<String>? {
        val ip = entry.address as? Inet4Address ?: return null
        val prefix = entry.networkPrefixLength.toInt()
        if (prefix < 24 || prefix > 30) return null

        val local = ipToInt(ip.address)
        val mask = -1 shl (32 - prefix)
        val network = local and mask
        val size = 1 shl (32 - prefix)
        val out = ArrayList<String>(size)
        for (offset in 1 until size - 1) {
            val value = network + offset
            if (value == local) continue
            out += intToIp(value)
        }
        return out
    }

    private fun canConnect(host: String, port: Int): Boolean = try {
        Socket().use { it.connect(InetSocketAddress(host, port), SCAN_TIMEOUT_MS) }
        true
    } catch (e: IOException) {
        false
    }

    private fun ipToInt(address: ByteArray): Int =
        ((address[0].toInt() and 0xFF) shl 24) or
            ((address[1].toInt() and 0xFF) shl 16) or
            ((address[2].toInt() and 0xFF) shl 8) or
            (address[3].toInt() and 0xFF)

    private fun intToIp(value: Int): String =
        "${(value ushr 24) and 0xFF}.${(value ushr 16) and 0xFF}.${(value ushr 8) and 0xFF}.${value and 0xFF}"

    private fun interfaces(): List<NetworkInterface> =
        runCatching { Collections.list(NetworkInterface.getNetworkInterfaces()) }.getOrDefault(emptyList())

    // ---------------------------------------------------------------- 健康检查

    /** 并发核实候选地址；只留 `/healthz` 明确 `ok=true` 的，顺带补上机器名与版本。 */
    private suspend fun verifyAll(candidates: List<Server>): List<Server> = coroutineScope {
        candidates.distinctBy { it.host to it.port }
            .map { candidate -> async { verify(candidate) } }
            .awaitAll()
            .filterNotNull()
            .sortedWith(compareBy<Server> { it.name.lowercase() }.thenBy { it.host })
    }

    private fun verify(server: Server): Server? {
        val conn = runCatching {
            URL("${server.baseUrl}/healthz").openConnection() as HttpURLConnection
        }.getOrNull() ?: return null
        return try {
            conn.connectTimeout = HEALTH_TIMEOUT_MS
            conn.readTimeout = HEALTH_TIMEOUT_MS
            conn.requestMethod = "GET"
            if (conn.responseCode !in 200..299) return null
            val text = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val json = runCatching { JSONObject(text) }.getOrNull() ?: return null
            if (!json.optBoolean("ok", false)) return null
            server.copy(
                name = json.optString("name").trim().ifBlank { server.name.ifBlank { server.host } },
                version = json.optString("version").trim().ifBlank { server.version },
                verified = true,
            )
        } catch (e: IOException) {
            null
        } finally {
            conn.disconnect()
        }
    }
}
