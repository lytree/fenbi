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
import com.lytree.qbank.data.recite.ReciteOffline
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.R
import com.lytree.qbank.data.model.ReciteSubject
import com.lytree.qbank.databinding.FragmentReciteHubBinding
import com.lytree.qbank.ui.Refreshable
import com.lytree.qbank.ui.calculation.CalculationFragment
import com.lytree.qbank.ui.word.WordListFragment

/** 单项训练详情页，共用标题栏，聚焦背诵时保留原页面状态。 */
class ReciteHubFragment : Fragment(), ReciteHost, Refreshable {

    private var _binding: FragmentReciteHubBinding? = null
    private val binding get() = _binding!!

    private var section = ReciteSection.POLITICS
    private var outlineActive = false
    private var drillActive = false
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
            ?: ReciteSection.POLITICS
        outlineActive = savedInstanceState?.getBoolean(KEY_OUTLINE) ?: false
        drillActive = savedInstanceState?.getBoolean(KEY_DRILL) ?: false

        binding.titleBar.usePageTitleStyle()
        // 词库没有右侧动作，也要为其他页的 48dp 按钮留出相同高度。
        binding.titleBar.findViewById<View>(R.id.barActions).minimumHeight =
            (48 * resources.displayMetrics.density).toInt()
        backCallback = object : OnBackPressedCallback(drillActive || outlineActive) {
            override fun handleOnBackPressed() = navigateBack()
        }
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner, backCallback)

        if(arguments?.getBoolean("contrast_mode")==true){openContrast(arguments?.getInt("contrast_count")?.takeIf{it>0},arguments?.getString("contrast_group"));return}
        val context = requireContext().applicationContext
        val session = CloudSync.load(context)
        if (section == ReciteSection.CALC || session == null) {
            applyCurrentPage()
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
        study.restoreUiState(savedInstanceState?.getBundle("workspace_ui"))
    }

    override fun onResume() {
        super.onResume()
        if(contrastHub!=null)contrastHub?.checkAccount() else workspaces?.checkAccount()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(KEY_SECTION, section.name)
        outState.putBoolean(KEY_OUTLINE, outlineActive)
        outState.putBoolean(KEY_DRILL, drillActive)
        workspaces?.let { outState.putBundle("workspace_ui",it.saveUiState()) }
    }

    // ---------------------------------------------------------------- 段位 / 页面切换

    override fun selectSection(section: ReciteSection) {
        if (!drillActive && !outlineActive && this.section == section) return
        outlineActive = false
        this.section = section
        drillActive = false
        backCallback.isEnabled = false
        applyCurrentPage()
    }

    override fun openDrill(anchorId: String) {
        if (drillActive) return
        val fm = childFragmentManager
        fm.findFragmentByTag(TAG_DRILL)?.let { fm.beginTransaction().remove(it).commitNow() }
        fm.beginTransaction()
            .add(R.id.reciteContent, ReciteDrillFragment.newInstance(anchorId), TAG_DRILL)
            .commitNow()
        drillActive = true
        backCallback.isEnabled = true
        applyCurrentPage()
    }

    override fun closeDrill() {
        if (!drillActive) return
        drillActive = false
        backCallback.isEnabled = outlineActive
        childFragmentManager.findFragmentByTag(TAG_DRILL)?.let {
            childFragmentManager.beginTransaction().remove(it).commitNow()
        }
        applyCurrentPage()
    }

    /** 按当前状态显示对应页面：不存在就建，其余全部 hide 掉保留状态。 */
    private fun applyCurrentPage() {
        val targetTag = when {
            drillActive -> TAG_DRILL
            outlineActive -> TAG_OUTLINE
            else -> tagOf(section)
        }
        val fm = childFragmentManager
        val target = fm.findFragmentByTag(targetTag) ?: run {
            val page = createPage(targetTag)
            fm.beginTransaction().add(R.id.reciteContent, page, targetTag).commitNow()
            page
        }
        val tx = fm.beginTransaction()
        fm.fragments.forEach { fragment -> if (fragment !== target) tx.hide(fragment) }
        if (target.isHidden) tx.show(target)
        tx.commitNow()
        bindTitle(target)
    }

    private fun createPage(tag: String): Fragment = when (tag) {
        TAG_OUTLINE -> ReciteOutlineFragment()
        TAG_MINDMAP -> MindMapFragment()
        TAG_CALC -> CalculationFragment().apply { arguments=Bundle().apply { putInt("plan_count",this@ReciteHubFragment.arguments?.getInt("plan_count",0)?:0) } }
        TAG_COMMON -> ReciteFragment.newInstance(ReciteSubject.COMMON)
        else -> WordListFragment()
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
        if (section != ReciteSection.CALC && !drillActive && CloudSync.load(requireContext()) == null) {
            binding.titleBar.addTextAction("本机目录") {
                val choices = listOf(ReciteSection.POLITICS, ReciteSection.LIBRARY, ReciteSection.COMMON, ReciteSection.WORDS)
                val names = arrayOf(R.string.recite_tab_politics, R.string.title_recite_politics,
                    R.string.recite_tab_common, R.string.recite_tab_words).map { getString(it) }
                android.app.AlertDialog.Builder(requireContext()).setTitle("本机目录")
                    .setItems(names.toTypedArray()) { _, index -> selectSection(choices[index]) }.show()
            }
        }
        if(section!=ReciteSection.CALC&&!drillActive&&com.lytree.qbank.data.cloud.ContrastSyncCoordinator.canOpen(requireContext()))binding.titleBar.addTextAction("实词对比辨析"){openContrast()}
        if (page is MindMapFragment && ReciteOffline.cached(requireContext(), "library") != null) {
            binding.titleBar.addTextAction(getString(R.string.title_recite_politics)) {
                outlineActive = true
                backCallback.isEnabled = true
                applyCurrentPage()
            }
        }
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
            if (workspaces?.back() != true) parentFragmentManager.popBackStack()
            return
        }
        when {
            drillActive -> closeDrill()
            outlineActive -> selectSection(ReciteSection.POLITICS)
            else -> parentFragmentManager.popBackStack()
        }
    }

    private fun tagOf(section: ReciteSection): String = when (section) {
        ReciteSection.LIBRARY -> TAG_OUTLINE
        ReciteSection.WORDS -> TAG_WORDS
        ReciteSection.CALC -> TAG_CALC
        ReciteSection.COMMON -> TAG_COMMON
        ReciteSection.POLITICS -> TAG_MINDMAP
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
        fun newInstance(section: ReciteSection) = ReciteHubFragment().apply {
            arguments = Bundle().apply { putString(KEY_SECTION, section.name) }
        }

        fun newPlanCalculation(count:Int)=newInstance(ReciteSection.CALC).apply{requireArguments().putInt("plan_count",count.coerceIn(1,100))}
        fun newContrast()=newInstance(ReciteSection.WORDS).apply{requireArguments().putBoolean("contrast_mode",true)}
        fun newPlanContrast(count:Int,group:String?)=newInstance(ReciteSection.WORDS).apply{requireArguments().apply{putBoolean("contrast_mode",true);putInt("contrast_count",count.coerceIn(1,1000));putString("contrast_group",group)}}
        private const val KEY_OUTLINE = "recite_outline_active"
        private const val TAG_OUTLINE = "recite_outline"
        private const val TAG_CALC = "recite_calc"
        private const val TAG_WORDS = "recite_words"
        private const val TAG_MINDMAP = "recite_mindmap"
        private const val TAG_COMMON = "recite_common"
        private const val TAG_DRILL = "recite_drill"

        private const val KEY_SECTION = "recite_section"
        private const val KEY_DRILL = "recite_drill_active"
    }
}
