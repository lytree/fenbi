package com.lytree.qbank.ui.backup

import android.content.Intent
import android.net.Uri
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
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.R
import com.lytree.qbank.data.backup.BackupArchive
import com.lytree.qbank.data.backup.BackupManager
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.databinding.FragmentLocalBackupBinding
import com.lytree.qbank.ui.widget.FbDialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 本地备份与恢复。
 *
 * 备份包只落在本机 `cacheDir/backups`：可以走系统分享存网盘，也可以从文件选择器选回来恢复。
 * 恢复前先用 [BackupManager.openForRestore] 校验（app 标记 / schema / MD5 / 库版本），
 * 校验通过才让用户确认覆盖，失败不会碰本机数据。
 */
class LocalBackupFragment : Fragment() {

    private var _binding: FragmentLocalBackupBinding? = null
    private val binding get() = _binding!!
    private var busy = false

    private val restorePicker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@registerForActivityResult
        copyAndRestore(uri)
    }

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, s: Bundle?): View {
        _binding = FragmentLocalBackupBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        binding.titleBar.usePageTitleStyle()
        binding.titleBar.setTitle("本地备份")
        binding.titleBar.showBack(true)
        val back = { parentFragmentManager.popBackStack() }
        binding.titleBar.onBack = back
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner) { back() }

        binding.btnBackup.setOnClickListener { makeBackup() }
        binding.btnRestoreFile.setOnClickListener { pickRestoreFile() }
        binding.btnCloudUpload.setOnClickListener { uploadCloud() }
        renderFiles()
        renderCloud()
    }

    override fun onResume() {
        super.onResume()
        renderFiles()
        renderCloud()
    }

    // ---------------------------------------------------------------- 备份

    private fun makeBackup() {
        if (busy) return
        busy = true
        showProgress("正在打包本机数据…")
        viewLifecycleOwner.lifecycleScope.launch {
            try {
                val outcome = BackupManager.runBackup(requireContext()) { p, label ->
                    Handler(Looper.getMainLooper()).post { setProgress(p, label) }
                }
                if (_binding == null) return@launch
                hideProgress()
                renderFiles()
                val counts = outcome.manifest.counts
                FbDialog.list(
                    context = requireContext(),
                    title = "备份完成",
                    message = "已生成 ${outcome.localFile.name}\n" +
                        "${counts["papers"] ?: 0} 卷 / ${counts["questions"] ?: 0} 题 / " +
                        "${counts["records"] ?: 0} 条记录，${humanSize(outcome.localFile.length())}",
                    items = arrayOf("分享备份包", "只留在本机"),
                    onPick = { which ->
                        if (which == 0) share(outcome.localFile)
                    }
                )
            } catch (e: Exception) {
                toast(e.message ?: "备份失败")
            } finally {
                busy = false
                if (_binding != null) hideProgress()
            }
        }
    }

    // ---------------------------------------------------------------- 恢复

    private fun pickRestoreFile() {
        if (busy) return
        try {
            restorePicker.launch(arrayOf("application/zip", "application/octet-stream", "*/*"))
        } catch (_: Exception) {
            restorePicker.launch(arrayOf("*/*"))
        }
    }

    /** 选中的 zip 先落到 cache，再走统一校验 / 确认 / 恢复流程。 */
    private fun copyAndRestore(uri: Uri) {
        if (busy) return
        busy = true
        showProgress("正在读取备份包…")
        viewLifecycleOwner.lifecycleScope.launch {
            var pickedTarget: File? = null
            try {
                val ctx = requireContext()
                val dir = File(ctx.cacheDir, "restore-pick").apply { mkdirs() }
                val target = File(dir, "picked-${System.currentTimeMillis()}.zip")
                pickedTarget = target
                withContext(Dispatchers.IO) {
                    val input = ctx.contentResolver.openInputStream(uri)
                        ?: throw IllegalStateException("无法读取这个文件")
                    input.use { source -> target.outputStream().use { source.copyTo(it) } }
                }
                if (_binding == null) {
                    pickedTarget?.delete()
                    busy = false
                    return@launch
                }
                validateAndConfirm(target)
            } catch (e: Exception) {
                pickedTarget?.delete()
                busy = false
                if (_binding != null) {
                    hideProgress()
                    toast(e.message ?: "读取备份包失败")
                }
            }
        }
    }

    /** 先校验不落地；确认后才真正覆盖。校验失败不会碰本机数据。 */
    private suspend fun validateAndConfirm(zip: File) {
        var openedForCleanup: BackupArchive.Opened? = null
        var confirmationShown = false
        try {
            setProgress(-1f, "正在校验备份包…")
            val opened = BackupManager.openForRestore(requireContext(), zip)
            openedForCleanup = opened
            cleanupPickedSource(zip)
            if (_binding == null) {
                BackupManager.discardOpened(opened)
                openedForCleanup = null
                return
            }
            hideProgress()
            busy = false
            FbDialog.confirm(
                requireContext(),
                restoreConfirmationMessage(zip, opened),
                okText = "创建安全备份并恢复",
                cancelText = "取消",
                title = "确认恢复备份",
                destructive = true,
                onOk = { install(opened) },
                onCancel = { BackupManager.discardOpened(opened) },
            )
            confirmationShown = true
            openedForCleanup = null  // 由 onOk / onCancel 接管
        } catch (e: Exception) {
            if (!confirmationShown) openedForCleanup?.let { BackupManager.discardOpened(it) }
            cleanupPickedSource(zip)
            busy = false
            if (_binding != null) {
                hideProgress()
                toast(e.message ?: "备份包校验失败")
            }
        }
    }

    private fun cleanupPickedSource(zip: File) {
        if (zip.parentFile?.name == "restore-pick") zip.delete()
    }

    private fun restoreConfirmationMessage(zip: File, opened: BackupArchive.Opened): String {
        val manifest = opened.manifest
        val createdAt = if (manifest.createdAt > 0) {
            SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.getDefault()).format(Date(manifest.createdAt))
        } else {
            "未知"
        }
        val counts = manifest.counts
        return buildString {
            append("来源：").append(zip.name).append('\n')
            append("备份时间：").append(createdAt).append('\n')
            append("App 版本：").append(manifest.versionName.ifBlank { "未知" }).append('\n')
            append("来源设备：").append(manifest.device.ifBlank { "未知" }).append('\n')
            append("内容大小：").append(humanSize(manifest.totalBytes)).append('\n')
            append("内容：")
                .append(counts["papers"] ?: 0).append(" 卷 / ")
                .append(counts["questions"] ?: 0).append(" 题 / ")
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

    private fun install(opened: BackupArchive.Opened) {
        if (busy) {
            BackupManager.discardOpened(opened)
            return
        }
        busy = true
        showProgress("正在创建安全备份…")
        viewLifecycleOwner.lifecycleScope.launch {
            var safetyBackupName = ""
            try {
                val safetyBackup = BackupManager.createSafetyBackup(requireContext()) { p, label ->
                    Handler(Looper.getMainLooper()).post { setProgress(p, label) }
                }.localFile
                safetyBackupName = safetyBackup.name
                if (_binding != null) showProgress("正在恢复…")
                BackupManager.installOpened(requireContext(), opened) { p, label ->
                    Handler(Looper.getMainLooper()).post { setProgress(p, label) }
                }
                if (_binding == null) return@launch
                hideProgress()
                announceRestart(safetyBackupName)
            } catch (e: Exception) {
                BackupManager.discardOpened(opened)
                if (_binding == null) return@launch
                hideProgress()
                val suffix = if (safetyBackupName.isBlank()) "" else "\n\n已创建安全备份：$safetyBackupName"
                FbDialog.alert(
                    requireContext(),
                    (e.message ?: "恢复失败") + suffix,
                    title = "恢复失败",
                )
            } finally {
                busy = false
            }
        }
    }

    private fun announceRestart(safetyBackupName: String) {
        val dialog = FbDialog.alert(
            requireContext(),
            "本地备份已恢复。\n\n安全备份：$safetyBackupName\n\nApp 需要重启一次才能读到新数据。",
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
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK or Intent.FLAG_ACTIVITY_NEW_TASK)
        ctx.startActivity(intent)
        Process.killProcess(Process.myPid())
    }

    // ---------------------------------------------------------------- 本地文件

    private fun renderFiles() {
        if (_binding == null) return
        val box = binding.backupList
        box.removeAllViews()
        val files = BackupManager.localBackups(requireContext())
        binding.tvEmpty.visibility = if (files.isEmpty()) View.VISIBLE else View.GONE
        val fmt = SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.getDefault())
        files.forEach { file ->
            val row = LinearLayout(requireContext()).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = android.view.Gravity.CENTER_VERTICAL
                setPadding(0, dp(10), 0, dp(10))
            }
            val info = TextView(requireContext()).apply {
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
                text = "${fmt.format(Date(file.lastModified()))}\n${humanSize(file.length())}"
                setTextColor(requireContext().getColor(R.color.fb_text_secondary))
                textSize = 13f
            }
            val share = action("分享") { share(file) }
            val restore = action("恢复") { confirmLocalFile(file) }
            row.addView(info)
            row.addView(share)
            row.addView(restore)
            row.addView(action("删除") { confirmDelete(file) }.apply {
                setTextColor(requireContext().getColor(R.color.fb_danger))
                minimumHeight = dp(48)
            })
            box.addView(row)
        }
    }

    private fun confirmDelete(file: File) {
        if (busy) return
        FbDialog.confirm(
            requireContext(), "删除 ${file.name}？此操作无法撤销，不影响当前学习数据和云端快照。",
            title = "删除本机备份", okText = "删除", cancelText = "取消", destructive = true,
            onOk = {
                if (!busy && _binding != null) {
                    val context = requireContext().applicationContext
                    busy = true
                    viewLifecycleOwner.lifecycleScope.launch {
                        try {
                            val deleted = withContext(Dispatchers.IO) {
                                runCatching {
                                    file in BackupManager.localBackups(context) && file.isFile && file.delete()
                                }.getOrDefault(false)
                            }
                            renderFiles()
                            toast(if (deleted) "备份已删除" else "删除失败，请检查文件是否存在或可写")
                        } finally {
                            busy = false
                        }
                    }
                }
            }
        )
    }

    private fun confirmLocalFile(file: File) {
        if (busy) return
        busy = true
        showProgress("正在校验备份包…")
        viewLifecycleOwner.lifecycleScope.launch { validateAndConfirm(file) }
    }

    private fun action(text: String, onClick: () -> Unit): TextView =
        TextView(requireContext()).apply {
            this.text = text
            textSize = 14f
            gravity = android.view.Gravity.CENTER
            setTextColor(requireContext().getColor(R.color.fb_primary))
            setPadding(dp(12), dp(8), dp(12), dp(8))
            setOnClickListener { onClick() }
        }

    private fun share(file: File) {
        val ctx = requireContext()
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", file)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "application/zip"
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivity(Intent.createChooser(intent, "分享备份包"))
    }

    // ---------------------------------------------------------------- 云端快照

    /** 云端快照需要先在「设置 → 服务器」登录；没登录时只给提示，不拦本地备份。 */
    private fun renderCloud() {
        if (_binding == null) return
        val box = binding.cloudList
        box.removeAllViews()
        val session = CloudSync.load(requireContext())
        if (session == null) {
            binding.btnCloudUpload.isEnabled = false
            binding.tvCloudStatus.text = "未登录。先在「设置 → 服务器」登录，再用云端快照。"
            return
        }
        binding.btnCloudUpload.isEnabled = !busy
        binding.tvCloudStatus.text = "已登录 ${session.identifier}·${session.baseUrl}\n正在读取云端快照…"
        viewLifecycleOwner.lifecycleScope.launch {
            val snapshots = try {
                CloudSync.list(session)
            } catch (e: Exception) {
                if (_binding != null) binding.tvCloudStatus.text =
                    "读取云端快照失败：${e.message ?: e.javaClass.simpleName}"
                return@launch
            }
            if (_binding == null) return@launch
            binding.tvCloudStatus.text = if (snapshots.isEmpty()) {
                "已登录 ${session.identifier}\n云端还没有快照，点下面按钮上传一份。"
            } else {
                "已登录 ${session.identifier} · 云端 ${snapshots.size} 份快照"
            }
            val fmt = SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.getDefault())
            snapshots.forEach { snapshot ->
                box.addView(cloudRow(session, snapshot, fmt))
            }
        }
    }

    private fun cloudRow(session: CloudSync.Session, snapshot: CloudSync.Snapshot, fmt: SimpleDateFormat): View {
        val row = LinearLayout(requireContext()).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = android.view.Gravity.CENTER_VERTICAL
            setPadding(0, dp(10), 0, dp(10))
        }
        val info = TextView(requireContext()).apply {
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            text = "${fmt.format(Date(snapshot.createdAt))} · ${humanSize(snapshot.bytes)}\n" +
                "${snapshot.device.ifBlank { "未知设备" }} · " +
                "${snapshot.papers} 卷 / ${snapshot.questions} 题"
            setTextColor(requireContext().getColor(R.color.fb_text_secondary))
            textSize = 13f
        }
        row.addView(info)
        row.addView(action("下载恢复") { downloadCloud(snapshot) })
        row.addView(action("删除") {
            if (busy) return@action
            FbDialog.confirm(
                requireContext(),
                "删除 ${fmt.format(Date(snapshot.createdAt))} 的云端快照（${humanSize(snapshot.bytes)}）？此操作无法撤销，本机备份会保留。",
                title = "删除云端快照", okText = "删除", cancelText = "取消", destructive = true,
                onOk = {
                    if (!busy && _binding != null && CloudSync.load(requireContext()) == session) {
                        busy = true
                        viewLifecycleOwner.lifecycleScope.launch {
                            try {
                                CloudSync.deleteSnapshot(session, snapshot.id)
                                toast("云端快照已删除")
                            } catch (e: Exception) {
                                toast("删除失败：${e.message}")
                            } finally {
                                busy = false
                                renderCloud()
                            }
                        }
                    }
                }
            )
        }.apply {
            setTextColor(requireContext().getColor(R.color.fb_danger))
            minimumHeight = dp(48)
        })
        return row
    }

    private fun uploadCloud() {
        if (busy) return
        val session = CloudSync.load(requireContext()) ?: run {
            toast("先在「设置 → 服务器」登录")
            return
        }
        busy = true
        showProgress("正在打包本机数据…")
        viewLifecycleOwner.lifecycleScope.launch {
            try {
                val outcome = BackupManager.runBackup(requireContext()) { p, label ->
                    Handler(Looper.getMainLooper()).post { setProgress(p, label) }
                }
                if (_binding == null) return@launch
                setProgress(-1f, "正在上传到服务器…")
                val snapshot = CloudSync.upload(
                    session = session,
                    file = outcome.localFile,
                    manifestJson = outcome.manifest.toJson().toString(),
                    device = outcome.manifest.device,
                    onProgress = { p ->
                        Handler(Looper.getMainLooper()).post {
                            setProgress(p, "正在上传 ${(p * 100).toInt()}%…")
                        }
                    },
                )
                if (_binding == null) return@launch
                hideProgress()
                toast("已上传云端快照（${humanSize(snapshot.bytes)}）")
                renderCloud()
            } catch (e: Exception) {
                if (_binding != null) {
                    hideProgress()
                    toast(e.message ?: "上传失败")
                }
            } finally {
                busy = false
                if (_binding != null) hideProgress()
            }
        }
    }

    private fun downloadCloud(snapshot: CloudSync.Snapshot) {
        if (busy) return
        val session = CloudSync.load(requireContext()) ?: run {
            toast("先在「设置 → 服务器」登录")
            return
        }
        busy = true
        showProgress("正在下载云端快照…")
        viewLifecycleOwner.lifecycleScope.launch {
            try {
                val dir = File(requireContext().cacheDir, "cloud-restore").apply { mkdirs() }
                val target = File(dir, "cloud-${snapshot.id}.zip")
                CloudSync.download(session, snapshot.id, target) { p ->
                    Handler(Looper.getMainLooper()).post {
                        setProgress(p, "正在下载 ${(p * 100).toInt()}%…")
                    }
                }
                if (_binding == null) return@launch
                setProgress(-1f, "正在校验备份包…")
                validateAndConfirm(target)
            } catch (e: Exception) {
                busy = false
                if (_binding != null) {
                    hideProgress()
                    toast(e.message ?: "下载失败")
                }
            }
        }
    }

    // ---------------------------------------------------------------- 进度 / 杂项

    private fun showProgress(title: String) {
        binding.progressBox.visibility = View.VISIBLE
        binding.progressBar.isIndeterminate = true
        binding.tvProgress.text = title
    }

    private fun setProgress(value: Float, label: String) {
        if (_binding == null) return
        binding.progressBox.visibility = View.VISIBLE
        binding.progressBar.isIndeterminate = value < 0f
        if (value >= 0f) binding.progressBar.progress = (value * 100).toInt()
        binding.tvProgress.text = label
    }

    private fun hideProgress() {
        if (_binding == null) return
        binding.progressBox.visibility = View.GONE
        binding.progressBar.isIndeterminate = true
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

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }
}
