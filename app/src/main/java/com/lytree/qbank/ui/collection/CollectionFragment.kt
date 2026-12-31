package com.lytree.qbank.ui.collection

import android.content.Context
import android.content.Intent
import android.graphics.Typeface
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.core.widget.doAfterTextChanged
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.R
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.databinding.FragmentCollectionBinding
import com.lytree.qbank.databinding.ItemReviewQuestionBinding
import com.lytree.qbank.engine.SessionPreset
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.widget.FbDialog
import com.lytree.qbank.ui.Refreshable
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 错题本 / 收藏夹独立页。
 *
 * 与复习中心共用同一套题目卡与开练入口，但把两件事拆开：
 * - 作用域：全部题库 / 当前试卷（最后一次开考的试卷）；
 * - 掌握状态：错题可按「未掌握 / 已掌握」筛选，已掌握的题可以一键恢复。
 *
 * 斩题只改复习投影里的 mastered 标记，不删题目、不删作答记录。
 */
class CollectionFragment : Fragment(), Refreshable {

    private var _binding: FragmentCollectionBinding? = null
    private val binding get() = _binding!!
    private lateinit var db: QBankDb

    private var mode = "wrong"
    private var scope = "all"
    private var mastery = "active"
    private var current: List<Question> = emptyList()
    private val selected = mutableSetOf<Long>()
    private var page = 0
    private var loadVersion = 0
    private val types = com.lytree.qbank.data.model.QuestionType.entries
    private var firstResume = true

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentCollectionBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        db = QBankDb.get(requireContext())
        mode = arguments?.getString(ARG_MODE)?.takeIf { it == "favorite" } ?: "wrong"

        binding.titleBar.usePageTitleStyle()
        binding.titleBar.setTitle(if (mode == "favorite") "收藏夹" else "错题本")

        binding.tabWrong.setOnClickListener { switchMode("wrong") }
        binding.tabFavorite.setOnClickListener { switchMode("favorite") }
        binding.chipAll.setOnClickListener { switchScope("all") }
        binding.chipPaper.setOnClickListener { switchScope("paper") }
        binding.chipActive.setOnClickListener { switchMastery("active") }
        binding.chipMastered.setOnClickListener { switchMastery("mastered") }
        binding.btnStart.setOnClickListener { startSelected() }
        binding.query.doAfterTextChanged { page = 0; selected.clear(); renderFiltered() }
        binding.questionType.adapter = android.widget.ArrayAdapter(requireContext(),
            android.R.layout.simple_spinner_dropdown_item, listOf("全部题型") + types.map { it.label })
        binding.questionType.onItemSelectedListener = object : android.widget.AdapterView.OnItemSelectedListener {
            override fun onNothingSelected(parent: android.widget.AdapterView<*>?) = Unit
            override fun onItemSelected(parent: android.widget.AdapterView<*>?, view: View?, position: Int, id: Long) {
                page = 0
                selected.clear()
                renderFiltered()
            }
        }

        switchMode(mode)
    }

    override fun onResume() {
        super.onResume()
        // 首帧由 onViewCreated 加载；之后从答题页回来时刷新斩题、收藏与作答变化。
        if (firstResume) {
            firstResume = false
            return
        }
        if (_binding != null) load()
    }

    override fun onDestroyView() {
        _binding = null
        super.onDestroyView()
    }

    override fun refresh() {
        if (_binding != null) load()
    }

    private fun switchMode(next: String) {
        if (mode != next) selected.clear()
        mode = next
        load()
    }

    private fun switchScope(next: String) {
        if (next == "paper" && lastPaperId() <= 0L) {
            toast("还没有开考记录，先做一套卷再来按当前试卷筛选。")
            return
        }
        scope = next
        load()
    }

    private fun switchMastery(next: String) {
        mastery = next
        load()
    }

    private fun lastPaperId(): Long =
        requireContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getLong(KEY_LAST_PAPER, 0L)

    private fun load() {
        val version = ++loadVersion
        binding.btnStart.isEnabled = false
        val targetMode = mode
        val targetScope = scope
        val targetMastery = mastery
        viewLifecycleOwner.lifecycleScope.launch {
            val data = withContext(Dispatchers.IO) {
                val includePartial = db.reviewPreference("includePartialWrong", "1") == "1"
                val wrongActive = db.wrongQuestionIds(includePartial)
                val wrongMastered = db.masteredQuestionIds()
                val favorites = db.listFavoriteIds().toList()

                val paperIds = if (targetScope == "paper") {
                    lastPaperId().takeIf { it > 0L }
                        ?.let { db.getPaper(it)?.questions?.map { q -> q.id }?.toSet() }
                } else {
                    null
                }
                fun scopeFilter(ids: List<Long>): List<Long> =
                    if (paperIds == null) ids else ids.filter { it in paperIds }

                val wrongAll = (wrongActive + wrongMastered).distinct()
                val counts = mapOf(
                    "wrong" to scopeFilter(wrongAll).size,
                    "favorite" to scopeFilter(favorites).size,
                    "active" to scopeFilter(wrongActive).size,
                    "mastered" to scopeFilter(wrongMastered).size,
                )
                val ids = when (targetMode) {
                    "favorite" -> scopeFilter(favorites)
                    else -> when (targetMastery) {
                        "mastered" -> scopeFilter(wrongMastered)
                        "all" -> scopeFilter(wrongAll)
                        else -> scopeFilter(wrongActive)
                    }
                }
                db.getQuestionsInOrder(ids) to counts
            }
            if (_binding == null || loadVersion != version) return@launch
            binding.btnStart.isEnabled = true
            val (questions, counts) = data
            selected.retainAll(questions.map { it.id }.toSet())
            current = questions
            renderChips(counts)
            renderFiltered()
        }
    }

    private fun renderChips(counts: Map<String, Int>) {
        binding.tabWrong.text = "错题 ${counts["wrong"] ?: 0}"
        binding.tabFavorite.text = "收藏 ${counts["favorite"] ?: 0}"
        binding.chipAll.text = "全部题库"
        binding.chipPaper.text = "当前试卷"
        binding.chipActive.text = "未掌握 ${counts["active"] ?: 0}"
        binding.chipMastered.text = "已掌握 ${counts["mastered"] ?: 0}"

        styleChip(binding.tabWrong, mode == "wrong")
        styleChip(binding.tabFavorite, mode == "favorite")
        styleChip(binding.chipAll, scope == "all")
        styleChip(binding.chipPaper, scope == "paper")
        val showMastery = mode == "wrong"
        binding.chipActive.visibility = if (showMastery) View.VISIBLE else View.GONE
        binding.chipMastered.visibility = if (showMastery) View.VISIBLE else View.GONE
        styleChip(binding.chipActive, mastery == "active")
        styleChip(binding.chipMastered, mastery == "mastered")
    }

    private fun styleChip(view: TextView, active: Boolean) {
        view.setBackgroundResource(
            if (active) R.drawable.bg_fb_chip_selected else R.drawable.bg_fb_chip
        )
        view.setTextColor(
            ContextCompat.getColor(
                requireContext(),
                if (active) R.color.fb_text_on_primary else R.color.fb_text_secondary,
            )
        )
        view.setTypeface(null, if (active) Typeface.BOLD else Typeface.NORMAL)
    }

    private fun filtered(): List<Question> {
        val query = binding.query.text.toString().trim()
        val type = types.getOrNull(binding.questionType.selectedItemPosition - 1)
        return current.filter { (type == null || it.type == type) &&
            (query.isEmpty() || it.stem.contains(query, true) || it.knowledge.contains(query, true)) }
    }

    private fun updateStart(count: Int) {
        binding.btnStart.text = if (selected.isEmpty()) "全部重练（$count）" else "重练所选（${selected.size}）"
        binding.btnStart.visibility = if (selected.isEmpty() && count == 0) View.GONE else View.VISIBLE
    }

    private fun renderFiltered() {
        val questions = filtered()
        binding.listContainer.removeAllViews()
        binding.resultsScroll.scrollTo(0, 0)
        updateStart(questions.size)
        if (questions.isEmpty()) {
            binding.tvEmpty.visibility = View.VISIBLE
            binding.tvEmpty.text = when {
                current.isNotEmpty() -> "没有匹配的题目，请调整筛选条件。"
                mode == "favorite" -> "还没有收藏题目，可在答题页点收藏。"
                mastery == "mastered" -> "还没有已掌握的错题。"
                scope == "paper" -> "当前试卷没有错题。"
                else -> "没有需要重练的错题。"
            }
            return
        }
        binding.tvEmpty.visibility = View.GONE
        val last = questions.lastIndex / 6
        page = page.coerceIn(0, last)
        questions.drop(page * 6).take(6).forEachIndexed { offset, q ->
            val index = page * 6 + offset
            val item = ItemReviewQuestionBinding.inflate(layoutInflater, binding.listContainer, false)
            item.selectQuestion.visibility = View.VISIBLE
            item.selectQuestion.contentDescription = "选择第 ${index + 1} 题重练"
            item.selectQuestion.isChecked = q.id in selected
            item.selectQuestion.setOnCheckedChangeListener { _, checked ->
                if (checked) selected.add(q.id) else selected.remove(q.id)
                updateStart(questions.size)
            }
            item.tvStem.text = "${index + 1}. ${q.stem.take(120)}"
            item.tvMeta.text = buildList {
                if (q.subject.isNotBlank()) add(q.subject)
                if (q.knowledge.isNotBlank()) add(q.knowledge)
                add(
                    when {
                        mode == "favorite" -> "收藏"
                        mastery == "mastered" -> "已掌握"
                        else -> "错题"
                    }
                )
            }.joinToString(" · ")
            item.root.setOnClickListener { startQuestions(listOf(q), "单题复习") }
            when {
                mode == "favorite" -> {
                    item.btnAction.text = "取消收藏"
                    item.btnAction.setOnClickListener { removeFavorite(q.id) }
                }
                mastery == "mastered" -> {
                    item.btnAction.text = "恢复练习"
                    item.btnAction.setOnClickListener { setMastered(q.id, false) }
                }
                else -> {
                    item.btnAction.text = "斩题"
                    item.btnAction.setOnClickListener { confirmSlash(q) }
                }
            }
            binding.listContainer.addView(item.root)
        }
        if (last > 0) {
            val bar = android.widget.LinearLayout(requireContext()).apply { gravity = android.view.Gravity.CENTER }
            fun move(label: String, delta: Int) = android.widget.Button(requireContext()).apply {
                text = label
                isEnabled = page + delta in 0..last
                setOnClickListener { page += delta; renderFiltered() }
            }
            bar.addView(move("上一页", -1))
            bar.addView(TextView(requireContext()).apply { text = "  ${page + 1} / ${last + 1}  " })
            bar.addView(move("下一页", 1))
            binding.listContainer.addView(bar)
        }
    }

    private fun confirmSlash(q: Question) {
        FbDialog.confirm(
            requireContext(),
            "把这道题移出练习池？题目、历史作答和收藏都会保留，可在「已掌握」里恢复。",
            okText = "斩题",
            onOk = { setMastered(q.id, true) },
        )
    }

    private fun setMastered(questionId: Long, mastered: Boolean) {
        viewLifecycleOwner.lifecycleScope.launch {
            val ok = withContext(Dispatchers.IO) { db.setQuestionMastered(questionId, mastered) }
            if (_binding == null) return@launch
            toast(if (!ok) "找不到题目，操作失败" else if (mastered) "已斩题" else "已恢复练习")
            if (ok) load()
        }
    }

    private fun removeFavorite(questionId: Long) {
        viewLifecycleOwner.lifecycleScope.launch {
            withContext(Dispatchers.IO) { db.setFavorite(questionId, false) }
            if (_binding == null) return@launch
            toast("已取消收藏")
            load()
        }
    }

    private fun startSelected() {
        if (current.isEmpty()) return
        val rows = if (selected.isEmpty()) filtered() else current.filter { it.id in selected }
        startQuestions(rows, if (mode == "favorite") "收藏重练" else "错题重练")
    }

    private fun startQuestions(questions: List<Question>, title: String) {
        if (questions.isEmpty()) return
        startActivity(Intent(requireContext(), ExamActivity::class.java).apply {
            putExtra(ExamActivity.EXTRA_QUESTION_IDS, questions.map { it.id }.toLongArray())
            putExtra(ExamActivity.EXTRA_PAPER_NAME, title)
            putExtra(
                ExamActivity.EXTRA_SESSION_PRESET,
                if (mode == "favorite") SessionPreset.FAVORITE_REDO.code else SessionPreset.WRONG_REDO.code,
            )
        })
    }

    private fun toast(text: CharSequence) {
        Toast.makeText(requireContext(), text, Toast.LENGTH_SHORT).show()
    }

    companion object {
        private const val ARG_MODE = "mode"
        private const val PREFS = "exam_prefs"
        private const val KEY_LAST_PAPER = "last_paper_id"

        fun newInstance(mode: String): CollectionFragment = CollectionFragment().apply {
            arguments = Bundle().apply { putString(ARG_MODE, mode) }
        }
    }
}
