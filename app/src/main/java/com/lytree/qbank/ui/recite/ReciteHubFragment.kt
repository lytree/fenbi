package com.lytree.qbank.ui.recite

import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.activity.OnBackPressedCallback
import androidx.fragment.app.Fragment
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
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
    private var drillActive = false
    private lateinit var backCallback: OnBackPressedCallback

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
        drillActive = savedInstanceState?.getBoolean(KEY_DRILL) ?: false

        binding.titleBar.usePageTitleStyle()
        // 词库没有右侧动作，也要为其他页的 48dp 按钮留出相同高度。
        binding.titleBar.findViewById<View>(R.id.barActions).minimumHeight =
            (48 * resources.displayMetrics.density).toInt()
        backCallback = object : OnBackPressedCallback(drillActive) {
            override fun handleOnBackPressed() = closeDrill()
        }
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner, backCallback)

        applyCurrentPage()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(KEY_SECTION, section.name)
        outState.putBoolean(KEY_DRILL, drillActive)
    }

    // ---------------------------------------------------------------- 段位 / 页面切换

    override fun selectSection(section: ReciteSection) {
        if (!drillActive && this.section == section) return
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
        backCallback.isEnabled = false
        childFragmentManager.findFragmentByTag(TAG_DRILL)?.let {
            childFragmentManager.beginTransaction().remove(it).commitNow()
        }
        applyCurrentPage()
    }

    /** 按当前状态显示对应页面：不存在就建，其余全部 hide 掉保留状态。 */
    private fun applyCurrentPage() {
        val targetTag = if (drillActive) TAG_DRILL else tagOf(section)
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
        TAG_MINDMAP -> MindMapFragment()
        TAG_CALC -> CalculationFragment()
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
        binding.titleBar.onBack = { parentFragmentManager.popBackStack() }
        (page as? RecitePage)?.bindTitleBar(binding.titleBar)
    }

    private fun tagOf(section: ReciteSection): String = when (section) {
        ReciteSection.WORDS -> TAG_WORDS
        ReciteSection.CALC -> TAG_CALC
        ReciteSection.COMMON -> TAG_COMMON
        ReciteSection.POLITICS -> TAG_MINDMAP
    }

    override fun refresh() = Unit

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }

    companion object {
        fun newInstance(section: ReciteSection) = ReciteHubFragment().apply {
            arguments = Bundle().apply { putString(KEY_SECTION, section.name) }
        }

        private const val TAG_CALC = "recite_calc"
        private const val TAG_WORDS = "recite_words"
        private const val TAG_MINDMAP = "recite_mindmap"
        private const val TAG_COMMON = "recite_common"
        private const val TAG_DRILL = "recite_drill"

        private const val KEY_SECTION = "recite_section"
        private const val KEY_DRILL = "recite_drill_active"
    }
}
