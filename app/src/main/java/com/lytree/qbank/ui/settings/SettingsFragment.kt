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
import com.lytree.qbank.data.cloud.SyncEngine
import com.lytree.qbank.data.db.QBankDb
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

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, s: Bundle?): View {
        _binding = FragmentSettingsBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        db = QBankDb.get(requireContext())
        binding.titleBar.usePageTitleStyle()
        binding.titleBar.setTitle(getString(R.string.page_settings))
        binding.titleBar.showBack(true)
        val back = { parentFragmentManager.popBackStack() }
        binding.titleBar.onBack = back
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner) { back() }

        val session = CloudSync.load(requireContext())
        binding.etBaseUrl.setText(session?.baseUrl.orEmpty())
        binding.etIdentifier.setText(session?.identifier.orEmpty())

        binding.btnLogin.setOnClickListener { login() }
        binding.btnLogout.setOnClickListener { logout() }
        binding.btnChangePassword.setOnClickListener { changePassword() }
        binding.btnSyncLibrary.setOnClickListener { syncLibrary() }
        binding.btnSyncRecords.setOnClickListener { syncRecords() }
        binding.btnUpload.setOnClickListener { uploadBackup() }
        binding.btnRefresh.setOnClickListener { refreshSnapshots() }
        binding.btnLocalBackup.setOnClickListener { openLocalBackup() }
        binding.tvSnapshotEmpty.visibility = View.GONE

        renderVersion()
        renderSession()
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
            if (session.accountId.isBlank()) {
                val profile = CloudSync.fetchMe(requireContext(), session)
                if (profile.accountId.isBlank()) error("服务器未返回账号 id，暂时无法同步记录")
            }
            val current = CloudSync.load(requireContext()) ?: session
            withContext(Dispatchers.IO) { db.claimUnownedRecords(current.accountId) }
            withContext(Dispatchers.Main) {
                binding.etPassword.setText("")
                renderSession()
                if (current.isAdmin) refreshSnapshots()
            }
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
        binding.tvSession.text = when {
            session == null -> "未登录也可以做题、查看本机记录。登录后可下载题库并同步本人记录。"
            session.isStudent -> buildString {
                append("学号：").append(session.identifier)
                if (session.displayName.isNotBlank()) append("\n姓名：").append(session.displayName)
                if (session.className.isNotBlank()) append("\n班级：").append(session.className)
            }
            else -> "已登录：${session.displayName.ifBlank { session.identifier }}" +
                if (session.role.isNotBlank()) "（${session.role}）" else ""
        }
        binding.etIdentifier.isEnabled = session == null && !busy
        binding.etPassword.isEnabled = session == null && !busy
        binding.btnLogin.visibility = if (session == null) View.VISIBLE else View.GONE
        binding.btnLogin.isEnabled = !busy
        binding.btnSyncLibrary.isEnabled = session != null && !busy
        binding.btnSyncRecords.isEnabled = session?.accountId?.isNotBlank() == true && !busy
        binding.btnUpload.isEnabled = session?.isAdmin == true && !busy
        binding.btnRefresh.isEnabled = session?.isAdmin == true && !busy
        binding.btnChangePassword.visibility = if (session != null) View.VISIBLE else View.GONE
        binding.btnChangePassword.isEnabled = !busy
        binding.btnLogout.visibility = if (session != null) View.VISIBLE else View.GONE
        // 学生绝不能看到整库上传/恢复；未知角色也按最小权限隐藏，仅 admin 保留旧功能。
        val admin = session?.isAdmin == true
        binding.boxCloudBackup.visibility = if (admin) View.VISIBLE else View.GONE
        binding.boxLocalBackup.visibility = if (admin) View.VISIBLE else View.GONE
    }

    private fun changePassword() {
        val session = CloudSync.load(requireContext()) ?: return toast("请先登录")
        FbDialog.input(
            requireContext(),
            title = "修改密码",
            hint = "当前密码",
            multiline = false,
            password = true,
            okText = "下一步",
            onOk = { oldPassword ->
                if (oldPassword.isBlank()) {
                    toast("请输入当前密码")
                    return@input
                }
                FbDialog.input(
                    requireContext(),
                    title = "设置新密码",
                    hint = "新密码（至少 6 位）",
                    multiline = false,
                    password = true,
                    onOk = { newPassword ->
                        if (newPassword.length < 6) {
                            toast("新密码至少 6 位")
                            return@input
                        }
                        updatePassword(session, oldPassword, newPassword)
                    }
                )
            }
        )
    }

    private fun updatePassword(session: CloudSync.Session, oldPassword: String, newPassword: String) {
        runTask("正在修改密码…") {
            CloudSync.changePassword(session, oldPassword, newPassword)
            withContext(Dispatchers.Main) { toast("密码已修改") }
        }
    }

    // ---------------------------------------------------------------- 题库

    /** 从服务器拉取全部题库；同名组覆盖，作答记录按题目内容指纹尽量保留 */
    private fun syncLibrary() {
        val session = CloudSync.load(requireContext()) ?: return toast("请先登录")
        runTask("正在下载题库…") { progress ->
            val sets = CloudSync.pullLibrary(session) { label ->
                Handler(Looper.getMainLooper()).post { setProgress(-1f, label) }
            }
            if (sets.isEmpty()) {
                withContext(Dispatchers.Main) { toast("服务器上还没有题库内容") }
                return@runTask
            }
            setProgress(-1f, "正在写入本地题库…")
            val imported = withContext(Dispatchers.IO) {
                db.importSets(sets, replace = true, reuseQuestionIds = true)
            }
            val questions = imported.sumOf { it.questionCount }
            withContext(Dispatchers.Main) {
                toast("已下载 ${imported.size} 个题库组 / $questions 道题")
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
