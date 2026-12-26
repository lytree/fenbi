package com.lytree.qbank.ui.word

import android.content.Intent
import android.os.Bundle
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.core.widget.doAfterTextChanged
import androidx.fragment.app.Fragment
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.R
import com.lytree.qbank.data.recite.BuiltinWords
import com.lytree.qbank.data.recite.ReciteOffline
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.model.WordTagCount
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.Word
import com.lytree.qbank.data.model.WordCategory
import com.lytree.qbank.databinding.FragmentWordsBinding
import com.lytree.qbank.ui.widget.FbDialog
import com.lytree.qbank.ui.widget.FbTitleBar
import com.lytree.qbank.ui.Refreshable
import com.lytree.qbank.ui.recite.RecitePage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 词库页：成语和实词同表，按拼音首字母分组，右侧字母条直接跳组。
 *
 * 三组筛选，可叠加：
 * - 搜索框：词条 / 拼音 / 释义 / 标签包含匹配（原「成语汇总」页的搜索并到这里）；
 * - 分类（全部 / 成语 / 实词）——固定三项；
 * - 标签（细分）——自由文本，个数随词表来源浮动，走弹窗多选，标签之间取并集。
 * 换分类会清空标签：标签清单本身是按分类统计的，留着旧标签多半一条都筛不出来。
 *
 * 政治背诵（原考点背诵）与常识背诵都并进「背诵」这个 Tab：底部导航只有 4 个入口，
 * 用顶部的「词库 / 政治 / 常识」切换在三个页面之间换，切换只是 replace，
 * 不改底部导航的选中项。
 */
class WordListFragment : Fragment(), Refreshable, RecitePage {

    private var _binding: FragmentWordsBinding? = null
    private val binding get() = _binding!!

    /** 标题栏由背诵工作台统一持有，本页只往里挂标题和动作 */
    private var sharedBar: FbTitleBar? = null
    private val titleBar get() = requireNotNull(sharedBar) { "标题栏还没由宿主挂载" }

    private var cloudWords: List<Word>? = null
    private val adapter = WordAdapter()
    private lateinit var db: QBankDb

    /** 搜索关键词（已 trim），空串表示不搜 */
    private var query = ""

    /** 当前分类筛选，null = 全部 */
    private var filter: String? = null

    /** 当前标签筛选（细分原文，空串代表「未标注标签」），空表示不限 */
    private val tagFilter = LinkedHashSet<String>()

    /** 列表刷新任务：连续刷新时取消上一次，避免旧结果后到覆盖新结果 */
    private var refreshJob: Job? = null

    /** 顶栏平时显示的标题，退出多选模式时还原 */
    private var pageTitle: CharSequence = ""

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, s: Bundle?): View {
        _binding = FragmentWordsBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        db = QBankDb.get(requireContext())

        pageTitle = getString(R.string.page_words)

        binding.search.doAfterTextChanged { text ->
            val next = text?.toString()?.trim().orEmpty()
            if (next == query) return@doAfterTextChanged
            query = next
            binding.list.scrollToPosition(0)
            refresh()
        }

        binding.list.layoutManager = LinearLayoutManager(requireContext())
        binding.list.adapter = adapter

        // 长按词条 → 多选删除模式（顶栏换成 已选 N / 全选 / 删除 / 取消）
        adapter.onLongPress = { word -> if (cloudWords == null) enterSelection(word) }
        adapter.onSelectionChanged = { count -> onSelectionCount(count) }

        binding.chipAll.setOnClickListener { selectFilter(null) }
        binding.chipIdiom.setOnClickListener { selectFilter(WordCategory.IDIOM.code) }
        binding.chipWord.setOnClickListener { selectFilter(WordCategory.WORD.code) }
        binding.chipTag.setOnClickListener { openTagDialog() }
        binding.emptyAction.setOnClickListener { openImport() }
        binding.btnClearFilter.setOnClickListener { clearFilters() }

        // 内置词库：首次打开时后台灌一次（两千多条，主线程算拼音会卡），灌完再刷新
        if (CloudSync.load(requireContext()) != null) {
            cloudWords = emptyList()
            binding.emptyAction.visibility = View.GONE
            reloadOffline()
            return
        }
        cloudWords = null
        binding.tvCount.setText(R.string.word_builtin_loading)
        BuiltinWords.seedIfNeeded(requireContext(), db) { n ->
            if (_binding == null || !isAdded) return@seedIfNeeded
            refresh()
            when {
                n > 0 -> toast(getString(R.string.word_builtin_done, n))
                n < 0 -> toast(getString(R.string.word_builtin_failed))
            }
        }
    }

    private var offlineJob: Job? = null

    fun reloadOffline() {
        if (_binding == null) return
        val context = requireContext().applicationContext
        val session = CloudSync.load(context) ?: return
        offlineJob?.cancel()
        offlineJob = viewLifecycleOwner.lifecycleScope.launch {
            val rows = withContext(Dispatchers.IO) { ReciteOffline.words(context) }
            if (CloudSync.load(context) != session) return@launch
            cloudWords = rows.orEmpty()
            refresh()
        }
    }

    private fun toast(msg: String) = Toast.makeText(requireContext(), msg, Toast.LENGTH_SHORT).show()

    private fun openImport() {
        startActivity(Intent(requireContext(), WordImportActivity::class.java))
    }

    override fun bindTitleBar(bar: FbTitleBar) {
        sharedBar = bar
        // 切走再回来时把多选模式收掉，避免顶栏显示「已选 N」却没有可见的勾选来源
        if (adapter.isSelecting) adapter.exitSelection()
        bar.clearActions()
        bar.usePageTitleStyle()
        bar.setTitle(pageTitle)
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun selectFilter(category: String?) {
        if (filter == category) return
        filter = category
        tagFilter.clear()
        binding.list.scrollToPosition(0)
        refresh()
    }

    private fun clearFilters() {
        filter = null
        tagFilter.clear()
        query = ""
        binding.search.setText("")
        binding.list.scrollToPosition(0)
        refresh()
    }

    /** 标签清单只列当前分类下的（跟着分类走），弹窗里点确定才生效；长按可进多选删除 */
    private fun openTagDialog() {
        val tags = cloudWords?.asSequence()?.filter { filter == null || it.category == filter }
            ?.flatMap { Word.splitTags(it.tag) }?.groupingBy { it }?.eachCount()
            ?.map { WordTagCount(it.key, it.value) } ?: db.listWordTags(filter)
        if (tags.isEmpty()) {
            toast(getString(R.string.word_tag_empty))
            return
        }
        WordTagDialog.show(
            requireContext(), scopeLabel(), tags, tagFilter,
            onApply = { picked ->
                tagFilter.clear()
                tagFilter.addAll(picked)
                binding.list.scrollToPosition(0)
                refresh()
            },
            onDelete = if (cloudWords == null) ::deleteTags else null
        )
    }

    /** 删标签：只把标签从词条上摘掉，词条本身保留，所以删完直接重算列表 */
    private fun deleteTags(tags: Set<String>) {
        if (tags.isEmpty()) {
            toast(getString(R.string.word_tag_delete_none))
            return
        }
        var affected = 0
        tags.forEach { affected += db.deleteTag(it) }
        tagFilter.removeAll(tags)
        refresh()
        toast(getString(R.string.word_tag_delete_done, tags.size, affected))
    }

    // ---------------- 多选删除 ----------------

    private fun enterSelection(word: Word) {
        adapter.startSelection(word)
        titleBar.clearActions()
        titleBar.addTextAction(getString(R.string.word_select_all)) {
            adapter.toggleSelectAll()
        }
        titleBar.addTextAction(getString(R.string.word_select_delete)) {
            confirmDeleteSelected()
        }
        titleBar.addTextAction(getString(R.string.action_cancel)) {
            adapter.exitSelection()
        }
    }

    private fun onSelectionCount(count: Int) {
        if (count <= 0) {
            // 勾到一条不剩就退出多选，否则顶栏没有「取消」会被困住
            if (adapter.isSelecting) {
                adapter.exitSelection()
            } else {
                titleBar.clearActions()
                titleBar.setTitle(pageTitle)
            }
            return
        }
        titleBar.setTitle(getString(R.string.word_select_title, count))
    }

    private fun confirmDeleteSelected() {
        val ids = adapter.selectedIds.toList()
        if (ids.isEmpty()) {
            toast(getString(R.string.word_select_none))
            return
        }
        FbDialog.confirm(
            context = requireContext(),
            title = getString(R.string.word_delete_confirm_title),
            message = getString(R.string.word_delete_confirm_msg, ids.size),
            okText = getString(R.string.word_select_delete),
            cancelText = getString(R.string.action_cancel),
            destructive = true,
            onOk = {
                viewLifecycleOwner.lifecycleScope.launch {
                    try {
                        val n = withContext(Dispatchers.IO) { db.deleteWords(ids) }
                        if (_binding == null) return@launch
                        adapter.exitSelection()
                        refresh()
                        toast(getString(R.string.word_delete_done, n))
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        if (_binding == null) return@launch
                        FbDialog.alert(
                            context = requireContext(),
                            title = getString(R.string.word_delete_confirm_title),
                            message = e.message ?: "删除失败，请重试。",
                        )
                    }
                }
            },
        )
    }

    private fun scopeLabel(): String = when (filter) {
        WordCategory.IDIOM.code -> getString(R.string.word_filter_idiom)
        WordCategory.WORD.code -> getString(R.string.word_filter_word)
        else -> getString(R.string.word_filter_all)
    }

    override fun refresh() {
        // 词库可能是两千多条：两次查询（总数 + 列表）都放后台，回主线程再更新适配器与筛选条
        if (_binding == null) return
        refreshJob?.cancel()
        val filterSnapshot = filter
        val tagsSnapshot = tagFilter.toSet()
        val snapshot = cloudWords
        val querySnapshot = query
        refreshJob = viewLifecycleOwner.lifecycleScope.launch {
            val (total, words) = withContext(Dispatchers.IO) {
                if (snapshot != null) return@withContext snapshot.size to snapshot.filter { word ->
                    (filterSnapshot == null || word.category == filterSnapshot) &&
                        (tagsSnapshot.isEmpty() || Word.splitTags(word.tag).any { it in tagsSnapshot }) &&
                        (querySnapshot.isEmpty() || listOf(word.text, word.pinyin, word.meaning, word.example, word.source, word.tag)
                            .any { it.contains(querySnapshot, ignoreCase = true) })
                }
                val n = db.countWords()
                n to (if (n == 0) emptyList() else db.listWords(filterSnapshot, tagsSnapshot, querySnapshot))
            }
            if (_binding == null) return@launch
            adapter.submit(words)

            val noResult = total > 0 && words.isEmpty()
            binding.tvCount.text = when {
                total == 0 -> ""
                querySnapshot.isNotEmpty() -> getString(R.string.word_search_count_fmt, words.size)
                else -> getString(R.string.word_total_fmt, words.size)
            }
            binding.emptyBox.visibility = if (total == 0) View.VISIBLE else View.GONE
            binding.noResultBox.visibility = if (noResult) View.VISIBLE else View.GONE

            buildIndex(adapter.sectionPositions())
            applyChipStyles()
            buildTagChips()
        }
    }

    private fun applyChipStyles() {
        WordAdapter.applyChipStyle(binding.chipAll, filter == null)
        WordAdapter.applyChipStyle(binding.chipIdiom, filter == WordCategory.IDIOM.code)
        WordAdapter.applyChipStyle(binding.chipWord, filter == WordCategory.WORD.code)
        WordAdapter.applyChipStyle(binding.chipTag, tagFilter.isNotEmpty())
        binding.chipTag.text = if (tagFilter.isEmpty()) {
            getString(R.string.word_filter_tag)
        } else {
            getString(R.string.word_filter_tag_count, tagFilter.size)
        }
    }

    /** 已选标签单独一行：点一下就去掉这一个，不用再进弹窗翻找 */
    private fun buildTagChips() {
        val box = binding.tagChips
        box.removeAllViews()
        binding.tagBar.visibility = if (tagFilter.isEmpty()) View.GONE else View.VISIBLE
        if (tagFilter.isEmpty()) return

        val tagColor = ContextCompat.getColor(requireContext(), R.color.fb_type_tag_text)
        val tagBg = ContextCompat.getDrawable(requireContext(), R.drawable.bg_fb_tag)
        tagFilter.forEach { name ->
            val label = if (name.isEmpty()) getString(R.string.word_tag_untagged) else name
            val tv = TextView(requireContext()).apply {
                text = getString(R.string.word_tag_chip, label)
                textSize = 12f
                includeFontPadding = false
                setTextColor(tagColor)
                background = tagBg
                setPadding(dp(10), dp(5), dp(10), dp(5))
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { marginEnd = dp(6) }
                setOnClickListener {
                    tagFilter.remove(name)
                    binding.list.scrollToPosition(0)
                    refresh()
                }
            }
            box.addView(tv)
        }
    }

    /** 右侧 A-Z 索引条：只给有词的字母建条目，点一下滚到该组顶部 */
    private fun buildIndex(sections: Map<String, Int>) {
        val bar = binding.indexBar
        bar.removeAllViews()
        bar.visibility = if (sections.size <= 1) View.GONE else View.VISIBLE

        val size = (11 * resources.displayMetrics.density).toInt()
        val color = ContextCompat.getColor(requireContext(), R.color.fb_primary)
        sections.forEach { (letter, position) ->
            val tv = TextView(requireContext()).apply {
                text = letter
                textSize = 9f
                gravity = Gravity.CENTER
                includeFontPadding = false
                setTextColor(color)
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, size
                )
                setOnClickListener {
                    (binding.list.layoutManager as? LinearLayoutManager)
                        ?.scrollToPositionWithOffset(position, 0)
                }
            }
            bar.addView(tv)
        }
    }

    override fun onResume() {
        super.onResume()
        refresh()
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }
}
