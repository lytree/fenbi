package com.lytree.qbank.ui.recite

import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.activity.OnBackPressedCallback
import androidx.fragment.app.Fragment
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.R
import com.lytree.qbank.databinding.FragmentReciteHubBinding
import com.lytree.qbank.ui.Refreshable
import com.lytree.qbank.ui.calculation.CalculationFragment
import com.lytree.qbank.ui.word.WordListFragment

/** 单项训练详情页，共用标题栏，聚焦背诵时保留原页面状态。 */
class ReciteHubFragment : Fragment(), Refreshable {

    private var _binding: FragmentReciteHubBinding? = null
    private val binding get() = _binding!!

    private var section = ReciteSection.WORKSPACE

    private lateinit var backCallback: OnBackPressedCallback
    private var workspaces: WorkspaceStudyView? = null
    private var contrastHub: ContrastHubView? = null

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentReciteHubBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        section = (savedInstanceState ?: arguments)?.getString(KEY_SECTION)
            ?.let { runCatching { ReciteSection.valueOf(it) }.getOrNull() }
            ?: ReciteSection.WORKSPACE

        binding.titleBar.usePageTitleStyle()
        // 词库没有右侧动作，也要为其他页的 48dp 按钮留出相同高度。
        binding.titleBar.findViewById<View>(R.id.barActions).minimumHeight =
            (48 * resources.displayMetrics.density).toInt()
        backCallback = object : OnBackPressedCallback(false) {
            override fun handleOnBackPressed() = navigateBack()
        }
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner, backCallback)

        if(arguments?.getBoolean("contrast_mode")==true){openContrast(arguments?.getInt("contrast_count")?.takeIf{it>0},arguments?.getString("contrast_group"));return}
        val context = requireContext().applicationContext
        val session = CloudSync.load(context)
        if (section != ReciteSection.WORKSPACE) {
            applyCurrentPage()
            return
        }
        if (session == null) {
            binding.titleBar.setTitle("背诵学习")
            binding.titleBar.showBack(true)
            binding.titleBar.onBack = { navigateBack() }
            binding.reciteContent.addView(android.widget.TextView(requireContext()).apply {
                text = "请先在设置中登录服务器，再打开背诵工作集。"
                gravity = android.view.Gravity.CENTER
                setTextColor(context.getColor(R.color.fb_text_secondary))
            })
            return
        }
        val study = WorkspaceStudyView(requireContext(), session, binding.titleBar, viewLifecycleOwner.lifecycleScope)
        workspaces = study
        study.onContrast={openContrast()}
        childFragmentManager.fragments.forEach { it.view?.visibility = View.GONE }
        binding.reciteContent.addView(study)
        binding.titleBar.showBack(true)
        binding.titleBar.onBack = { navigateBack() }
        backCallback.isEnabled = true
        val initial = arguments?.getString("workspace_id").orEmpty()
        study.restoreUiState(savedInstanceState?.getBundle("workspace_ui"), initial)
    }

    override fun onResume() {
        super.onResume()
        if(contrastHub!=null)contrastHub?.checkAccount() else workspaces?.checkAccount()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(KEY_SECTION, section.name)

        workspaces?.let { outState.putBundle("workspace_ui",it.saveUiState()) }
    }

    private fun applyCurrentPage() {
        val fm = childFragmentManager
        val tag = if (section == ReciteSection.CALC) TAG_CALC else TAG_WORDS
        val page = fm.findFragmentByTag(tag) ?: run {
            val child = if (section == ReciteSection.CALC) CalculationFragment().apply {
                arguments = Bundle().apply {
                    putInt("plan_count", this@ReciteHubFragment.arguments?.getInt("plan_count") ?: 0)
                }
            } else WordListFragment()
            fm.beginTransaction().add(R.id.reciteContent, child, tag).commitNow()
            child
        }
        bindTitle(page)
    }

    private fun bindTitle(page: Fragment) {
        // 宿主首帧里新加的子页只到 CREATED（视图和页面自己的标题数据都还没就绪），
        // 这时候挂标题会拿到空串；等页面 STARTED（onViewCreated 已跑完）再挂
        if (page.view == null) {
            page.lifecycle.addObserver(object : DefaultLifecycleObserver {
                override fun onStart(owner: LifecycleOwner) {
                    owner.lifecycle.removeObserver(this)
                    if (_binding != null && !page.isHidden) bindTitleNow(page)
                }
            })
            return
        }
        bindTitleNow(page)
    }

    private fun bindTitleNow(page: Fragment) {
        binding.titleBar.clearActions()
        binding.titleBar.showBack(true)
        binding.titleBar.onBack = { navigateBack() }
        (page as? RecitePage)?.bindTitleBar(binding.titleBar)
    }

    private fun openContrast(limit:Int?=null,group:String?=null) {
        if(contrastHub!=null)return
        workspaces?.visibility=View.GONE
        childFragmentManager.fragments.forEach{it.view?.visibility=View.GONE}
        backCallback.isEnabled=true
        val hub=ContrastHubView(requireContext(),binding.titleBar,viewLifecycleOwner.lifecycleScope,exit={
            contrastHub?.let{binding.reciteContent.removeView(it)};contrastHub=null
            if(arguments?.getBoolean("contrast_mode")==true)parentFragmentManager.popBackStack()
            else if(workspaces!=null)workspaces?.restoreAfterContrast()
            else {childFragmentManager.fragments.filter{!it.isHidden}.forEach{it.view?.visibility=View.VISIBLE};applyCurrentPage()}
        },planLimit=limit,preferredGroup=group)
        contrastHub=hub;binding.reciteContent.addView(hub)
    }
    private fun navigateBack() {
        contrastHub?.let{it.back();return}
        if (workspaces != null) {
            if (workspaces?.back(arguments?.containsKey("workspace_id") == true) != true) parentFragmentManager.popBackStack()
            return
        }
        parentFragmentManager.popBackStack()
    }

    fun hasWorkspaceStudy():Boolean=workspaces!=null
    override fun refresh() = Unit

    override fun onDestroyView() {
        contrastHub = null
        workspaces = null
        super.onDestroyView()
        _binding = null
    }

    companion object {
        fun newWorkspace(id: String) = newInstance(ReciteSection.WORKSPACE).apply {
            requireArguments().putString("workspace_id", id)
        }

        fun newInstance(section: ReciteSection) = ReciteHubFragment().apply {
            arguments = Bundle().apply { putString(KEY_SECTION, section.name) }
        }

        fun newPlanCalculation(count:Int)=newInstance(ReciteSection.CALC).apply{requireArguments().putInt("plan_count",count.coerceIn(1,100))}
        fun newContrast()=newInstance(ReciteSection.WORDS).apply{requireArguments().putBoolean("contrast_mode",true)}
        fun newPlanContrast(count:Int,group:String?)=newInstance(ReciteSection.WORDS).apply{requireArguments().apply{putBoolean("contrast_mode",true);putInt("contrast_count",count.coerceIn(1,1000));putString("contrast_group",group)}}

        private const val TAG_CALC = "recite_calc"
        private const val TAG_WORDS = "recite_words"

        private const val KEY_SECTION = "recite_section"

    }
}
