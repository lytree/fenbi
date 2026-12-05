package com.lytree.qbank.ui.settings

import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.os.Bundle
import android.text.InputType
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.addCallback
import androidx.appcompat.app.AlertDialog
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.BuildConfig
import com.lytree.qbank.R
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.SyncEngine
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.databinding.FragmentSettingsBinding
import com.lytree.qbank.ui.FbSwitchView
import com.lytree.qbank.ui.PenColors
import com.lytree.qbank.ui.Refreshable
import com.lytree.qbank.ui.record.RecordListFragment
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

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

        // 判题规则放后台读；回主线程再填开关、挂监听（先填后挂，避免填充时触发一次无意义的写）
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
        renderServer()

        binding.btnServerLogin.setOnClickListener { showLoginDialog() }
        binding.btnServerLogout.setOnClickListener {
            CloudSync.clear(requireContext())
            renderServer()
            Toast.makeText(requireContext(), "已退出服务器登录", Toast.LENGTH_SHORT).show()
        }
        binding.btnPullLibrary.setOnClickListener { confirmPullLibrary() }
        binding.btnSyncRecords.setOnClickListener { syncRecords() }

        val openLocalBackup = {
            parentFragmentManager.beginTransaction()
                .replace(R.id.container, com.lytree.qbank.ui.backup.LocalBackupFragment())
                .commit()
        }
        binding.rowBackup.setOnClickListener { openLocalBackup() }
        binding.btnLocalBackup.setOnClickListener { openLocalBackup() }

        // 在电脑上加题：手机起个局域网服务，PC 浏览器直接改题库
        binding.rowLanEditor.setOnClickListener {
            startActivity(
                android.content.Intent(requireContext(), com.lytree.qbank.ui.laneditor.LanEditorActivity::class.java)
            )
        }
    }

    // ---------------- 服务器 ----------------

    /** 登录状态直接读 [CloudSync] 的本地会话；下载 / 同步都要求已登录。 */
    private fun renderServer() {
        if (_binding == null) return
        val session = CloudSync.load(requireContext())
        binding.tvServerStatus.text = if (session == null) {
            "未登录。登录后可下载最新题库、把作答记录同步到服务器。"
        } else {
            "${session.identifier} · ${session.baseUrl}\n题库在浏览器 /web/ 编辑，手机上点「从服务器下载题库」拉最新内容。"
        }
        binding.btnServerLogin.text = if (session == null) "登录服务器" else "重新登录"
        binding.btnServerLogout.visibility = if (session == null) View.GONE else View.VISIBLE
        binding.btnPullLibrary.isEnabled = session != null
        binding.btnSyncRecords.isEnabled = session != null
    }

    /** 三个字段的登录框：服务地址 / 账号 / 密码。 */
    private fun showLoginDialog() {
        val session = CloudSync.load(requireContext())
        val pad = (16 * resources.displayMetrics.density).toInt()
        val column = LinearLayout(requireContext()).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad / 2, pad, 0)
        }
        fun field(hint: String, initial: String = "", password: Boolean = false) = EditText(requireContext()).apply {
            this.hint = hint
            setText(initial)
            inputType = if (password) {
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            } else {
                InputType.TYPE_CLASS_TEXT
            }
            setSingleLine(true)
        }
        val editable = CloudSync.load(requireContext())
        val base = field("服务地址，例：http://192.168.1.10:8787", editable?.baseUrl ?: "")
        val id = field("账号（邮箱 / 用户名）", editable?.identifier ?: "")
        val pwd = field("密码", password = true)
        column.addView(base)
        column.addView(id)
        column.addView(pwd)

        val dialog = AlertDialog.Builder(requireContext())
            .setTitle("登录服务器")
            .setView(column)
            .setNegativeButton("取消", null)
            .setPositiveButton("登录", null)
            .create()
        dialog.setOnShowListener {
            // 自己接管「登录」：请求期间不关框，失败了仍留在原地改地址 / 密码
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val url = base.text.toString()
                val who = id.text.toString()
                val secret = pwd.text.toString()
                if (url.isBlank() || who.isBlank() || secret.isBlank()) {
                    Toast.makeText(requireContext(), "服务地址、账号、密码都要填", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).isEnabled = false
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).text = "登录中…"
                viewLifecycleOwner.lifecycleScope.launch {
                    try {
                        CloudSync.login(requireContext(), url, who, secret)
                        dialog.dismiss()
                        if (_binding != null) {
                            renderServer()
                            Toast.makeText(requireContext(), "登录成功", Toast.LENGTH_SHORT).show()
                        }
                    } catch (e: Exception) {
                        if (_binding != null) {
                            Toast.makeText(
                                requireContext(),
                                e.message ?: "登录失败",
                                Toast.LENGTH_LONG
                            ).show()
                        }
                        dialog.getButton(AlertDialog.BUTTON_POSITIVE).apply {
                            isEnabled = true
                            text = "登录"
                        }
                    }
                }
            }
        }
        dialog.show()
        // 已有会话时把光标放到密码，改账号时直接点输入框即可
        if (session != null) pwd.requestFocus()
    }

    private fun confirmPullLibrary() {
        val session = CloudSync.load(requireContext()) ?: return
        com.lytree.qbank.ui.FbDialog.confirm(
            requireContext(),
            "从服务器下载全部题库？\n\n同标题的旧组会被最新内容替换；已有的作答记录会按题目内容尽量搬迁。",
            okText = "下载",
            onOk = {
                viewLifecycleOwner.lifecycleScope.launch {
                    val status = binding.tvServerStatus
                    try {
                        status.text = "正在读取服务器题库…"
                        val sets = CloudSync.pullLibrary(session) { label ->
                            status.post { if (_binding != null) status.text = label }
                        }
                        if (sets.isEmpty()) {
                            status.text = "服务器上还没有可下载的题库。"
                            return@launch
                        }
                        status.text = "正在写入本机…"
                        val results = withContext(Dispatchers.IO) {
                            db.importSets(sets, replace = true, reuseQuestionIds = true)
                        }
                        val papers = results.sumOf { it.papers.size }
                        status.text = "已下载 ${results.size} 组 · $papers 份试卷。"
                        renderServerKeeping(status.text.toString())
                    } catch (e: Exception) {
                        status.text = "下载失败：${e.message ?: e.javaClass.simpleName}"
                    }
                }
            }
        )
    }

    /** 下载完成后状态行要保留结果，不要立刻被 [renderServer] 的登录信息盖掉。 */
    private fun renderServerKeeping(message: String) {
        renderServer()
        if (_binding != null) binding.tvServerStatus.text = message
    }

    private fun syncRecords() {
        val session = CloudSync.load(requireContext()) ?: return
        viewLifecycleOwner.lifecycleScope.launch {
            val status = binding.tvServerStatus
            try {
                status.text = "正在同步作答记录…"
                val report = SyncEngine(db, serverDeviceId()).sync(session)
                val text = buildString {
                    append("同步完成：上行 ${report.pushed} 条")
                    if (report.conflicts > 0) append("，冲突 ${report.conflicts} 条")
                    if (report.pulled > 0) append("，拉取 ${report.pulled} 条")
                    if (report.errors.isNotEmpty()) append("\n${report.errors.first()}")
                }
                renderServerKeeping(text)
            } catch (e: Exception) {
                status.text = "同步失败：${e.message ?: e.javaClass.simpleName}"
            }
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
