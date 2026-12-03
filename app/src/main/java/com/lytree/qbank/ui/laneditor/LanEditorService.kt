package com.lytree.qbank.ui.laneditor

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.MutableLiveData
import com.lytree.qbank.R

/** 服务状态：界面观察它，不用去摸 Service 实例 */
object LanEditorStatus {
    val running = MutableLiveData(false)
    val url = MutableLiveData("")
    val message = MutableLiveData("")
}

/**
 * 前台服务：把 [LanEditorServer] 托起来，屏幕熄了、切到别的 App 也不断。
 *
 * 用前台服务而不是「Activity 里起个线程」的原因很实际——加题是坐在电脑前干半小时的活，
 * 手机上要能锁屏、要能切去别的应用；没前台服务，进程一被回收网页就 502。
 * 通知栏常驻一条，写明地址和「停止」，不会偷跑。
 */
class LanEditorService : Service() {

    companion object {
        const val ACTION_START = "com.lytree.qbank.action.LAN_EDITOR_START"
        const val ACTION_STOP = "com.lytree.qbank.action.LAN_EDITOR_STOP"
        const val EXTRA_PORT = "port"

        private const val CHANNEL_ID = "lan_editor"
        private const val NOTIF_ID = 4201

        /** 处理一次请求要占多久 CPU：够一次读 body + 写库即可，过期自动松手 */
        private const val CPU_LOCK_TIMEOUT_MS = 120_000L

        /** 熄屏后额外撑一会儿（人刚锁屏往往还要在电脑上点两下），之后就让 CPU 睡 */
        private const val SCREEN_OFF_CPU_TIMEOUT_MS = 10 * 60_000L

        /** 熄屏且这么久没人访问，就认为用完了：放锁 + 停服务 */
        private const val IDLE_STOP_MS = 30 * 60_000L
        private const val IDLE_TICK_MS = 60_000L

        @Volatile
        private var server: LanEditorServer? = null

        fun isRunning(): Boolean = server?.isRunning == true

        fun pageUrl(): String = server?.pageUrl.orEmpty()

        /**
         * AI 配置里该写的口令：设了密码就是密码，没设就是固定保存的那串。
         * 两种情况都能让 MCP 直发，且配一次长期有效。
         */
        fun aiKey(context: Context): String =
            LanEditorPrefs.password(context) ?: LanEditorPrefs.mcpKey(context)

        fun lastRequest(): String = server?.lastRequest.orEmpty()

        /**
         * 系统是否把本 App 从电池优化里放出来了。
         *
         * 前台服务只保证「进程优先级高」，不保证「熄屏后还能跑」：小米 / HyperOS 的
         * 「省电策略」、原生 Android 的 Doze 都会在屏幕熄灭后冻结后台进程——进程一被 SIGSTOP，
         * TCP 三次握手还由内核照常完成，浏览器就卡在转圈直到超时（不是「连接被拒绝」）。
         * 这一项是 system 侧的开关，App 只能查、不能替用户开。
         */
        fun isBatteryUnrestricted(context: Context): Boolean = runCatching {
            context.getSystemService(PowerManager::class.java)
                ?.isIgnoringBatteryOptimizations(context.packageName) == true
        }.getOrDefault(false)

        fun savedPort(context: Context): Int = LanEditorPrefs.port(context)

        fun savePort(context: Context, port: Int) = LanEditorPrefs.savePort(context, port)

        /**
         * 改访问密码：先落盘，服务在跑就热更新（会话全部失效，网页要重新登录）。
         * 传 null / 空串表示取消密码，网页回到「打开就能用」。
         */
        fun updatePassword(context: Context, password: String?) {
            LanEditorPrefs.savePassword(context, password)
            server?.updatePassword(password)
        }

        fun start(context: Context, port: Int) {
            val intent = Intent(context, LanEditorService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_PORT, port)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun stop(context: Context) {
            val intent = Intent(context, LanEditorService::class.java).apply { action = ACTION_STOP }
            runCatching { context.startService(intent) }
        }
    }

    /** 保活用的两台锁，见 [acquireKeepAlive]；服务停掉就释放 */
    private var wifiLock: WifiManager.WifiLock? = null
    private var cpuLock: PowerManager.WakeLock? = null

    private val idleHandler = Handler(Looper.getMainLooper())

    /** 熄屏后计时：长时间没人访问就自动收工，不用用户记着回来点「停止」 */
    private val idleCheck = object : Runnable {
        override fun run() {
            if (!isRunning()) return
            val pm = getSystemService(PowerManager::class.java)
            val screenOff = pm?.isInteractive == false
            val idleFor = System.currentTimeMillis() - (server?.lastActivityAt ?: System.currentTimeMillis())
            // 还挂着一个等手机确认的发布 / 删除请求时不能停，那是用户正干到一半的活
            val waitingConfirm = !LanEditorConfirm.pending.value.isNullOrEmpty()
            if (screenOff && !waitingConfirm && idleFor >= IDLE_STOP_MS) {
                shutdown()
                // 放在 shutdown 之后：shutdown 会把 message 置成「已停止」，会被覆盖掉
                LanEditorStatus.message.postValue("长时间没有访问，已自动停止（省电）")
                stopSelf()
                return
            }
            idleHandler.postDelayed(this, IDLE_TICK_MS)
        }
    }

    /**
     * 屏幕状态变化时调锁策略：熄屏才需要额外撑 CPU，亮屏时系统本来就醒着，不用占。
     */
    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                Intent.ACTION_SCREEN_OFF -> holdCpuFor(SCREEN_OFF_CPU_TIMEOUT_MS)
                Intent.ACTION_SCREEN_ON -> runCatching {
                    cpuLock?.takeIf { it.isHeld }?.release()
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_SCREEN_OFF)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(screenReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(screenReceiver, filter)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            shutdown()
            stopSelf()
            return START_NOT_STICKY
        }

        // intent 为 null = 进程被系统回收后按 START_STICKY 重启回来的，端口取落盘的那个
        val port = intent?.getIntExtra(EXTRA_PORT, savedPort(this)) ?: savedPort(this)
        savePort(this, port)

        // 一进来就先挂通知：Android 8+ 要求 startForegroundService 后 5 秒内必须 startForeground
        goForeground("正在启动…", "")

        val current = server
        if (current != null && current.isRunning) {
            // 已经在跑（重复点启动）：只把端口变化说清楚，不重建服务
            if (current.pageUrl.contains(":$port/")) {
                acquireKeepAlive()
                publishRunning(current)
            } else {
                LanEditorStatus.message.postValue("服务已在运行：${current.pageUrl}（改端口请先停止）")
                publishRunning(current)
            }
            return START_STICKY
        }

        val store = LanEditorStore(applicationContext)
        val s = LanEditorServer(applicationContext, port, store)
        // 每个请求进来短暂握一下 CPU 锁：只在真要处理时占 CPU，处理完自动过期
        s.onRequest = { holdCpuFor(CPU_LOCK_TIMEOUT_MS) }
        val result = s.start()
        if (result.isSuccess) {
            server = s
            acquireKeepAlive()
            publishRunning(s)
        } else {
            server = null
            val msg = result.exceptionOrNull()?.message ?: "启动失败"
            LanEditorStatus.running.postValue(false)
            LanEditorStatus.url.postValue("")
            LanEditorStatus.message.postValue(msg)
            val nm = getSystemService(NotificationManager::class.java)
            nm.notify(NOTIF_ID, buildNotification("启动失败：$msg", ""))
            stopForeground(STOP_FOREGROUND_DETACH)
            stopSelf()
        }
        // STICKY：进程真被系统收走时，系统会带着 null intent 再拉一次，
        // 服务按落盘端口把监听重新架起来——否则「网页突然连不上」只能靠人回 App 手动点一遍
        return START_STICKY
    }

    /**
     * Android 15 起，前台服务如果按 dataSync 类型跑，累计 6 小时会被系统掐掉并回调这里。
     * 现在清单里用的是 specialUse（没有这个计时器），这里只是兜底：真被掐了就干脆停干净，
     * 别让用户看着通知栏以为还活着。
     */
    @RequiresApi(Build.VERSION_CODES.VANILLA_ICE_CREAM)
    override fun onTimeout(startId: Int, fgsType: Int) {
        shutdown()
        stopSelf()
        LanEditorStatus.message.postValue("系统已结束后台服务（前台服务超时），需要的话重新启动一次")
    }

    private fun publishRunning(s: LanEditorServer) {
        val url = s.pageUrl
        LanEditorStatus.running.postValue(true)
        LanEditorStatus.url.postValue(url)
        LanEditorStatus.message.postValue("同一 Wi-Fi 下用电脑浏览器打开下面这个地址")
        startIdleCheck()
        val nm = getSystemService(NotificationManager::class.java)
        val sub = if (isBatteryUnrestricted(this)) "点开可复制地址；熄屏空闲 30 分钟自动停止"
        else "点开可复制地址；系统限制后台时点「后台保持」放行"
        nm.notify(NOTIF_ID, buildNotification(url, sub))
    }

    // ---------------------------------------------------------------- 保活

    /**
     * 锁策略（省电版）：Wi-Fi 锁常持，CPU 锁按需短持。
     *
     * 只靠「前台服务」挡不住熄屏：Wi-Fi 芯片按 DTIM 周期睡眠（部分 ROM 直接断连）、
     * CPU 进深度睡眠，监听线程没死但被挂起，电脑那边 TCP 握手成功却等不到一个字节。
     * 所以 Wi-Fi 锁要一直在——它只阻止 Wi-Fi 进省电，代价相对可控。
     *
     * 真正贵的是 CPU 锁：PARTIAL_WAKE_LOCK 无限期常持等于「屏幕灭了 CPU 也不许睡」，
     * 通宵挂着就是整夜掉电。现在改成三处短持，任何时刻都不会无限期占着：
     * - 熄屏那一刻握 [SCREEN_OFF_CPU_TIMEOUT_MS]（人刚锁屏往往还要在电脑上点两下）
     * - 每个请求进来握 [CPU_LOCK_TIMEOUT_MS]（够读完 body 写完库）
     * - 亮屏时立刻松手，屏幕本身就是 CPU 的保活
     */
    private fun acquireKeepAlive() {
        if (wifiLock == null) {
            val wm = applicationContext.getSystemService(WifiManager::class.java)
            // 用 FULL 而不是 FULL_LOW_LATENCY：低延迟模式会一直压着 Wi-Fi 不进省电，
            // 而这里只是「别睡死」，局域网网页那点延迟用不着低延迟档
            @Suppress("DEPRECATION")
            val mode = WifiManager.WIFI_MODE_FULL
            wifiLock = runCatching { wm?.createWifiLock(mode, "qbank:lan-editor-wifi") }.getOrNull()
        }
        runCatching { wifiLock?.takeIf { !it.isHeld }?.acquire() }

        if (cpuLock == null) {
            val pm = getSystemService(PowerManager::class.java)
            cpuLock = runCatching {
                pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "qbank:lan-editor-cpu")
            }.getOrNull()
        }
        // 启动瞬间不抢 CPU：屏幕亮着本来就不会睡；熄屏的话由 screenReceiver 补一把
        if (getSystemService(PowerManager::class.java)?.isInteractive == false) {
            holdCpuFor(SCREEN_OFF_CPU_TIMEOUT_MS)
        }
    }

    /** 握一把带超时的 CPU 锁；已经握着就不重复 acquire（引用计数会失衡） */
    private fun holdCpuFor(timeoutMs: Long) {
        val lock = cpuLock ?: run {
            val pm = getSystemService(PowerManager::class.java)
            runCatching {
                pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "qbank:lan-editor-cpu")
            }.getOrNull()?.also { cpuLock = it }
        } ?: return
        if (lock.isHeld) return
        runCatching { lock.acquire(timeoutMs) }
    }

    /** 熄屏 + 长时间没人访问才自动收工；亮屏放着不管不动它（人可能就在旁边） */
    private fun startIdleCheck() {
        idleHandler.removeCallbacks(idleCheck)
        idleHandler.postDelayed(idleCheck, IDLE_TICK_MS)
    }

    private fun releaseKeepAlive() {
        idleHandler.removeCallbacks(idleCheck)
        runCatching { wifiLock?.takeIf { it.isHeld }?.release() }
        wifiLock = null
        runCatching { cpuLock?.takeIf { it.isHeld }?.release() }
        cpuLock = null
    }

    /**
     * 前台化。Android 14+ 用三参版本显式声明类型（清单里是 specialUse）；
     * 10 分钟不升级的老系统没有类型概念，走两参版本。
     */
    private fun goForeground(title: String, sub: String) {
        val n = buildNotification(title, sub)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIF_ID, n)
        }
    }

    private fun shutdown() {
        server?.stop()
        server = null
        releaseKeepAlive()
        // 还在等手机确认的请求（发布 / 回滚 / 删除）一并作废：服务都没了，网页那头也不用再等
        LanEditorConfirm.clear()
        LanEditorStatus.running.postValue(false)
        LanEditorStatus.url.postValue("")
        LanEditorStatus.message.postValue("已停止")
        stopForeground(STOP_FOREGROUND_REMOVE)
    }

    override fun onDestroy() {
        runCatching { unregisterReceiver(screenReceiver) }
        server?.stop()
        server = null
        releaseKeepAlive()
        LanEditorConfirm.clear()
        LanEditorStatus.running.postValue(false)
        super.onDestroy()
    }

    // ---------------------------------------------------------------- 通知

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "局域网编辑器", NotificationManager.IMPORTANCE_LOW).apply {
                description = "在手机上起一个网页服务，电脑加题用"
                setShowBadge(false)
            }
        )
    }

    private fun buildNotification(title: String, sub: String): Notification {
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, LanEditorActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val stop = PendingIntent.getService(
            this, 1,
            Intent(this, LanEditorService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle(title)
            .setContentText(sub)
            .setStyle(NotificationCompat.BigTextStyle().bigText(title))
            .setContentIntent(open)
            .addAction(0, "停止", stop)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }
}
