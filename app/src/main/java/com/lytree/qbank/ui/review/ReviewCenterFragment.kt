package com.lytree.qbank.ui.review

import android.content.Intent
import android.graphics.Typeface
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.R
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.databinding.FragmentReviewCenterBinding
import com.lytree.qbank.databinding.ItemReviewQuestionBinding
import com.lytree.qbank.engine.SessionPreset
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.Refreshable
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

/**
 * 复习中心：到期 / 薄弱 / 收藏 / 已掌握 / 不再复习。
 *
 * 只做本地投影查询与入口，不发送通知、不做每日任务；空状态只说明事实。
 * 开考时把当前列表固化进会话，之后的新结果不会增减当次题集。
 *
 * 版式与 Web「复习」页一致：标题栏 + 说明 + 五档胶囊页签 + 主按钮 + 题目卡；
 * 标题栏右侧的齿轮进入「复习设置」，集中管理收藏题与复习偏好。
 */
class ReviewCenterFragment : Fragment(), Refreshable {

    private var _binding: FragmentReviewCenterBinding? = null
    private val binding get() = _binding!!
    private lateinit var db: QBankDb
    private var mode = "due"
    private var current: List<Question> = emptyList()
    private val tabButtons = LinkedHashMap<String, TextView>()

    private val modeLabels = linkedMapOf(
        "due" to "到期",
        "weak" to "薄弱",
        "favorite" to "收藏",
        "mastered" to "已掌握",
        "suspended" to "不再复习",
    )

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentReviewCenterBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        db = QBankDb.get(requireContext())
        binding.titleBar.usePageTitleStyle()
        binding.titleBar.setTitle("复习中心")
        binding.titleBar.addIconAction(R.drawable.ic_fb_settings, "复习设置") { openSettings() }

        tabButtons["due"] = binding.tabDue
        tabButtons["weak"] = binding.tabWeak
        tabButtons["favorite"] = binding.tabFavorite
        tabButtons["mastered"] = binding.tabMastered
        tabButtons["suspended"] = binding.tabSuspended
        tabButtons.forEach { (key, button) ->
            button.setOnClickListener { switchMode(key) }
        }

        binding.btnStart.setOnClickListener { startSelected() }
        switchMode(arguments?.getString(ARG_MODE)?.takeIf { it in modeLabels.keys } ?: "due")
    }

    companion object {
        private const val ARG_MODE = "initial_mode"

        fun newInstance(mode: String): ReviewCenterFragment = ReviewCenterFragment().apply {
            arguments = Bundle().apply { putString(ARG_MODE, mode) }
        }
    }

    override fun onDestroyView() {
        _binding = null
        super.onDestroyView()
    }

    override fun refresh() {
        if (_binding != null) load()
    }

    private fun switchMode(next: String) {
        mode = next
        val activeColor = ContextCompat.getColor(requireContext(), R.color.fb_text_on_primary)
        val normalColor = ContextCompat.getColor(requireContext(), R.color.fb_text_secondary)
        tabButtons.forEach { (key, button) ->
            val active = key == mode
            button.setBackgroundResource(
                if (active) R.drawable.bg_fb_chip_selected else R.drawable.bg_fb_chip,
            )
            button.setTextColor(if (active) activeColor else normalColor)
            button.setTypeface(null, if (active) Typeface.BOLD else Typeface.NORMAL)
        }
        binding.btnStart.visibility =
            if (mode == "due" || mode == "weak" || mode == "favorite") View.VISIBLE else View.GONE
        load()
    }

    private fun load() {
        val target = mode
        viewLifecycleOwner.lifecycleScope.launch {
            val rows = withContext(Dispatchers.IO) {
                val includePartial = db.reviewPreference("includePartialWrong", "1") == "1"
                val ids = when (target) {
                    "favorite" -> db.listFavoriteIds().toList()
                    "weak" -> db.wrongQuestionIds(includePartial)
                    else -> db.reviewQuestionIds(target)
                }
                val counts = modeLabels.keys.associateWith {
                    when (it) {
                        "favorite" -> db.listFavoriteIds().size
                        "weak" -> db.wrongQuestionIds(includePartial).size
                        else -> db.reviewQuestionIds(it).size
                    }
                }
                db.getQuestionsInOrder(ids) to counts
            }
            if (_binding == null) return@launch
            val (questions, counts) = rows
            current = questions
            updateTabs(counts)
            render(questions)
        }
    }

    private fun updateTabs(counts: Map<String, Int>) {
        tabButtons.forEach { (key, button) ->
            button.text = "${modeLabels[key]} ${counts[key] ?: 0}"
        }
    }

    private fun render(questions: List<Question>) {
        binding.listContainer.removeAllViews()
        if (questions.isEmpty()) {
            binding.tvEmpty.visibility = View.VISIBLE
            binding.tvEmpty.text = when (mode) {
                "due" -> "今天没有到期题目。"
                "weak" -> "没有需要重练的错题。"
                "favorite" -> "还没有收藏题目，可在答题页点收藏。"
                "mastered" -> "还没有标记为已掌握的题。"
                else -> "没有暂停复习的题。"
            }
            return
        }
        binding.tvEmpty.visibility = View.GONE
        questions.forEachIndexed { index, q ->
            val item = ItemReviewQuestionBinding.inflate(layoutInflater, binding.listContainer, false)
            item.tvStem.text = "${index + 1}. ${q.stem.take(120)}"
            item.tvMeta.text = buildList {
                if (q.subject.isNotBlank()) add(q.subject)
                if (q.knowledge.isNotBlank()) add(q.knowledge)
                add(
                    when (mode) {
                        "suspended" -> "已暂停复习"
                        "favorite" -> "收藏"
                        else -> "复习中"
                    },
                )
            }.joinToString(" · ")
            item.root.setOnClickListener { startQuestions(listOf(q), "单题复习") }
            when (mode) {
                "favorite" -> {
                    item.btnAction.text = "取消收藏"
                    item.btnAction.setOnClickListener { removeFavorite(q.id) }
                }
                "mastered" -> {
                    item.btnAction.text = "重新加入复习"
                    item.btnAction.visibility = View.VISIBLE
                    item.btnAction.setOnClickListener { restartMastered(q.id) }
                }
                "suspended" -> {
                    item.btnAction.text = "恢复复习"
                    item.btnAction.setOnClickListener { toggleReview(q.id) }
                }
                else -> {
                    item.btnAction.text = "不再复习"
                    item.btnAction.setOnClickListener { toggleReview(q.id) }
                }
            }
            binding.listContainer.addView(item.root)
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

    private fun toggleReview(questionId: Long) {
        viewLifecycleOwner.lifecycleScope.launch {
            withContext(Dispatchers.IO) {
                val recordId = db.latestReviewSource(questionId) ?: return@withContext
                val action = if (mode == "suspended") "resume" else "suspend"
                db.applyManualReview(recordId, questionId, action, "ui:" + UUID.randomUUID())
            }
            if (_binding == null) return@launch
            load()
        }
    }

    /** 先解除 mastered，再标记模糊：明天重新进入到期队列；不能用 fuzzy 单独覆盖 box=5。 */
    private fun restartMastered(questionId: Long) {
        viewLifecycleOwner.lifecycleScope.launch {
            val changed = withContext(Dispatchers.IO) {
                val recordId = db.latestReviewSource(questionId) ?: return@withContext false
                val key = UUID.randomUUID().toString()
                db.applyManualReview(recordId, questionId, "resume", "$key:resume") &&
                    db.applyManualReview(recordId, questionId, "manual_fuzzy", "$key:fuzzy")
            }
            if (_binding == null) return@launch
            toast(if (changed) "已重新加入复习，明天到期" else "找不到原作答记录，暂时无法恢复")
            if (changed) load()
        }
    }

    private fun startSelected() {
        if (current.isEmpty()) return
        startQuestions(
            current,
            when (mode) {
                "due" -> "到期复习"
                "favorite" -> "收藏重练"
                else -> "错题重练"
            },
        )
    }

    private fun startQuestions(questions: List<Question>, title: String) {
        if (questions.isEmpty()) return
        val preset = when (mode) {
            "due" -> SessionPreset.REVIEW_DUE
            "favorite" -> SessionPreset.FAVORITE_REDO
            else -> SessionPreset.WRONG_REDO
        }
        startActivity(Intent(requireContext(), ExamActivity::class.java).apply {
            putExtra(ExamActivity.EXTRA_QUESTION_IDS, questions.map { it.id }.toLongArray())
            putExtra(ExamActivity.EXTRA_PAPER_NAME, title)
            putExtra(ExamActivity.EXTRA_SESSION_PRESET, preset.code)
        })
    }

    private fun openSettings() {
        parentFragmentManager.beginTransaction()
            .replace(R.id.container, ReviewSettingsFragment())
            .addToBackStack(null)
            .commit()
    }

    private fun toast(text: CharSequence) {
        if (_binding == null) return
        Toast.makeText(requireContext(), text, Toast.LENGTH_SHORT).show()
    }
}
