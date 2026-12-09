package com.lytree.qbank.ui.recite

import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.R
import com.lytree.qbank.data.ReciteLibraryRepository
import com.lytree.qbank.data.ReciteRepository
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.ReciteSubject
import com.lytree.qbank.databinding.FragmentReciteHubBinding
import com.lytree.qbank.ui.FbTitleBar
import com.lytree.qbank.ui.Refreshable
import com.lytree.qbank.ui.word.WordListFragment
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Locale

/**
 * 背诵工作台：词库 / 政治 / 常识共用一个标题栏、一条段位胶囊与一个内容容器。
 *
 * 切换用 show/hide 而不是 replace：各页的搜索词、滚动位置、展开状态在切走再回来时都还在。
 * 政治段位再分「大纲 / 导图」两级；聚焦背诵（[ReciteDrillFragment]）是宿主内的聚焦页，
 * 打开时收起段位胶囊，返回键回到大纲。
 *
 * 标题栏由宿主统一持有，切页时先清空动作，再把标题栏交给当前页（[RecitePage]）。
 */
class ReciteHubFragment : Fragment(), ReciteHost, Refreshable {

    private var _binding: FragmentReciteHubBinding? = null
    private val binding get() = _binding!!

    private var section = ReciteSection.WORDS
    private var politicsPage = PoliticsPage.OUTLINE
    private var drillActive = false
    private lateinit var backCallback: OnBackPressedCallback

    /** 段位胶囊上的进度数字：读不到就显示纯段位名 */
    private var wordCount = 0
    private var politicsDone = 0
    private var politicsTotal = 0
    private var commonTotal = 0

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentReciteHubBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        section = savedInstanceState?.getString(KEY_SECTION)
            ?.let { runCatching { ReciteSection.valueOf(it) }.getOrNull() }
            ?: ReciteSection.WORDS
        politicsPage = savedInstanceState?.getString(KEY_POLITICS)
            ?.let { runCatching { PoliticsPage.valueOf(it) }.getOrNull() }
            ?: PoliticsPage.OUTLINE
        drillActive = savedInstanceState?.getBoolean(KEY_DRILL) ?: false

        binding.titleBar.usePageTitleStyle()
        binding.segWords.setOnClickListener { selectSection(ReciteSection.WORDS) }
        binding.segPolitics.setOnClickListener { selectSection(ReciteSection.POLITICS) }
        binding.segCommon.setOnClickListener { selectSection(ReciteSection.COMMON) }
        binding.segOutline.setOnClickListener { showPoliticsPage(PoliticsPage.OUTLINE) }
        binding.segMindMap.setOnClickListener { showPoliticsPage(PoliticsPage.MINDMAP) }

        backCallback = object : OnBackPressedCallback(drillActive) {
            override fun handleOnBackPressed() = closeDrill()
        }
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner, backCallback)

        applyCurrentPage()
        loadCounts()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(KEY_SECTION, section.name)
        outState.putString(KEY_POLITICS, politicsPage.name)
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

    override fun showPoliticsPage(page: PoliticsPage) {
        if (!drillActive && section == ReciteSection.POLITICS && politicsPage == page) return
        section = ReciteSection.POLITICS
        politicsPage = page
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
        val targetTag = if (drillActive) TAG_DRILL else tagOf(section, politicsPage)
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
        updateTabs()
        bindTitle(target)
    }

    private fun createPage(tag: String): Fragment = when (tag) {
        TAG_OUTLINE -> ReciteOutlineFragment()
        TAG_MINDMAP -> MindMapFragment()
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
                    if (_binding != null) bindTitleNow(page)
                }
            })
            return
        }
        bindTitleNow(page)
    }

    private fun bindTitleNow(page: Fragment) {
        binding.titleBar.clearActions()
        binding.titleBar.showBack(false)
        binding.titleBar.onBack = null
        (page as? RecitePage)?.bindTitleBar(binding.titleBar)
    }

    private fun tagOf(section: ReciteSection, politicsPage: PoliticsPage): String = when (section) {
        ReciteSection.WORDS -> TAG_WORDS
        ReciteSection.COMMON -> TAG_COMMON
        ReciteSection.POLITICS ->
            if (politicsPage == PoliticsPage.OUTLINE) TAG_OUTLINE else TAG_MINDMAP
    }

    // ---------------------------------------------------------------- 段位胶囊

    private fun updateTabs() {
        binding.sectionTabs.visibility = if (drillActive) View.GONE else View.VISIBLE
        binding.politicsTabs.visibility =
            if (!drillActive && section == ReciteSection.POLITICS) View.VISIBLE else View.GONE

        stylePill(binding.segWords, !drillActive && section == ReciteSection.WORDS, wordLabel())
        stylePill(binding.segPolitics, !drillActive && section == ReciteSection.POLITICS, politicsLabel())
        stylePill(binding.segCommon, !drillActive && section == ReciteSection.COMMON, commonLabel())
        stylePill(binding.segOutline, politicsPage == PoliticsPage.OUTLINE, "大纲")
        stylePill(binding.segMindMap, politicsPage == PoliticsPage.MINDMAP, "导图")
    }

    private fun stylePill(tab: TextView, active: Boolean, text: CharSequence) {
        val context = requireContext()
        tab.text = text
        tab.setBackgroundResource(
            if (active) R.drawable.bg_fb_chip_selected else R.drawable.bg_fb_chip
        )
        tab.setTextColor(
            ContextCompat.getColor(
                context, if (active) R.color.fb_text_on_primary else R.color.fb_text_secondary
            )
        )
        tab.setTypeface(null, if (active) android.graphics.Typeface.BOLD else android.graphics.Typeface.NORMAL)
    }

    private fun wordLabel(): CharSequence =
        if (wordCount > 0) "词库 ${compact(wordCount)}" else "词库"

    private fun politicsLabel(): CharSequence =
        if (politicsTotal > 0) "政治 $politicsDone/$politicsTotal" else "政治"

    private fun commonLabel(): CharSequence =
        if (commonTotal > 0) "常识 $commonTotal" else "常识"

    private fun compact(count: Int): String =
        if (count >= 1000) String.format(Locale.CHINA, "%.1fk", count / 1000f) else count.toString()

    /** 三个段位的进度数字：读不到就保持纯文字，不阻塞页面。 */
    private fun loadCounts() {
        val context = requireContext().applicationContext
        viewLifecycleOwner.lifecycleScope.launch {
            val counts = withContext(Dispatchers.IO) {
                val words = runCatching { QBankDb.get(context).countWords() }.getOrDefault(0)
                val library = runCatching { ReciteLibraryRepository.library(context) }.getOrNull()
                val done = runCatching { ReciteLibraryRepository.doneIds(context).size }.getOrDefault(0)
                val common = runCatching {
                    ReciteRepository.catalog(context, ReciteSubject.COMMON).cards.size
                }.getOrDefault(0)
                intArrayOf(words, done, library?.items?.size ?: 0, common)
            }
            if (_binding == null) return@launch
            wordCount = counts[0]
            politicsDone = counts[1]
            politicsTotal = counts[2]
            commonTotal = counts[3]
            updateTabs()
        }
    }

    override fun refresh() = Unit

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }

    private companion object {
        const val TAG_WORDS = "recite_words"
        const val TAG_OUTLINE = "recite_outline"
        const val TAG_MINDMAP = "recite_mindmap"
        const val TAG_COMMON = "recite_common"
        const val TAG_DRILL = "recite_drill"

        const val KEY_SECTION = "recite_section"
        const val KEY_POLITICS = "recite_politics_page"
        const val KEY_DRILL = "recite_drill_active"
    }
}
