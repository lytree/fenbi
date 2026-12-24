package com.lytree.qbank.ui.search

import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import com.lytree.qbank.R
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.db.QuestionSearchQuery
import com.lytree.qbank.databinding.ActivityQuestionSearchBinding
import com.lytree.qbank.engine.SessionPreset
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.exam.StartExamDialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 全库题目检索：关键词 + 题型 / 难度 / 缺项筛选，勾选后直接开一场自选题集。
 *
 * 查询走 [QBankDb.searchQuestions]（同一道题只出现一次，取它最近所在的那份卷），
 * 结果默认全选；点「开始考试」按列表顺序把选中题 id 交给答题页，按考试模板判分。
 */
class QuestionSearchActivity : AppCompatActivity() {

    private lateinit var binding: ActivityQuestionSearchBinding
    private lateinit var db: QBankDb
    private lateinit var adapter: QuestionSearchAdapter

    /** 收藏状态：每次检索重读一次，行内星标据此显示 */
    private val favorites = HashSet<Long>()

    private var typeFilter: String? = null
    private var difficultyFilter: Int? = null
    private var missingFilter: String? = null

    private val typeChips = ArrayList<Pair<String?, TextView>>()
    private val difficultyChips = ArrayList<Pair<Int?, TextView>>()
    private val missingChips = ArrayList<Pair<String?, TextView>>()

    private val handler = Handler(Looper.getMainLooper())
    private var searchJob: Job? = null
    private var selectAllAction: TextView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityQuestionSearchBinding.inflate(layoutInflater)
        setContentView(binding.root)
        db = QBankDb.get(this)

        binding.titleBar.setTitle("题目检索")
        selectAllAction = binding.titleBar.addTextAction("取消全选") { adapter.toggleAll() }

        adapter = QuestionSearchAdapter(
            favorites = { favorites },
            onSelectionChanged = {
                updateActionText()
                updateStartButton()
            },
        )
        binding.list.layoutManager = LinearLayoutManager(this)
        binding.list.adapter = adapter

        buildChips()

        binding.etQuery.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_SEARCH) {
                scheduleSearch(immediate = true)
                true
            } else {
                false
            }
        }
        // 输入防抖：每敲一个字都查一次会把大题库拖慢
        binding.etQuery.addTextChangedListener(
            object : android.text.TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                override fun afterTextChanged(s: android.text.Editable?) = scheduleSearch()
            }
        )

        binding.btnStart.setOnClickListener { startPractice() }

        scheduleSearch(immediate = true)
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    // ---------------------------------------------------------------- 筛选 chip

    private fun buildChips() {
        listOf<Pair<String?, String>>(
            null to "全部",
            "single" to "单选",
            "multi" to "多选",
            "judge" to "判断",
            "fill" to "填空",
            "subjective" to "主观",
        ).forEach { (value, label) ->
            val chip = makeChip(label) {
                typeFilter = value
                syncChips()
                scheduleSearch(immediate = true)
            }
            binding.typeRow.addView(chip)
            typeChips += value to chip
        }

        listOf<Pair<Int?, String>>(
            null to "全部",
            1 to "易",
            2 to "中",
            3 to "难",
        ).forEach { (value, label) ->
            val chip = makeChip(label) {
                difficultyFilter = value
                syncChips()
                scheduleSearch(immediate = true)
            }
            binding.difficultyRow.addView(chip)
            difficultyChips += value to chip
        }

        listOf<Pair<String?, String>>(
            null to "全部",
            "answer" to "缺答案",
            "analysis" to "缺解析",
        ).forEach { (value, label) ->
            val chip = makeChip(label) {
                missingFilter = value
                syncChips()
                scheduleSearch(immediate = true)
            }
            binding.missingRow.addView(chip)
            missingChips += value to chip
        }
        syncChips()
    }

    /** 44dp 高的胶囊 chip：触屏点得到，视觉与复习中心的分档页签一致 */
    private fun makeChip(label: String, onClick: () -> Unit): TextView = TextView(this).apply {
        text = label
        gravity = Gravity.CENTER
        includeFontPadding = false
        setTextSize(TypedValue.COMPLEX_UNIT_PX, resources.getDimension(R.dimen.fb_text_body_sm))
        setPadding(dp(12), 0, dp(12), 0)
        minWidth = dp(44)
        minHeight = dp(44)
        layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, dp(44)
        ).apply { marginEnd = dp(8) }
        isClickable = true
        isFocusable = true
        setOnClickListener { onClick() }
    }

    private fun syncChips() {
        typeChips.forEach { (value, chip) -> styleChip(chip, value == typeFilter) }
        difficultyChips.forEach { (value, chip) -> styleChip(chip, value == difficultyFilter) }
        missingChips.forEach { (value, chip) -> styleChip(chip, value == missingFilter) }
    }

    private fun styleChip(chip: TextView, on: Boolean) {
        chip.setBackgroundResource(
            if (on) R.drawable.bg_fb_chip_selected else R.drawable.bg_fb_chip
        )
        chip.setTextColor(
            ContextCompat.getColor(
                this,
                if (on) R.color.fb_text_on_primary else R.color.fb_text_secondary
            )
        )
    }

    // ---------------------------------------------------------------- 查询

    private fun scheduleSearch(immediate: Boolean = false) {
        handler.removeCallbacksAndMessages(null)
        if (immediate) {
            runSearch()
        } else {
            handler.postDelayed({ runSearch() }, SEARCH_DEBOUNCE_MS)
        }
    }

    private fun runSearch() {
        val query = QuestionSearchQuery(
            text = binding.etQuery.text?.toString().orEmpty(),
            type = typeFilter,
            difficulty = difficultyFilter,
            missing = missingFilter,
            limit = SEARCH_LIMIT,
        )
        searchJob?.cancel()
        searchJob = lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) {
                db.listFavoriteIds() to db.searchQuestions(query)
            }
            if (isFinishing || isDestroyed) return@launch
            favorites.clear()
            favorites.addAll(result.first)
            val hits = result.second
            adapter.submit(hits)
            binding.tvEmpty.visibility = if (hits.isEmpty()) View.VISIBLE else View.GONE
        }
    }

    // ---------------------------------------------------------------- 开练

    private fun updateActionText() {
        val all = adapter.itemCount > 0 && adapter.selectedCount() == adapter.itemCount
        selectAllAction?.text = if (all) "取消全选" else "全选"
    }

    private fun updateStartButton() {
        val count = adapter.selectedCount()
        binding.btnStart.text = "开始考试（$count 题）"
        binding.btnStart.isEnabled = count > 0
    }

    private fun startPractice() {
        val ids = adapter.selectedIds()
        if (ids.isEmpty()) return
        StartExamDialog.show(this, "检索勾选", ids.size) { result ->
            startActivity(
                Intent(this, ExamActivity::class.java).apply {
                    putExtra(ExamActivity.EXTRA_QUESTION_IDS, ids.toLongArray())
                    putExtra(ExamActivity.EXTRA_PAPER_NAME, "题目检索")
                    // 开考弹窗选的模式：练习走正计时、即时判分；考试走倒计时、交卷后判分
                    putExtra(
                        ExamActivity.EXTRA_SESSION_PRESET,
                        if (result.practice) {
                            SessionPreset.PAPER_PRACTICE.code
                        } else {
                            SessionPreset.PAPER_EXAM.code
                        },
                    )
                    putExtra(ExamActivity.EXTRA_NEW_SESSION, true)
                    putExtra(ExamActivity.EXTRA_COUNT, result.options.count)
                    putExtra(ExamActivity.EXTRA_UNANSWERED_ONLY, result.options.unansweredOnly)
                    putExtra(
                        ExamActivity.EXTRA_ORDER,
                        if (result.options.randomOrder) "random" else "paper",
                    )
                }
            )
        }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private companion object {
        const val SEARCH_DEBOUNCE_MS = 250L
        /** 单次最多展示的题目数：检索用于挑题开练，再多也没人一行行看 */
        const val SEARCH_LIMIT = 200
    }
}
