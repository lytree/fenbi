package com.lytree.qbank.ui.review

import android.content.Intent
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.Toast
import androidx.activity.addCallback
import androidx.core.widget.doAfterTextChanged
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.databinding.FragmentReviewSettingsBinding
import com.lytree.qbank.databinding.ItemReviewQuestionBinding
import com.lytree.qbank.engine.SessionPreset
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.widget.FbDialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 复习设置：管理收藏题、复习偏好与本机复习状态。
 *
 * 入口在复习中心标题栏的齿轮。收藏列表支持按题干 / 知识点过滤、单条取消与一键清空；
 * 偏好与 Web 复习设置同口径（薄弱题是否包含部分正确）。
 */
class ReviewSettingsFragment : Fragment() {

    private var _binding: FragmentReviewSettingsBinding? = null
    private val binding get() = _binding!!
    private lateinit var db: QBankDb
    private var allFavorites: List<Question> = emptyList()

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentReviewSettingsBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        db = QBankDb.get(requireContext())
        binding.titleBar.usePageTitleStyle()
        binding.titleBar.setTitle("复习设置")
        binding.titleBar.showBack(true)
        val back = { parentFragmentManager.popBackStack() }
        binding.titleBar.onBack = back
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner) { back() }

        binding.etFavSearch.doAfterTextChanged { renderFavorites() }
        binding.btnClearFavorites.setOnClickListener { confirmClearFavorites() }
        binding.btnRebuild.setOnClickListener { confirmRebuild() }

        loadPreference()
        loadFavorites()
    }

    override fun onDestroyView() {
        _binding = null
        super.onDestroyView()
    }

    // ---------------------------------------------------------------- 收藏

    private fun loadFavorites() {
        viewLifecycleOwner.lifecycleScope.launch {
            val list = withContext(Dispatchers.IO) {
                db.getQuestionsInOrder(db.listFavoriteIds().sorted())
            }
            if (_binding == null) return@launch
            allFavorites = list
            renderFavorites()
        }
    }

    private fun renderFavorites() {
        if (_binding == null) return
        val query = binding.etFavSearch.text?.toString()?.trim().orEmpty()
        val list = if (query.isEmpty()) {
            allFavorites
        } else {
            allFavorites.filter {
                it.stem.contains(query, ignoreCase = true) ||
                    it.knowledge.contains(query, ignoreCase = true) ||
                    it.subject.contains(query, ignoreCase = true)
            }
        }

        binding.tvFavCount.text = "共 ${allFavorites.size} 题"
        binding.favList.removeAllViews()
        binding.tvFavEmpty.visibility = if (list.isEmpty()) View.VISIBLE else View.GONE
        binding.tvFavEmpty.text = if (allFavorites.isEmpty()) {
            "还没有收藏题目，可在答题页点星标收藏。"
        } else {
            "没有匹配的收藏题。"
        }
        binding.btnClearFavorites.visibility = if (allFavorites.isEmpty()) View.GONE else View.VISIBLE

        list.forEachIndexed { index, question ->
            val item = ItemReviewQuestionBinding.inflate(layoutInflater, binding.favList, false)
            item.tvStem.text = "${index + 1}. ${question.stem.take(120)}"
            item.tvMeta.text = buildList {
                if (question.subject.isNotBlank()) add(question.subject)
                if (question.knowledge.isNotBlank()) add(question.knowledge)
                add("收藏")
            }.joinToString(" · ")
            item.btnAction.text = "取消收藏"
            item.root.setOnClickListener { openQuestion(question) }
            item.btnAction.setOnClickListener { removeFavorite(question.id) }
            binding.favList.addView(item.root)
        }
    }

    private fun openQuestion(question: Question) {
        startActivity(Intent(requireContext(), ExamActivity::class.java).apply {
            putExtra(ExamActivity.EXTRA_QUESTION_IDS, longArrayOf(question.id))
            putExtra(ExamActivity.EXTRA_PAPER_NAME, "收藏题")
            putExtra(ExamActivity.EXTRA_SESSION_PRESET, SessionPreset.FAVORITE_REDO.code)
        })
    }

    private fun removeFavorite(questionId: Long) {
        viewLifecycleOwner.lifecycleScope.launch {
            withContext(Dispatchers.IO) { db.setFavorite(questionId, false) }
            if (_binding == null) return@launch
            toast("已取消收藏")
            loadFavorites()
        }
    }

    private fun confirmClearFavorites() {
        if (allFavorites.isEmpty()) return
        FbDialog.confirm(
            requireContext(),
            "清空全部 ${allFavorites.size} 道收藏题？",
            okText = "清空全部",
            onOk = {
                viewLifecycleOwner.lifecycleScope.launch {
                    val removed = withContext(Dispatchers.IO) { db.clearFavorites() }
                    if (_binding == null) return@launch
                    binding.etFavSearch.setText("")
                    toast("已清空 $removed 道收藏")
                    loadFavorites()
                }
            },
        )
    }

    // ---------------------------------------------------------------- 偏好 / 数据

    private fun loadPreference() {
        viewLifecycleOwner.lifecycleScope.launch {
            val include = withContext(Dispatchers.IO) {
                db.reviewPreference("includePartialWrong", "1") == "1"
            }
            if (_binding == null) return@launch
            binding.swPartial.setChecked(include)
            binding.swPartial.onCheckedChange = { checked ->
                viewLifecycleOwner.lifecycleScope.launch {
                    withContext(Dispatchers.IO) {
                        db.setReviewPreference("includePartialWrong", if (checked) "1" else "0")
                    }
                    if (_binding != null) {
                        toast(if (checked) "薄弱题将包含部分正确" else "薄弱题只保留答错")
                    }
                }
            }
        }
    }

    private fun confirmRebuild() {
        FbDialog.confirm(
            requireContext(),
            "按本机复习事件重建复习状态？\n\n到期、薄弱与已掌握会重新计算；作答记录和收藏不受影响。",
            okText = "重建",
            onOk = {
                viewLifecycleOwner.lifecycleScope.launch {
                    withContext(Dispatchers.IO) { db.rebuildReviewProjection() }
                    if (_binding == null) return@launch
                    toast("复习状态已重建")
                }
            },
        )
    }

    private fun toast(text: CharSequence) {
        if (_binding == null) return
        Toast.makeText(requireContext(), text, Toast.LENGTH_SHORT).show()
    }
}
