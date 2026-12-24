package com.lytree.qbank.ui.recite

import android.os.Bundle
import android.view.View
import androidx.fragment.app.Fragment
import com.lytree.qbank.R
import com.lytree.qbank.databinding.FragmentTrainingListBinding
import com.lytree.qbank.ui.widget.FbSettingRow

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

        binding.politics.entry(ReciteSection.POLITICS, R.string.recite_tab_politics, R.string.training_politics_desc)
        binding.politics.setTitle("背诵学习")
        binding.politics.setSummary("查看服务端工作集")
        binding.calc.entry(ReciteSection.CALC, R.string.recite_tab_calc, R.string.training_calc_desc)
    }
}
