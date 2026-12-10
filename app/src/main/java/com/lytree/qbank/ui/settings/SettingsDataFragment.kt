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
import com.lytree.qbank.ui.FbDialog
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
        runTask("正在下载备份…") { _ ->
            val dir = File(requireContext().cacheDir, "cloud-restore").apply { mkdirs() }
            val zip = File(dir, "qbank-cloud-${snapshot.id}.zip")
            CloudSync.download(session, snapshot.id, zip) { p ->
                postProgress(p, "正在下载 ${(p * 100).toInt()}%")
            }
            setProgress(-1f, "正在恢复…")
            BackupManager.restore(requireContext(), zip) { p, label ->
                postProgress(p, label)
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
