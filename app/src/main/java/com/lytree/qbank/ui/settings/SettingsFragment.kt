package com.lytree.qbank.ui.settings

import android.content.Context
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.activity.addCallback
import androidx.fragment.app.Fragment
import com.lytree.qbank.BuildConfig
import com.lytree.qbank.R
import com.lytree.qbank.data.ai.AiSettingsStore
import com.lytree.qbank.data.backup.BackupManager
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.databinding.FragmentSettingsBinding
import com.lytree.qbank.ui.settings.AiSettingsDialog
import com.lytree.qbank.ui.Refreshable
import com.lytree.qbank.ui.layout.ScreenAdapt
import com.lytree.qbank.ui.review.ReviewSettingsFragment

/**
 * 设置首页：账号 / 数据 / 偏好 / 更多 四组入口。
 *
 * 只放状态摘要，具体表单在各自的二级页；题库编辑仍在 Web / Server 完成，
 * 手机端负责下载题库、离线作答、背诵与记录复盘。
 */
class SettingsFragment : Fragment(), Refreshable {

    private var _binding: FragmentSettingsBinding? = null
    private val binding get() = _binding!!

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

        binding.rowServer.setTitle("账号与服务器")
        binding.rowSync.setTitle("题库与同步")
        binding.rowData.setTitle("数据与备份")
        binding.rowPractice.setTitle("刷题与考试")
        binding.rowReview.setTitle("复习偏好")
        binding.rowAi.setTitle("AI 设置")
        binding.rowAbout.setTitle("关于")
        binding.rowServer.setOnClickListener { open(SettingsServerFragment()) }
        binding.rowSync.setOnClickListener { open(SettingsSyncFragment()) }
        binding.rowData.setOnClickListener { open(SettingsDataFragment()) }
        binding.rowAppearance.setTitle("外观与阅读")
        binding.rowAppearance.setOnClickListener { open(SettingsAppearanceFragment()) }
        binding.rowPractice.setOnClickListener { open(SettingsPracticeFragment()) }
        if (resources.getBoolean(R.bool.review_tasks_enabled)) {
            binding.rowReview.setOnClickListener { open(ReviewSettingsFragment()) }
        } else {
            binding.reviewDivider.visibility = View.GONE
            binding.rowReview.visibility = View.GONE
        }
        binding.rowAi.setOnClickListener { AiSettingsDialog.show(requireContext()) }
        binding.rowAbout.setOnClickListener { open(SettingsAboutFragment()) }
    }

    override fun onResume() {
        super.onResume()
        renderSummaries()
    }

    override fun refresh() = renderSummaries()

    private fun open(fragment: Fragment) {
        parentFragmentManager.beginTransaction()
            .replace(R.id.container, fragment)
            .addToBackStack(null)
            .commit()
    }

    // ---------------------------------------------------------------- 状态摘要

    private fun renderSummaries() {
        if (_binding == null) return
        val context = requireContext()
        val session = CloudSync.load(context)

        binding.rowServer.setSummary(
            if (session == null) "未登录 · 填写地址后登录" else "已登录：${session.identifier}"
        )
        binding.rowSync.setSummary("全量同步题库、作答记录与离线配图")
        binding.rowData.setSummary(dataSummary(context, session != null))
        binding.rowData.visibility = if (session?.isStudent == true) android.view.View.GONE else android.view.View.VISIBLE
        binding.rowAppearance.setSummary(appearanceSummary(context))
        binding.rowPractice.setSummary(practiceSummary(context))
        binding.rowReview.setSummary("复习偏好、收藏题与复习状态")
        binding.rowAi.setSummary(aiSummary(context))
        binding.rowAbout.setSummary("版本 ${BuildConfig.VERSION_NAME}")
    }

    private fun dataSummary(context: Context, loggedIn: Boolean): String {
        val local = runCatching { BackupManager.localBackups(context).size }.getOrDefault(0)
        return if (loggedIn) "本地备份 $local 份 · 云端已登录" else "本地备份 $local 份 · 云端未登录"
    }

    private fun appearanceSummary(context: Context): String {
        val prefs = SettingsExamPrefs.of(context)
        val fonts = arrayOf("小", "中", "大")
        val font = fonts[prefs.getInt(SettingsExamPrefs.KEY_FONT_SCALE, 1).coerceIn(0, fonts.size - 1)]
        val night = SettingsExamPrefs.isNight(context)
        val multi = prefs.getBoolean(
            SettingsExamPrefs.KEY_MULTI_BROWSE,
            !ScreenAdapt.isTablet(context.resources.configuration),
        )
        return "字号 $font · ${if (night) "夜间" else "日间"} · ${if (multi) "多题浏览" else "单题浏览"}"
    }

    private fun practiceSummary(context: Context): String =
        if (SettingsExamPrefs.of(context).getBoolean(SettingsExamPrefs.KEY_PRACTICE, false)) {
            "练习模式 · 正计时"
        } else {
            "考试模式 · 倒计时"
        }

    private fun aiSummary(context: Context): String = try {
        val store = AiSettingsStore(context)
        val settings = store.load()
        when {
            settings.baseUrl.isBlank() -> "未配置接口"
            !store.hasApiKey() -> "已填地址 · 缺 API Key"
            settings.model.isBlank() -> "已配置"
            else -> "已配置 · ${settings.model}"
        }
    } catch (e: Exception) {
        "配置读取失败"
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }
}
