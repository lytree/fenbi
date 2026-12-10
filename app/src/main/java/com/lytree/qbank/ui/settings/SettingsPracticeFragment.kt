package com.lytree.qbank.ui.settings

import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.activity.addCallback
import com.lytree.qbank.databinding.FragmentSettingsPracticeBinding

/**
 * 刷题与考试：跨试卷生效的默认作答方式。
 *
 * 当前只收「默认练习模式」，复用 `ExamActivity` 已有的 `practice_mode` 键；
 * 批量练习、背题模式等属于单次试卷的临时开关，不在这里设默认值。
 */
class SettingsPracticeFragment : SettingsTaskFragment() {

    private var _binding: FragmentSettingsPracticeBinding? = null
    private val binding get() = _binding!!

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentSettingsPracticeBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        binding.titleBar.setTitle("刷题与考试")
        binding.titleBar.showBack(true)
        val back = { parentFragmentManager.popBackStack() }
        binding.titleBar.onBack = back
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner) { back() }

        binding.swPractice.onCheckedChange = { on ->
            SettingsExamPrefs.of(requireContext()).edit()
                .putBoolean(SettingsExamPrefs.KEY_PRACTICE, on)
                .apply()
            toast(if (on) "考试卷将默认即时判题" else "考试卷将默认交卷后判题")
        }
        binding.swPractice.setChecked(
            SettingsExamPrefs.of(requireContext()).getBoolean(SettingsExamPrefs.KEY_PRACTICE, false),
            animate = false,
        )
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }
}
