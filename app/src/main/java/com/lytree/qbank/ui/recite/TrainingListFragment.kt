package com.lytree.qbank.ui.recite

import android.os.Bundle
import android.view.View
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.data.cloud.*
import kotlinx.coroutines.launch
import com.lytree.qbank.R
import com.lytree.qbank.databinding.FragmentTrainingListBinding
import com.lytree.qbank.ui.widget.FbSettingRow
import com.lytree.qbank.ui.review.VisualCubeReviewDialog
import com.lytree.qbank.ui.settings.SettingsExamPrefs

class TrainingListFragment : Fragment(R.layout.fragment_training_list) {
    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        val binding = FragmentTrainingListBinding.bind(view)
        binding.titleBar.usePageTitleStyle()
        binding.titleBar.showBack(false)
        binding.titleBar.setTitle(getString(R.string.tab_recite))

        fun FbSettingRow.entry(section: ReciteSection, title: Int, summary: Int) {
            setTitle(getString(title))
            setSummary(getString(summary))
            showOpenLabel()
            setOnClickListener {
                parentFragmentManager.beginTransaction()
                    .replace(R.id.container, ReciteHubFragment.newInstance(section))
                    .addToBackStack(null)
                    .commit()
            }
        }

        binding.politics.entry(ReciteSection.WORKSPACE, R.string.training_reading, R.string.training_politics_desc)
        binding.words.entry(ReciteSection.WORDS, R.string.recite_tab_words, R.string.training_words_desc)
        binding.contrast.setTitle("实词对比辨析")
        binding.contrast.setSummary("对照学习、遮挡自评、确认选词与易混历史")
        binding.contrast.showOpenLabel()
        binding.contrast.setOnClickListener{
            parentFragmentManager.beginTransaction().replace(R.id.container,ReciteHubFragment.newContrast()).addToBackStack(null).commit()
        }
        fun updateContrast(){binding.contrast.visibility=if(ContrastSyncCoordinator.canOpen(requireContext()))View.VISIBLE else View.GONE}
        updateContrast()
        CloudSync.load(requireContext())?.takeIf{it.accountId!=null}?.let{session->
            viewLifecycleOwner.lifecycleScope.launch{
                runCatching{ContrastSyncCoordinator.sync(requireContext(),session)}
                if(isAdded)updateContrast()
            }
        }
        binding.calc.entry(ReciteSection.CALC, R.string.recite_tab_calc, R.string.training_calc_desc)
        binding.geometry.setTitle("立体图形 3D")
        binding.geometry.setSummary("折叠展开图，旋转观察各面关系")
        binding.geometry.showOpenLabel()
        binding.geometry.setOnClickListener {
            if (geometryDialog?.isShowing != true) {
                geometryDialog = VisualCubeReviewDialog.showTool(requireContext(), SettingsExamPrefs.isNight(requireContext()))
            }
        }
    }

    private var geometryDialog: android.app.Dialog? = null

    override fun onDestroyView() {
        geometryDialog?.dismiss()
        geometryDialog = null
        super.onDestroyView()
    }
}
