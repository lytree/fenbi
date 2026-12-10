package com.lytree.qbank.ui.settings

import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.addCallback
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.BuildConfig
import com.lytree.qbank.R
import com.lytree.qbank.data.backup.BackupManager
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.ServerDiscovery
import com.lytree.qbank.data.cloud.SyncEngine
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.offline.DownloadTask
import com.lytree.qbank.data.offline.PaperDownloads
import com.lytree.qbank.databinding.FragmentSettingsBinding
import com.lytree.qbank.ui.FbDialog
import com.lytree.qbank.ui.Refreshable
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

/**
 * 设置：只保留「服务器账号」与「云端快照」。
 *
 * 题目编辑已经迁到 Web / Server：这里负责登录、从服务器下载最新题库、把作答记录同步上去，
 * 以及把本机整库备份上传 / 下载恢复。判题与作答逻辑仍全部在端上。
 */
class SettingsFragment : Fragment(), Refreshable {

    private var _binding: FragmentSettingsBinding? = null
    private val binding get() = _binding!!
    private lateinit var db: QBankDb
    private var busy = false

    companion object {
        private const val ARG_ROOT_TAB = "root_tab"

        /** 作为底部「设置」Tab 的首页：不显示返回键，返回键交还给系统。 */
        fun newRootTab(): SettingsFragment = SettingsFragment().apply {
            arguments = Bundle().apply { putBoolean(ARG_ROOT_TAB, true) }
        }
    }

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, s: Bundle?): View {
        _binding = FragmentSettingsBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        db = QBankDb.get(requireContext())
        binding.titleBar.usePageTitleStyle()
        binding.titleBar.setTitle(getString(R.string.page_settings))
        // 一级 Tab 没有上一页可退；从记录页齿轮进来时仍是带返回键的二级页。
        if (arguments?.getBoolean(ARG_ROOT_TAB) == true) {
            binding.titleBar.showBack(false)
        } else {
            binding.titleBar.showBack(true)
            val back = { parentFragmentManager.popBackStack() }
            binding.titleBar.onBack = back
            requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner) { back() }
        }

        val session = CloudSync.load(requireContext())
        binding.etBaseUrl.setText(session?.baseUrl.orEmpty())
        binding.etIdentifier.setText(session?.identifier.orEmpty())

        binding.btnLogin.setOnClickListener { login() }
        binding.btnLogout.setOnClickListener { logout() }
        binding.btnDiscover.setOnClickListener { discoverAndFill(manual = true) }
        binding.btnSyncLibrary.setOnClickListener { syncLibrary() }
        binding.btnSyncRecords.setOnClickListener { syncRecords() }
        binding.btnUpload.setOnClickListener { uploadBackup() }
        binding.btnRefresh.setOnClickListener { refreshSnapshots() }
        binding.btnLocalBackup.setOnClickListener { openLocalBackup() }
        binding.btnAiSettings.setOnClickListener { com.lytree.qbank.ui.AiSettingsDialog.show(requireContext()) }
        binding.btnClearMediaCache.setOnClickListener { confirmClearMediaCache() }
        binding.swWifiOnlyImages.setChecked(
            com.lytree.qbank.data.media.MediaPrefs.wifiOnlyImages(requireContext()),
            animate = false,
        )
        binding.swWifiOnlyImages.onCheckedChange = { checked ->
            com.lytree.qbank.data.media.MediaPrefs.setWifiOnlyImages(requireContext(), checked)
            toast(if (checked) "配图只在 Wi-Fi 下预取" else "允许移动网络预取配图")
            refreshMediaCacheSize()
        }
        binding.tvSnapshotEmpty.visibility = View.GONE

        renderVersion()
        renderSession()
        refreshMediaCacheSize()

        // 还没登录、地址也空着：静默搜一次局域网，省掉「去电脑上查 IP」这一步。
        if (session == null && binding.etBaseUrl.text.isNullOrBlank()) {
            discoverAndFill(manual = false)
        }
    }

    // ---------------------------------------------------------------- 自动发现

    /**
     * 局域网自动发现（docs/21 §16）：同一 Wi-Fi 下广播找服务端，命中后把地址填进输入框。
     * [manual] 为 false 时是进页面时的静默搜索——找不到就什么都不做，不打扰用户。
     */
    private fun discoverAndFill(manual: Boolean) {
        if (busy) return
        // 协程里拿不到 Fragment 的 context 时不能炸：进页面就先取好 applicationContext。
        val appContext = requireContext().applicationContext
        runTask(if (manual) "正在搜索局域网服务器…" else "正在搜索局域网…") {
            val found = ServerDiscovery.discover(appContext) { label ->
                Handler(Looper.getMainLooper()).post { setProgress(-1f, label) }
            }
            withContext(Dispatchers.Main) { onDiscovered(found, manual) }
        }
    }

    private fun onDiscovered(found: List<ServerDiscovery.Server>, manual: Boolean) {
        if (_binding == null) return
        if (found.isEmpty()) {
            binding.tvDiscoverHint.visibility = View.GONE
            if (manual) {
                FbDialog.alert(
                    requireContext(),
                    "没找到服务器。可以逐项确认：\n\n" +
                        "· 手机和电脑连的是同一个 Wi-Fi\n" +
                        "· 服务端用 http://0.0.0.0:8787 启动（只听 127.0.0.1 时手机连不上）\n" +
                        "· 电脑防火墙放行 TCP 8787 与 UDP 48787\n" +
                        "· 路由器没开「AP 隔离」\n\n" +
                        "仍然找不到时，手动填写电脑的局域网 IP 即可。",
                    title = "未发现服务器",
                    okText = "知道了",
                )
            }
            return
        }
        if (found.size == 1) {
            applyServer(found[0])
            return
        }
        FbDialog.list(
            requireContext(),
            title = "选择服务器",
            items = found.map { it.label }.toTypedArray(),
        ) { index -> applyServer(found[index]) }
    }

    private fun applyServer(server: ServerDiscovery.Server) {
        if (_binding == null) return
        binding.etBaseUrl.setText(server.baseUrl)
        binding.tvDiscoverHint.visibility = View.VISIBLE
        binding.tvDiscoverHint.text = buildString {
            append("已发现：")
            append(server.label)
            if (server.version.isNotBlank()) append("（v${server.version}）")
            if (!server.verified) append("，健康检查没通过")
        }
        toast(
            if (server.verified) "已填入服务器地址，输入账号密码登录即可"
            else "已填入地址，但 /healthz 没通过，可能端口或防火墙有问题"
        )
    }

    // ---------------------------------------------------------------- 账号

    private fun login() {
        val base = binding.etBaseUrl.text.toString().trim()
        val identifier = binding.etIdentifier.text.toString().trim()
        val password = binding.etPassword.text.toString()
        if (base.isEmpty() || identifier.isEmpty() || password.isEmpty()) {
            toast("服务地址、账号、密码都要填")
            return
        }
        runTask("正在登录…") {
            val session = CloudSync.login(requireContext(), base, identifier, password)
            binding.etPassword.setText("")
            withContext(Dispatchers.Main) {
                renderSession()
                refreshSnapshots()
            }
            session
        }
    }

    private fun logout() {
        CloudSync.clear(requireContext())
        renderSession()
        renderSnapshots(emptyList())
        toast("已退出登录，本地数据不受影响")
    }

    private fun renderSession() {
        val session = CloudSync.load(requireContext())
        binding.tvSession.text = if (session != null) {
            "已登录：${session.identifier}"
        } else {
            "未登录。登录后可以下载题库、同步作答记录与上传备份。"
        }
        binding.btnSyncLibrary.isEnabled = session != null && !busy
        binding.btnSyncRecords.isEnabled = session != null && !busy
        binding.btnUpload.isEnabled = session != null && !busy
        binding.btnRefresh.isEnabled = session != null && !busy
        binding.btnDiscover.isEnabled = !busy
        binding.btnLogout.visibility = if (session != null) View.VISIBLE else View.GONE
    }

    // ---------------------------------------------------------------- 题库

    /**
     * 显式「全量同步」：先拉轻量目录，再逐卷下载全部正文与资源。
     *
     * 这是用户主动确认后的整库路径；进入题库首页不会走这里，也不会预取任何详情/媒体。
     * 安装按 paper gid 原地 upsert，不再调用会拆组清记录的 `importSets(replace = true)`。
     */
    private fun syncLibrary() {
        val session = CloudSync.load(requireContext()) ?: return toast("请先登录")
        runTask("正在读取题库目录…") {
            val catalog = CloudSync.pullCatalog(session) { label ->
                Handler(Looper.getMainLooper()).post { setProgress(-1f, label) }
            }
            if (catalog.isEmpty()) {
                withContext(Dispatchers.Main) { toast("服务器上还没有题库内容") }
                return@runTask
            }
            val papers = withContext(Dispatchers.IO) { db.applyCatalog(catalog) }
            val gids = catalog.flatMap { set -> set.papers.map { it.gid } }
            setProgress(-1f, "正在下载全部正文（${gids.size} 卷）…")
            val repo = PaperDownloads.bindSession(requireContext(), session)
            repo.enqueuePapers(gids)
            repo.awaitIdle(gids)
            val tasks = repo.refreshTasks().filter { it.paperGid in gids }
            val done = tasks.count { it.state == DownloadTask.STATE_DOWNLOADED }
            val failed = tasks.count { it.state == DownloadTask.STATE_FAILED }
            withContext(Dispatchers.Main) {
                toast(
                    buildString {
                        append("全量同步完成：目录 ${catalog.size} 组 / $papers 卷，成功 $done 卷")
                        if (failed > 0) append("，失败 $failed 卷（旧包与学习记录已保留，可在试卷页重试）")
                    }
                )
            }
        }
    }

    /** 作答记录增量同步：上行本地新记录，拉取服务器上的变更。 */
    private fun syncRecords() {
        val session = CloudSync.load(requireContext()) ?: return toast("请先登录")
        runTask("正在同步作答记录…") {
            val report = withContext(Dispatchers.IO) {
                SyncEngine(db, serverDeviceId()).sync(session)
            }
            val text = buildString {
                append("同步完成：上行 ${report.pushed} 条")
                if (report.conflicts > 0) append("，冲突 ${report.conflicts} 条")
                if (report.pulled > 0) append("，拉取 ${report.pulled} 条")
                if (report.errors.isNotEmpty()) append("；${report.errors.first()}")
            }
            withContext(Dispatchers.Main) { toast(text) }
        }
    }

    /** 设备标识：首次同步时生成并固定下来，服务端用它标记变更来源。 */
    private fun serverDeviceId(): String {
        val prefs = requireContext().getSharedPreferences("qbank-cloud", android.content.Context.MODE_PRIVATE)
        prefs.getString("deviceId", null)?.let { return it }
        val id = UUID.randomUUID().toString()
        prefs.edit().putString("deviceId", id).apply()
        return id
    }

    // ---------------------------------------------------------------- 本地备份

    private fun openLocalBackup() {
        parentFragmentManager.beginTransaction()
            .replace(R.id.container, com.lytree.qbank.ui.backup.LocalBackupFragment())
            .addToBackStack(null)
            .commit()
    }

    // ---------------------------------------------------------------- 离线资源缓存

    /**
     * 显示公式 SVG 与 `/v1/files` 配图占用的空间。
     *
     * 这两份缓存只影响「断网时能否显示」，题库、作答记录、笔迹都不在这里，
     * 所以清理是安全的；统计在后台线程做，避免目录遍历卡住首屏。
     */
    private fun refreshMediaCacheSize() {
        val context = requireContext().applicationContext
        viewLifecycleOwner.lifecycleScope.launch {
            val bytes = withContext(Dispatchers.IO) {
                com.lytree.qbank.data.formula.FormulaStore.sizeBytes(context) +
                    com.lytree.qbank.data.media.MediaCache.sizeBytes(context)
            }
            val text = if (bytes <= 0) {
                "当前没有离线缓存。同步题库时会自动下载公式和配图。"
            } else {
                "已占用 ${humanSize(bytes)}（公式 SVG + 配图）。清理只删这两类缓存，" +
                    "不影响题库、作答记录与笔迹。"
            }
            _binding?.tvMediaCache?.text = text
        }
    }

    private fun confirmClearMediaCache() {
        val context = requireContext().applicationContext
        FbDialog.confirm(
            requireContext(),
            message = "会删除本机已下载的公式 SVG 与配图，题库和作答记录不受影响。" +
                "清理后断网时这些内容可能显示原始 TeX 或占位。",
            okText = "清理",
            cancelText = "取消",
            onOk = {
                viewLifecycleOwner.lifecycleScope.launch {
                    withContext(Dispatchers.IO) {
                        com.lytree.qbank.data.formula.FormulaStore.clear(context)
                        com.lytree.qbank.data.media.MediaCache.clear(context)
                    }
                    toast("离线缓存已清理")
                    refreshMediaCacheSize()
                }
            },
        )
    }

    // ---------------------------------------------------------------- 快照

    private fun uploadBackup() {
        val session = CloudSync.load(requireContext()) ?: return toast("请先登录")
        runTask("正在打包本机数据…") { progress ->
            val outcome = BackupManager.runBackup(requireContext()) { p, label ->
                Handler(Looper.getMainLooper()).post { setProgress(p, label) }
            }
            setProgress(-1f, "正在上传…")
            CloudSync.upload(
                session = session,
                file = outcome.localFile,
                manifestJson = outcome.manifest.toJson().toString(),
                device = Build.MODEL,
            ) { p ->
                Handler(Looper.getMainLooper()).post { setProgress(p, "正在上传 ${(p * 100).toInt()}%") }
            }
            withContext(Dispatchers.Main) {
                toast("备份已上传")
                refreshSnapshots()
            }
        }
    }

    private fun refreshSnapshots() {
        val session = CloudSync.load(requireContext()) ?: run {
            renderSnapshots(emptyList())
            return
        }
        viewLifecycleOwner.lifecycleScope.launch {
            val snapshots = withContext(Dispatchers.IO) {
                runCatching { CloudSync.list(session) }.getOrDefault(emptyList())
            }
            if (_binding == null) return@launch
            renderSnapshots(snapshots)
        }
    }

    private fun renderSnapshots(snapshots: List<CloudSync.Snapshot>) {
        val box = binding.snapshotList
        box.removeAllViews()
        binding.tvSnapshotEmpty.visibility = if (snapshots.isEmpty()) View.VISIBLE else View.GONE
        binding.tvSnapshotEmpty.text = if (CloudSync.load(requireContext()) == null) {
            "登录后可查看云端快照。"
        } else {
            "云端还没有备份。"
        }
        val fmt = SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.getDefault())
        snapshots.forEach { snapshot ->
            val row = LinearLayout(requireContext()).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = android.view.Gravity.CENTER_VERTICAL
                setPadding(0, dp(10), 0, dp(10))
            }
            val info = TextView(requireContext()).apply {
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
                text = buildString {
                    append(fmt.format(Date(snapshot.createdAt)))
                    append("\n")
                    append(snapshot.device.ifBlank { "未知设备" })
                    append(" · ")
                    append("${snapshot.papers} 卷 / ${snapshot.questions} 题 · ")
                    append(humanSize(snapshot.bytes))
                }
                setTextColor(requireContext().getColor(R.color.fb_text_secondary))
                textSize = 13f
            }
            val restore = TextView(requireContext()).apply {
                text = "恢复"
                textSize = 14f
                gravity = android.view.Gravity.CENTER
                setTextColor(requireContext().getColor(R.color.fb_primary))
                setPadding(dp(14), dp(8), dp(14), dp(8))
                setOnClickListener { confirmRestore(snapshot, fmt) }
            }
            row.addView(info)
            row.addView(restore)
            box.addView(row)
        }
    }

    private fun confirmRestore(snapshot: CloudSync.Snapshot, fmt: SimpleDateFormat) {
        FbDialog.confirm(
            requireContext(),
            "用 ${fmt.format(Date(snapshot.createdAt))} 的云端备份覆盖本机？\n\n" +
                "试卷、作答记录、笔迹与设置都会被替换，恢复完成后 App 会自动重启。",
            okText = "下载并恢复",
            onOk = { downloadAndRestore(snapshot) }
        )
    }

    private fun downloadAndRestore(snapshot: CloudSync.Snapshot) {
        val session = CloudSync.load(requireContext()) ?: return toast("请先登录")
        runTask("正在下载备份…") { progress ->
            val dir = File(requireContext().cacheDir, "cloud-restore").apply { mkdirs() }
            val zip = File(dir, "qbank-cloud-${snapshot.id}.zip")
            CloudSync.download(session, snapshot.id, zip) { p ->
                Handler(Looper.getMainLooper()).post { setProgress(p, "正在下载 ${(p * 100).toInt()}%") }
            }
            setProgress(-1f, "正在恢复…")
            BackupManager.restore(requireContext(), zip) { p, label ->
                Handler(Looper.getMainLooper()).post { setProgress(p, label) }
            }
            zip.delete()
            withContext(Dispatchers.Main) { announceRestart() }
        }
    }

    private fun announceRestart() {
        val dialog = FbDialog.alert(
            requireContext(),
            "云端备份已恢复。\n\nApp 需要重启一次才能读到新数据。",
            title = "恢复完成",
            okText = "重启",
            onOk = { restartApp() }
        )
        dialog.setCancelable(false)
        dialog.setCanceledOnTouchOutside(false)
    }

    private fun restartApp() {
        val ctx = requireContext()
        val intent = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return
        intent.addFlags(android.content.Intent.FLAG_ACTIVITY_CLEAR_TASK or android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        ctx.startActivity(intent)
        Process.killProcess(Process.myPid())
    }

    // ---------------------------------------------------------------- 任务外壳

    /**
     * 统一的任务外壳：忙碌时挡重复点击，进度条只在任务期间出现。
     * [block] 在协程里执行；异常统一弹窗提示。
     */
    private fun runTask(title: String, block: suspend (report: (Float, String) -> Unit) -> Unit) {
        if (busy) return
        busy = true
        renderSession()
        showProgress(title)
        viewLifecycleOwner.lifecycleScope.launch {
            try {
                block { p, label -> setProgress(p, label) }
            } catch (e: CloudSync.CloudSyncException) {
                toast(e.message ?: "请求失败")
            } catch (e: Exception) {
                toast(e.message ?: "操作失败")
            } finally {
                busy = false
                if (_binding != null) {
                    hideProgress()
                    renderSession()
                }
            }
        }
    }

    private fun showProgress(title: String) {
        binding.progressBox.visibility = View.VISIBLE
        binding.progressBar.isIndeterminate = true
        binding.tvProgress.text = title
    }

    private fun setProgress(value: Float, label: String) {
        if (_binding == null) return
        binding.progressBar.isIndeterminate = value < 0f
        if (value >= 0f) binding.progressBar.progress = (value * 100).toInt()
        binding.tvProgress.text = label
    }

    private fun hideProgress() {
        binding.progressBox.visibility = View.GONE
        binding.progressBar.isIndeterminate = true
    }

    // ---------------------------------------------------------------- 杂项

    private fun renderVersion() {
        binding.tvVersion.text = if (BuildConfig.DEBUG) {
            getString(R.string.settings_version_debug, BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE)
        } else {
            BuildConfig.VERSION_NAME
        }
    }

    private fun humanSize(bytes: Long): String = when {
        bytes >= 1024 * 1024 -> String.format(Locale.CHINA, "%.1f MB", bytes / 1024.0 / 1024.0)
        bytes >= 1024 -> String.format(Locale.CHINA, "%.0f KB", bytes / 1024.0)
        else -> "$bytes B"
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density + 0.5f).toInt()

    private fun toast(text: String) {
        if (_binding == null) return
        Toast.makeText(requireContext(), text, Toast.LENGTH_SHORT).show()
    }

    override fun refresh() = Unit

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }
}
