package com.lytree.qbank.ui.settings

import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import androidx.activity.addCallback
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.BuildConfig
import com.lytree.qbank.R
<<<<<<< Updated upstream
=======
import com.lytree.qbank.data.backup.BackupManager
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.SyncEngine
>>>>>>> Stashed changes
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.databinding.FragmentSettingsBinding
import com.lytree.qbank.ui.FbSwitchView
import com.lytree.qbank.ui.PenColors
import com.lytree.qbank.ui.Refreshable
<<<<<<< Updated upstream
import com.lytree.qbank.ui.record.RecordListFragment
=======
import com.lytree.qbank.ui.backup.LocalBackupFragment
>>>>>>> Stashed changes
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 判题规则 + 手写标注设置。不同机构判题口径不同，这里让用户自己定。
 * 开关用与「更多」面板同一个自绘组件 [FbSwitchView]，保证全站视觉一致。
 *
 * 「笔迹颜色」跟答题页工具条上的那枚色点共用 [PenColors] 里的同一份偏好：
 * 这里选好之后，答题页写画直接用；在答题页里随手换色，回来这里也是新的。
 *
 * 本页是「记录」页的二级页（右上角齿轮进入），不占底部导航。
 */
class SettingsFragment : Fragment(), Refreshable {

    private var _binding: FragmentSettingsBinding? = null
    private val binding get() = _binding!!
    private lateinit var db: QBankDb

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, s: Bundle?): View {
        _binding = FragmentSettingsBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        db = QBankDb.get(requireContext())
        binding.titleBar.usePageTitleStyle()
        binding.titleBar.setTitle(getString(R.string.page_settings))

        // 二级页：从「记录」页右上角齿轮进来，标题栏与系统返回都回记录列表
        binding.titleBar.showBack(true)
        binding.titleBar.onBack = { backToRecords() }
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner) { backToRecords() }

<<<<<<< Updated upstream
        // 判题规则放后台读；回主线程再填开关、挂监听（先填后挂，避免填充时触发一次无意义的写）
=======
        val session = CloudSync.load(requireContext())
        binding.etBaseUrl.setText(session?.baseUrl.orEmpty())
        binding.etIdentifier.setText(session?.identifier.orEmpty())

        binding.btnLogin.setOnClickListener { login() }
        binding.btnLogout.setOnClickListener { logout() }
        binding.btnSyncLibrary.setOnClickListener { syncLibrary() }
        binding.btnSyncRecords.setOnClickListener { syncPersonalData() }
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
            "未登录。登录后可以下载题库与上传备份。"
        }
        binding.btnSyncLibrary.isEnabled = session != null && !busy
        binding.btnSyncRecords.isEnabled = session != null && !busy
        binding.btnUpload.isEnabled = session != null && !busy
        binding.btnRefresh.isEnabled = session != null && !busy
        binding.btnLogout.visibility = if (session != null) View.VISIBLE else View.GONE
        val last = db.syncState(SyncEngine.KEY_LAST_SYNC)?.toLongOrNull()
        binding.tvSyncStatus.text = if (last != null) {
            "上次同步：${SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(last))}"
        } else {
            "还没有同步过作答记录。"
        }
    }

    // ---------------------------------------------------------------- 个人数据同步

    /** 上行本机的作答记录，再拉取其他设备的变更（收藏、笔记只存本地）。 */
    private fun syncPersonalData() {
        val session = CloudSync.load(requireContext()) ?: return toast("请先登录")
        runTask("正在同步记录…") { progress ->
            val report = SyncEngine(db, Build.MODEL).sync(session)
            withContext(Dispatchers.Main) {
                val text = "同步完成：上行 ${report.pushed} 条，拉取 ${report.pulled} 条" +
                    if (report.conflicts > 0) "，冲突 ${report.conflicts} 条" else ""
                toast(text)
                if (report.errors.isNotEmpty()) {
                    toast(report.errors.first())
                }
                renderSession()
            }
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
                // 服务端拉下来的内容只落本地 gid 映射，不再回写 change_log
                db.importSets(sets, replace = true, reuseQuestionIds = true, logChanges = false)
            }
            val questions = imported.sumOf { it.questionCount }
            withContext(Dispatchers.Main) {
                toast("已下载 ${imported.size} 个题库组 / $questions 道题")
            }
        }
    }

    // ---------------------------------------------------------------- 本地备份

    /** 本地备份不依赖服务器：页面里直接生成 / 分享 / 选文件恢复 */
    private fun openLocalBackup() {
        parentFragmentManager.beginTransaction()
            .replace(R.id.container, LocalBackupFragment())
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
>>>>>>> Stashed changes
        viewLifecycleOwner.lifecycleScope.launch {
            val p = withContext(Dispatchers.IO) { db.getPolicy() }
            if (_binding == null) return@launch
            binding.swMulti.setChecked(p.multiPartial)
            binding.swUncertain.setChecked(p.uncertainPartial)
            binding.swFill.setChecked(p.fillPartial)
            binding.swSubjective.setChecked(p.subjectivePartial)
            binding.swJudgeLenient.setChecked(p.judgeLenient)

            val save = {
                db.setPolicy(
                    com.lytree.qbank.engine.Policy(
                        multiPartial = binding.swMulti.isChecked,
                        uncertainPartial = binding.swUncertain.isChecked,
                        uncertainPartialRatio = 0.5,
                        fillPartial = binding.swFill.isChecked,
                        subjectivePartial = binding.swSubjective.isChecked,
                        judgeLenient = binding.swJudgeLenient.isChecked
                    )
                )
            }
            listOf(
                binding.swMulti, binding.swUncertain, binding.swFill,
                binding.swSubjective, binding.swJudgeLenient
            ).forEach { it.onCheckedChange = { _ -> save() } }
        }

        renderPenColors()
        renderVersion()

        binding.rowBackup.setOnClickListener {
            parentFragmentManager.beginTransaction()
                .replace(R.id.container, com.lytree.qbank.ui.backup.BackupFragment())
                .commit()
        }

        // 在电脑上加题：手机起个局域网服务，PC 浏览器直接改题库
        binding.rowLanEditor.setOnClickListener {
            startActivity(
                android.content.Intent(requireContext(), com.lytree.qbank.ui.laneditor.LanEditorActivity::class.java)
            )
        }
    }

    // ---------------- 笔迹颜色 ----------------

    /** 五色圆点：选中的那枚外面套一圈主色描边，一眼看出当前用哪支笔 */
    private fun renderPenColors() {
        val row = binding.colorRow
        row.removeAllViews()
        val current = PenColors.load(requireContext())

        PenColors.items.forEach { item ->
            val dot = View(requireContext())
            val size = resources.getDimensionPixelSize(R.dimen.fb_pen_dot)
            val lp = LinearLayout.LayoutParams(size, size)
            lp.marginEnd = resources.getDimensionPixelSize(R.dimen.fb_pen_dot_gap)
            dot.layoutParams = lp
            dot.background = swatch(item.color, item.color == current)
            dot.contentDescription = "${item.label}笔"
            dot.setOnClickListener {
                PenColors.save(requireContext(), item.color)
                renderPenColors()
            }
            row.addView(dot)
        }

        binding.tvColorHint.text = getString(
            R.string.settings_pen_color_hint,
            PenColors.labelOf(current)
        )
    }

    // ---------------- 关于 ----------------

    /**
     * 版本号直接取 BuildConfig：CI 用 -PversionName 覆盖时会跟着变，不用手改。
     * debug 包额外标出「调试版」和 versionCode，方便对照反馈的是哪个包。
     */
    private fun renderVersion() {
        binding.tvVersion.text = if (BuildConfig.DEBUG) {
            getString(R.string.settings_version_debug, BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE)
        } else {
            BuildConfig.VERSION_NAME
        }
    }

    /** 未选中：纯色圆；选中：白色底 + 主色描边，中间留 4dp 空隙，看着像一枚被圈住的色块 */
    private fun swatch(color: Int, selected: Boolean): android.graphics.drawable.Drawable {
        val fill = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(color)
        }
        if (!selected) {
            fill.setStroke(
                dp(1),
                ContextCompat.getColor(requireContext(), R.color.fb_dot_stroke)
            )
            return fill
        }
        val ring = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.WHITE)
            setStroke(
                dp(2),
                ContextCompat.getColor(requireContext(), R.color.fb_primary)
            )
        }
        return LayerDrawable(arrayOf(ring, fill)).apply {
            val inset = dp(4)
            setLayerInset(1, inset, inset, inset, inset)
        }
    }

    private fun dp(v: Int): Int =
        (v * resources.displayMetrics.density + 0.5f).toInt()

    /** 回记录页：本页不占底部导航，返回即把内容换回记录列表，底部仍高亮「记录」 */
    private fun backToRecords() {
        parentFragmentManager.beginTransaction()
            .replace(R.id.container, RecordListFragment())
            .commit()
    }

    override fun refresh() = Unit

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }
}
