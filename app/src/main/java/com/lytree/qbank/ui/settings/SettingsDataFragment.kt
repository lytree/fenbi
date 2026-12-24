package com.lytree.qbank.ui.settings

import android.os.Build
import android.os.Bundle
import android.os.Process
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.addCallback
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.R
import com.lytree.qbank.data.backup.BackupManager
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.databinding.FragmentSettingsDataBinding
import com.lytree.qbank.data.backup.BackupArchive
import com.lytree.qbank.ui.widget.FbDialog
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 数据与备份：自建服务端云端快照 + 本地整库备份。
 */
class SettingsDataFragment : SettingsTaskFragment() {

    private var _binding: FragmentSettingsDataBinding? = null
    private val binding get() = _binding!!

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentSettingsDataBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        binding.titleBar.setTitle("数据与备份")
        binding.titleBar.showBack(true)
        val back = { parentFragmentManager.popBackStack() }
        binding.titleBar.onBack = back
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner) { back() }

        binding.btnUpload.setOnClickListener { uploadBackup() }
        binding.btnRefresh.setOnClickListener { refreshSnapshots() }
        binding.btnLocalBackup.setOnClickListener { openLocalBackup() }
        binding.tvSnapshotEmpty.visibility = View.GONE

        renderSession()
        refreshSnapshots()
    }

    override fun progressViews(): ProgressViews? = _binding?.let {
        ProgressViews(it.progressBox, it.progressBar, it.tvProgress)
    }

    override fun onBusyChanged() = renderSession()

    private fun renderSession() {
        if (_binding == null) return
        val loggedIn = CloudSync.load(requireContext()) != null
        binding.btnUpload.isEnabled = loggedIn && !busy
        binding.btnRefresh.isEnabled = loggedIn && !busy
    }

    // ---------------------------------------------------------------- 本地备份

    private fun openLocalBackup() {
        parentFragmentManager.beginTransaction()
            .replace(R.id.container, com.lytree.qbank.ui.backup.LocalBackupFragment())
            .addToBackStack(null)
            .commit()
    }

    // ---------------------------------------------------------------- 云端快照

    private fun uploadBackup() {
        val session = CloudSync.load(requireContext()) ?: return toast("请先登录")
        runTask("正在打包本机数据…") {
            val outcome = BackupManager.runBackup(requireContext()) { p, label ->
                postProgress(p, label)
            }
            setProgress(-1f, "正在上传…")
            CloudSync.upload(
                session = session,
                file = outcome.localFile,
                manifestJson = outcome.manifest.toJson().toString(),
                device = Build.MODEL,
            ) { p ->
                postProgress(p, "正在上传 ${(p * 100).toInt()}%")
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
                gravity = Gravity.CENTER_VERTICAL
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
                gravity = Gravity.CENTER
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
        if (busy) return
        val session = CloudSync.load(requireContext()) ?: return toast("请先登录")
        runTask("正在下载并校验备份…") { _ ->
            val dir = File(requireContext().cacheDir, "cloud-restore").apply { mkdirs() }
            val zip = File(dir, "qbank-cloud-${snapshot.id}.zip")
            var openedForCleanup: BackupArchive.Opened? = null
            var confirmationShown = false
            try {
                CloudSync.download(session, snapshot.id, zip) { p ->
                    postProgress(p, "正在下载 ${(p * 100).toInt()}%")
                }
                setProgress(-1f, "正在校验备份包…")
                val opened = BackupManager.openForRestore(requireContext(), zip)
                openedForCleanup = opened
                zip.delete()
                if (_binding == null) {
                    BackupManager.discardOpened(opened)
                    openedForCleanup = null
                    return@runTask
                }
                withContext(Dispatchers.Main) {
                    FbDialog.confirm(
                        requireContext(),
                        cloudRestoreConfirmationMessage(snapshot, opened, fmt),
                        okText = "创建安全备份并恢复",
                        cancelText = "取消",
                        title = "确认恢复云端备份",
                        destructive = true,
                        onOk = { installCloudRestore(opened) },
                        onCancel = { BackupManager.discardOpened(opened) },
                    )
                }
                confirmationShown = true
                openedForCleanup = null  // 由 onOk / onCancel 接管
            } catch (e: Exception) {
                if (!confirmationShown) openedForCleanup?.let { BackupManager.discardOpened(it) }
                zip.delete()
                throw e
            }
        }
    }

    private fun cloudRestoreConfirmationMessage(
        snapshot: CloudSync.Snapshot,
        opened: BackupArchive.Opened,
        fmt: SimpleDateFormat,
    ): String {
        val manifest = opened.manifest
        val sourceTime = if (snapshot.createdAt > 0) fmt.format(Date(snapshot.createdAt)) else "未知"
        val counts = manifest.counts
        return buildString {
            append("云端快照：").append(sourceTime).append('\n')
            append("来源设备：").append(snapshot.device.ifBlank { "未知" }).append('\n')
            append("App 版本：").append(
                manifest.versionName.ifBlank { snapshot.versionName.ifBlank { "未知" } }
            ).append('\n')
            append("备份大小：").append(humanSize(snapshot.bytes)).append('\n')
            append("内容：")
                .append(counts["papers"] ?: snapshot.papers).append(" 卷 / ")
                .append(counts["questions"] ?: snapshot.questions).append(" 题 / ")
                .append(counts["records"] ?: 0).append(" 条记录 / ")
                .append(manifest.imageCount).append(" 张配图\n")
            append("校验已通过：app tag / schema / 数据库 MD5 / dbVersion；配图目录与恢复内容会继续检查。\n\n")
            append("将恢复 / 覆盖：\n")
            append("· 试卷、题目、作答、草稿、成绩、笔迹、每题用时、会话明细\n")
            append("· 收藏、笔记、已掌握 / 复习状态与复习事件\n")
            append("· 应用私有配图；备份中包含的偏好设置\n\n")
            append("实际未包含或不清空的偏好：backup_meta、ai_grading_settings；其他当前偏好也不会凭空补入。\n\n")
            append("确认后会先创建完整安全备份，再覆盖当前数据；恢复完成后 App 自动重启。\n")
            append("恢复失败会回滚；恢复成功后如需撤销，可用刚创建的安全备份重新恢复。")
        }
    }

    private fun installCloudRestore(opened: BackupArchive.Opened) {
        runTask("正在创建安全备份…") { _ ->
            var safetyBackupName = ""
            try {
                val safetyBackup = BackupManager.createSafetyBackup(requireContext()) { p, label ->
                    postProgress(p, label)
                }.localFile
                safetyBackupName = safetyBackup.name
                setProgress(-1f, "正在恢复…")
                BackupManager.installOpened(requireContext(), opened) { p, label ->
                    postProgress(p, label)
                }
                withContext(Dispatchers.Main) { announceRestart(safetyBackupName) }
            } catch (e: Exception) {
                BackupManager.discardOpened(opened)
                val suffix = if (safetyBackupName.isBlank()) "" else "\n\n已创建安全备份：$safetyBackupName"
                withContext(Dispatchers.Main) {
                    FbDialog.alert(
                        requireContext(),
                        (e.message ?: "恢复失败") + suffix,
                        title = "恢复失败",
                    )
                }
            }
        }
    }

    private fun announceRestart(safetyBackupName: String) {
        val dialog = FbDialog.alert(
            requireContext(),
            "云端备份已恢复。\n\n安全备份：$safetyBackupName\n\nApp 需要重启一次才能读到新数据。",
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

    // ---------------------------------------------------------------- 杂项

    private fun humanSize(bytes: Long): String = when {
        bytes >= 1024 * 1024 -> String.format(Locale.CHINA, "%.1f MB", bytes / 1024.0 / 1024.0)
        bytes >= 1024 -> String.format(Locale.CHINA, "%.0f KB", bytes / 1024.0)
        else -> "$bytes B"
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density + 0.5f).toInt()

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }
}
