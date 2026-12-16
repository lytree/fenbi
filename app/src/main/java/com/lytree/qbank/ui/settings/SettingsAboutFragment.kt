package com.lytree.qbank.ui.settings

import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.activity.addCallback
import com.lytree.qbank.BuildConfig
import com.lytree.qbank.R
import com.lytree.qbank.databinding.FragmentSettingsAboutBinding

/** 关于：版本号与客户端定位说明。 */
class SettingsAboutFragment : SettingsTaskFragment() {

    private var _binding: FragmentSettingsAboutBinding? = null
    private val binding get() = _binding!!

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentSettingsAboutBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        binding.titleBar.setTitle("关于")
        binding.titleBar.showBack(true)
        val back = { parentFragmentManager.popBackStack() }
        binding.titleBar.onBack = back
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner) { back() }

        binding.tvVersion.text = if (BuildConfig.DEBUG) {
            getString(R.string.settings_version_debug, BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE)
        } else {
            BuildConfig.VERSION_NAME
        }
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }
}
