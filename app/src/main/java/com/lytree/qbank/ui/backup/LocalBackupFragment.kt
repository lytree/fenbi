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
import com.lytree.qbank.ui.FbDialog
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
            try {
                val ctx = requireContext()
                val dir = File(ctx.cacheDir, "restore-pick").apply { mkdirs() }
                val target = File(dir, "picked-${System.currentTimeMillis()}.zip")
                withContext(Dispatchers.IO) {
                    val input = ctx.contentResolver.openInputStream(uri)
                        ?: throw IllegalStateException("无法读取这个文件")
                    input.use { source -> target.outputStream().use { source.copyTo(it) } }
                }
                if (_binding == null) return@launch
                validateAndConfirm(target)
            } catch (e: Exception) {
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
        try {
            setProgress(-1f, "正在校验备份包…")
            val opened = BackupManager.openForRestore(requireContext(), zip)
            if (_binding == null) {
                BackupManager.discardOpened(opened)
                return
            }
            hideProgress()
            busy = false
            val manifest = opened.manifest
            FbDialog.confirm(
                requireContext(),
                "备份包：${zip.name}\n" +
                    "${manifest.counts["papers"] ?: 0} 卷 / ${manifest.counts["questions"] ?: 0} 题 / " +
                    "${manifest.counts["records"] ?: 0} 条记录\n\n" +
                    "恢复会覆盖本机的试卷、作答记录与笔迹，完成后 App 会自动重启。",
                okText = "覆盖并恢复",
                onOk = { install(opened) },
                onCancel = { BackupManager.discardOpened(opened) }
            )
        } catch (e: Exception) {
            busy = false
            if (_binding != null) {
                hideProgress()
                toast(e.message ?: "备份包校验失败")
            }
        }
    }

    private fun install(opened: BackupArchive.Opened) {
        if (busy) {
            BackupManager.discardOpened(opened)
            return
        }
        busy = true
        showProgress("正在恢复…")
        viewLifecycleOwner.lifecycleScope.launch {
            try {
                BackupManager.installOpened(requireContext(), opened) { p, label ->
                    Handler(Looper.getMainLooper()).post { setProgress(p, label) }
                }
                if (_binding == null) return@launch
                hideProgress()
                announceRestart()
            } catch (e: Exception) {
                toast(e.message ?: "恢复失败")
            } finally {
                busy = false
            }
        }
    }

    private fun announceRestart() {
        val dialog = FbDialog.alert(
            requireContext(),
            "本地备份已恢复。\n\nApp 需要重启一次才能读到新数据。",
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
            box.addView(row)
        }
    }

    private fun confirmLocalFile(file: File) {
        FbDialog.confirm(
            requireContext(),
            "用本地备份「${file.name}」覆盖本机？\n\n恢复前会先校验备份包；校验通过才会覆盖，完成后 App 自动重启。",
            okText = "校验并恢复",
            onOk = {
                if (!busy) {
                    busy = true
                    showProgress("正在校验备份包…")
                    viewLifecycleOwner.lifecycleScope.launch { validateAndConfirm(file) }
                }
            }
        )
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
                box.addView(cloudRow(snapshot, fmt))
            }
        }
    }

    private fun cloudRow(snapshot: CloudSync.Snapshot, fmt: SimpleDateFormat): View {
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
