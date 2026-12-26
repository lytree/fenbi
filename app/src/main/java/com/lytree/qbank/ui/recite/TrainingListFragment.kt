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
        binding.contrast.setTitle("实词对比辨析")
        binding.contrast.setSummary("对照学习、遮挡自评、确认选词与易混历史")
        binding.contrast.showOpenLabel()
        binding.contrast.setOnClickListener{
            parentFragmentManager.beginTransaction().replace(R.id.container,ReciteHubFragment.newContrast()).addToBackStack(null).commit()
        }
        fun updateContrast(){binding.contrastCard.visibility=if(ContrastSyncCoordinator.canOpen(requireContext()))View.VISIBLE else View.GONE}
        updateContrast()
        CloudSync.load(requireContext())?.takeIf{it.accountId!=null}?.let{session->
            viewLifecycleOwner.lifecycleScope.launch{
                runCatching{ContrastSyncCoordinator.sync(requireContext(),session)}
                if(isAdded)updateContrast()
            }
        }
        binding.calc.entry(ReciteSection.CALC, R.string.recite_tab_calc, R.string.training_calc_desc)
        binding.essay.setTitle("申论专用训练")
        binding.essay.setSummary("专项练习、严格模拟、中心收件与复核")
        binding.essay.showOpenLabel()
        binding.essay.setOnClickListener { startActivity(android.content.Intent(requireContext(),com.lytree.qbank.ui.essay.EssayLearningActivity::class.java)) }
        if(resources.getBoolean(R.bool.essay_native_learning_enabled)||(com.lytree.qbank.BuildConfig.DEBUG&&requireContext().packageName.endsWith(".bankqa"))){
            val context=requireContext();val session=CloudSync.load(context)
            if(session!=null)viewLifecycleOwner.lifecycleScope.launch{
                val enabled=EssayLearningClient(context).capability(session)
                if(isAdded&&CloudSync.load(context)==session)binding.essayCard.visibility=if(enabled)View.VISIBLE else View.GONE
            }
        }
    }
}
