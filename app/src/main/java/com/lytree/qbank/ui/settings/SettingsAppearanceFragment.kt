package com.lytree.qbank.ui.settings

import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.activity.addCallback
import com.lytree.qbank.databinding.FragmentSettingsAppearanceBinding
import com.lytree.qbank.ui.widget.FbDialog
import com.lytree.qbank.ui.layout.ScreenAdapt

/**
 * 外观与阅读：把答题页「更多」面板里的显示偏好提前到设置页。
 *
 * 读写仍用 `exam_prefs` 的原键与原值（字号 0/1/2、夜间、多题浏览），
 * 夜间模式立即应用到全局，其他选项在下次进入答题页时加载。
 */
class SettingsAppearanceFragment : SettingsTaskFragment() {

    private var _binding: FragmentSettingsAppearanceBinding? = null
    private val binding get() = _binding!!

    private val fontLabels = arrayOf("小", "中", "大")

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentSettingsAppearanceBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        binding.titleBar.setTitle("外观与阅读")
        binding.titleBar.showBack(true)
        val back = { parentFragmentManager.popBackStack() }
        binding.titleBar.onBack = back
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner) { back() }

        binding.rowFont.setOnClickListener { pickFontScale() }
        binding.swNight.onCheckedChange = { on ->
            SettingsExamPrefs.setNight(requireContext(), on)
        }
        binding.swMultiBrowse.onCheckedChange = { on ->
            prefs().edit().putBoolean(SettingsExamPrefs.KEY_MULTI_BROWSE, on).apply()
            render()
            toast(if (on) "答题页将连续显示多题" else "答题页改为一题一页")
        }

        render()
    }

    private fun pickFontScale() {
        val current = prefs().getInt(SettingsExamPrefs.KEY_FONT_SCALE, 1).coerceIn(0, fontLabels.size - 1)
        FbDialog.list(
            requireContext(),
            title = "答题页字号",
            items = fontLabels,
            message = "当前：${fontLabels[current]}",
        ) { index ->
            prefs().edit()
                .putInt(SettingsExamPrefs.KEY_FONT_SCALE, index.coerceIn(0, fontLabels.size - 1))
                .apply()
            render()
            toast("字号已更新，进入答题页生效")
        }
    }

    private fun render() {
        if (_binding == null) return
        val p = prefs()
        val font = p.getInt(SettingsExamPrefs.KEY_FONT_SCALE, 1).coerceIn(0, fontLabels.size - 1)
        val night = SettingsExamPrefs.isNight(requireContext())
        val multi = p.getBoolean(
            SettingsExamPrefs.KEY_MULTI_BROWSE,
            !ScreenAdapt.isTablet(resources.configuration),
        )

        binding.tvFontSummary.text = "当前：${fontLabels[font]}"
        binding.swNight.setChecked(night, animate = false)
        binding.swMultiBrowse.setChecked(multi, animate = false)
    }

    private fun prefs() = SettingsExamPrefs.of(requireContext())

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }
}
