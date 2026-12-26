package com.lytree.qbank.ui.settings

import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.activity.addCallback
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.data.backup.RecordBackup
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.RecordSyncCoordinator
import com.lytree.qbank.data.cloud.StudySyncCoordinator
import kotlinx.coroutines.flow.combine
import com.lytree.qbank.data.cloud.LearningClientIdentity
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.formula.FormulaStore
import com.lytree.qbank.data.media.MediaCache
import com.lytree.qbank.data.media.MediaPrefs
import com.lytree.qbank.data.offline.DownloadTask
import com.lytree.qbank.data.offline.PaperDownloads
import com.lytree.qbank.databinding.FragmentSettingsSyncBinding
import com.lytree.qbank.ui.widget.FbDialog
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.withContext

/**
 * 题库与同步：显式全量同步、作答记录上行，以及离线公式/配图缓存。
 */
class SettingsSyncFragment : SettingsTaskFragment() {

    private var _binding: FragmentSettingsSyncBinding? = null
    private val binding get() = _binding!!
    private lateinit var db: QBankDb

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentSettingsSyncBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        db = QBankDb.get(requireContext())
        binding.titleBar.setTitle("题库与同步")
        binding.titleBar.showBack(true)
        val back = { parentFragmentManager.popBackStack() }
        binding.titleBar.onBack = back
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner) { back() }

        binding.btnSyncLibrary.setOnClickListener { syncLibrary() }
        binding.btnSyncRecords.setOnClickListener { syncRecords() }
        viewLifecycleOwner.lifecycleScope.launch {
            combine(RecordSyncCoordinator.status, StudySyncCoordinator.status) { record, _ -> record }.collect { text ->
                _binding?.tvRecordSyncStatus?.text = if (CloudSync.load(requireContext()) == null)
                    "登录后自动同步作答记录\n" + StudySyncCoordinator.display(requireContext())
                else text + "\n" + StudySyncCoordinator.display(requireContext())
            }
        }
        binding.btnBackupRecords.setOnClickListener { backupRecords() }
        binding.btnRecordVersions.setOnClickListener { showRecordVersions() }
        binding.swWifiOnlyImages.setChecked(
            MediaPrefs.wifiOnlyImages(requireContext()),
            animate = false,
        )
        binding.swWifiOnlyImages.onCheckedChange = { checked ->
            MediaPrefs.setWifiOnlyImages(requireContext(), checked)
            toast(if (checked) "配图只在 Wi-Fi 下预取" else "允许移动网络预取配图")
            refreshMediaCacheSize()
        }
        binding.btnClearMediaCache.setOnClickListener { confirmClearMediaCache() }

        renderSession()
        refreshMediaCacheSize()
    }

    override fun progressViews(): ProgressViews? = _binding?.let {
        ProgressViews(it.progressBox, it.progressBar, it.tvProgress)
    }

    override fun onBusyChanged() = renderSession()

    private fun renderSession() {
        if (_binding == null) return
        val session = CloudSync.load(requireContext())
        binding.btnSyncLibrary.isEnabled = session != null && !busy
        binding.btnSyncRecords.isEnabled = session != null && !busy
        binding.btnBackupRecords.isEnabled = session != null && !busy
        binding.btnRecordVersions.isEnabled = session != null && !busy
    }

    private fun backupRecords() {
        val session = CloudSync.load(requireContext()) ?: return toast("请先登录")
        val cache = requireContext().cacheDir
        android.app.AlertDialog.Builder(requireContext())
            .setTitle("新建学习记录备份")
            .setMessage("将本机全部作答记录、答案、题目快照及笔迹上传到 ${session.baseUrl} 当前账号。保留历史版本。")
            .setNegativeButton("取消", null)
            .setPositiveButton("上传") { _, _ ->
                runTask("正在备份学习记录…") {
                    val result = withContext(Dispatchers.IO) {
                        val file = java.io.File.createTempFile("records-", ".json", cache)
                        try {
                            RecordBackup.write(db, file)
                            val identity = LearningClientIdentity.current(requireContext().applicationContext, session)
                            com.lytree.qbank.data.cloud.StudyWriteGate.verify(requireContext().applicationContext,session)
                            CloudSync.registerLearningClient(session, identity.id, identity.name)
                            CloudSync.uploadRecords(session, file, identity.id)
                        } finally {
                            file.delete()
                        }
                    }
                    withContext(Dispatchers.Main) {
                        toast("已备份 ${result.getInt("count")} 条，版本 ${result.getString("id").takeLast(8)}")
                    }
                }
            }.show()
    }

    private fun showRecordVersions() {
        val session = CloudSync.load(requireContext()) ?: return toast("请先登录")
        runTask("正在读取备份版本…") {
            val identity = LearningClientIdentity.current(requireContext().applicationContext, session)
            val rows = withContext(Dispatchers.IO) {
                val all = CloudSync.recordVersions(session)
                org.json.JSONArray().apply {
                    for (i in 0 until all.length()) {
                        val row = all.getJSONObject(i)
                        val target = row.getJSONObject("manifest").optString("targetClientId")
                        if (target.isBlank() || target == identity.id) put(row)
                    }
                }
            }
            withContext(Dispatchers.Main) {
                if (rows.length() == 0) return@withContext toast("暂无学习记录备份")
                val format = java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.getDefault())
                val labels = Array(rows.length()) { i ->
                    val row = rows.getJSONObject(i)
                    val meta = row.getJSONObject("manifest")
                    val time = format.format(java.util.Date(row.getLong("createdAt")))
                    val kind = if (meta.has("migrationFrom")) "待恢复迁移备份" else if (meta.optBoolean("beforeRestore")) "恢复前自动备份" else "手动备份"
                    val source = meta.optString("clientName").ifBlank { meta.getString("source") }
                    "$time · $source · ${meta.getInt("count")} 条\n$kind · ${row.getString("id").takeLast(8)} · 点击恢复"
                }
                android.app.AlertDialog.Builder(requireContext()).setTitle("选择要恢复的学习记录版本")
                    .setItems(labels) { _, index ->
                        val row = rows.getJSONObject(index)
                        confirmRecordRestore(session, row)
                    }.setNegativeButton("关闭", null).show()
            }
        }
    }

    private fun confirmRecordRestore(session: CloudSync.Session, row: org.json.JSONObject) {
        val context = requireContext().applicationContext
        val id = row.getString("id")
        val count = row.getJSONObject("manifest").getInt("count")
        android.app.AlertDialog.Builder(requireContext())
            .setTitle("恢复版本 ${id.takeLast(8)}（$count 条）")
            .setMessage("先将本机当前记录自动备份到 ${session.identifier}，成功后替换本机全部学习记录及笔迹，并停止原记录的待同步操作。其他设备不受影响。")
            .setNegativeButton("取消", null)
            .setPositiveButton("备份并恢复") { _, _ ->
                runTask("正在下载并校验备份…") { report ->
                    val version = withContext(Dispatchers.IO) { RecordSyncCoordinator.exclusive {
                        check(CloudSync.load(context) == session) { "登录会话已变更，请重新选择版本" }
                        val target = java.io.File.createTempFile("restore-", ".json", context.cacheDir)
                        try {
                            CloudSync.downloadRecords(session, id, target)
                            check(RecordBackup.checksum(target) == row.getString("sha256")) { "备份校验失败" }
                            withContext(Dispatchers.Main) { report(0.4f, "正在自动备份当前记录…") }
                            val safety = java.io.File.createTempFile("safety-", ".json", context.cacheDir)
                            try {
                                RecordBackup.write(db, safety, beforeRestore = true)
                                val identity = LearningClientIdentity.current(context, session)
                                com.lytree.qbank.data.cloud.StudyWriteGate.verify(requireContext().applicationContext,session)
                            CloudSync.registerLearningClient(session, identity.id, identity.name)
                                val saved = CloudSync.uploadRecords(session, safety, identity.id).getString("id")
                                check(saved.isNotBlank() && CloudSync.load(context) == session) { "未确认自动备份或账号已变更" }
                                withContext(Dispatchers.Main) { report(0.8f, "正在恢复学习记录…") }
                                RecordBackup.restore(db, target, count, safety)
                                saved
                            } finally {
                                safety.delete()
                            }
                        } finally {
                            target.delete()
                        }
                    }
                    }
                    toast("已恢复 $count 条，恢复前自动备份版本 ${version.takeLast(8)}")
                }
            }.show()
    }

    // ---------------------------------------------------------------- 题库

    /**
     * 显式「全量同步」：先拉轻量目录，再逐卷下载全部正文与资源。
     *
     * 安装按 paper gid 原地 upsert，不再调用会拆组清记录的 `importSets(replace = true)`。
     */
    private fun syncLibrary() {
        val session = CloudSync.load(requireContext()) ?: return toast("请先登录")
        runTask("正在读取题库目录…") {
            val catalog = CloudSync.pullCatalog(session) { label ->
                postProgress(-1f, label)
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
            val context = requireContext().applicationContext
            withContext(Dispatchers.IO) { runCatching { StudySyncCoordinator.sync(context, session) } }
            val report = withContext(Dispatchers.IO) {
                runCatching { RecordSyncCoordinator.sync(context, session) }
            }
            if (report.isFailure) {
                withContext(Dispatchers.Main) { toast("作答记录未完成；" + StudySyncCoordinator.display(context)) }
                return@runTask
            }
            val result = report.getOrThrow()
            val text = buildString {
                append("同步完成：上行 ${result.pushed} 条")
                if (result.conflicts > 0) append("，冲突 ${result.conflicts} 条")
                if (result.pulled > 0) append("，拉取 ${result.pulled} 条")
                if (result.errors.isNotEmpty()) append("；${result.errors.first()}")
                append("；" + StudySyncCoordinator.display(context))
            }
            withContext(Dispatchers.Main) { toast(text) }
        }
    }

    /** 设备标识：首次同步时生成并固定下来，服务端用它标记变更来源。 */
    // ---------------------------------------------------------------- 离线资源缓存

    /**
     * 显示公式 SVG 与 `/v1/files` 配图占用的空间。
     *
     * 这两份缓存只影响「断网时能否显示」，题库、作答记录、笔迹都不在这里，所以清理是安全的。
     */
    private fun refreshMediaCacheSize() {
        val context = requireContext().applicationContext
        viewLifecycleOwner.lifecycleScope.launch {
            val bytes = withContext(Dispatchers.IO) {
                FormulaStore.sizeBytes(context) + MediaCache.sizeBytes(context)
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
                        FormulaStore.clear(context)
                        MediaCache.clear(context)
                    }
                    toast("离线缓存已清理")
                    refreshMediaCacheSize()
                }
            },
        )
    }

    private fun humanSize(bytes: Long): String = when {
        bytes >= 1024 * 1024 -> String.format(Locale.CHINA, "%.1f MB", bytes / 1024.0 / 1024.0)
        bytes >= 1024 -> String.format(Locale.CHINA, "%.0f KB", bytes / 1024.0)
        else -> "$bytes B"
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }
}
