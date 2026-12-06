package com.lytree.qbank.ui.review

import android.content.Intent
import android.graphics.Typeface
import android.os.Bundle
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.R
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.engine.SessionPreset
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.Refreshable
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

/**
 * 复习中心：到期 / 薄弱 / 已掌握 / 不再复习。
 *
 * 只做本地投影查询与入口，不发送通知、不做每日任务；空状态只说明事实。
 * 开考时把当前列表固化进会话，之后的新结果不会增减当次题集。
 */
class ReviewCenterFragment : Fragment(), Refreshable {

    private lateinit var db: QBankDb
    private lateinit var root: LinearLayout
    private lateinit var tabs: LinearLayout
    private lateinit var startButton: Button
    private lateinit var partialFilter: Button
    private lateinit var list: LinearLayout
    private var mode = "due"
    private var current: List<Question> = emptyList()
    private val tabButtons = LinkedHashMap<String, Button>()

    private val modeLabels = linkedMapOf(
        "due" to "到期复习",
        "weak" to "薄弱错题",
        "favorite" to "收藏题",
        "mastered" to "已掌握",
        "suspended" to "不再复习",
    )

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        db = QBankDb(requireContext())
        val ctx = requireContext()
        root = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(20), dp(20), dp(20))
            setBackgroundColor(ContextCompat.getColor(ctx, R.color.fb_page_bg))
        }
        root.addView(TextView(ctx).apply {
            text = "复习中心"
            textSize = 24f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ContextCompat.getColor(ctx, R.color.fb_text_primary))
        })
        root.addView(TextView(ctx).apply {
            text = "按固定阶梯安排到期题；未作答、待评和背题不会进入复习。"
            textSize = 13f
            setPadding(0, dp(6), 0, dp(14))
            setTextColor(ContextCompat.getColor(ctx, R.color.fb_text_secondary))
        })
        tabs = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.START
        }
        modeLabels.forEach { (key, label) ->
            val b = Button(ctx).apply {
                text = label
                isAllCaps = false
                minHeight = dp(44)
                setOnClickListener { switchMode(key) }
            }
            tabButtons[key] = b
            tabs.addView(b, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        }
        root.addView(tabs)

        partialFilter = Button(ctx).apply {
            isAllCaps = false
            minHeight = dp(44)
            setOnClickListener {
                val next = if (db.reviewPreference("includePartialWrong", "1") == "1") "0" else "1"
                db.setReviewPreference("includePartialWrong", next)
                load()
            }
        }
        root.addView(partialFilter)

        startButton = Button(ctx).apply {
            text = "开始复习"
            isAllCaps = false
            minHeight = dp(48)
            setOnClickListener { startSelected() }
        }
        root.addView(startButton, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(12) })

        val scroll = ScrollView(ctx)
        list = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(12), 0, dp(24))
        }
        scroll.addView(list)
        root.addView(scroll, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f,
        ))
        switchMode("due")
        return root
    }

    override fun onDestroyView() {
        db.close()
        super.onDestroyView()
    }

    override fun refresh() {
        if (view != null) load()
    }

    private fun switchMode(next: String) {
        mode = next
        tabButtons.forEach { (key, button) ->
            val active = key == mode
            button.alpha = if (active) 1f else 0.55f
            button.setTypeface(null, if (active) Typeface.BOLD else Typeface.NORMAL)
        }
        startButton.visibility = if (mode == "due" || mode == "weak" || mode == "favorite") View.VISIBLE else View.GONE
        partialFilter.visibility = if (mode == "weak") View.VISIBLE else View.GONE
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
                val questions = db.getQuestionsInOrder(ids)
                Triple(questions, counts, includePartial)
            }
            if (!isAdded || view == null) return@launch
            val (questions, counts, includePartial) = rows
            current = questions
            partialFilter.text = "包含部分正确：${if (includePartial) "开" else "关"}"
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
        val ctx = requireContext()
        list.removeAllViews()
        if (questions.isEmpty()) {
            list.addView(TextView(ctx).apply {
                text = when (mode) {
                    "due" -> "今天没有到期题目。"
                    "weak" -> "没有需要重练的错题。"
                    "favorite" -> "还没有收藏题目，可在答题页点收藏。"
                    "mastered" -> "还没有标记为已掌握的题。"
                    else -> "没有暂停复习的题。"
                }
                textSize = 15f
                gravity = Gravity.CENTER
                setPadding(0, dp(40), 0, dp(40))
                setTextColor(ContextCompat.getColor(ctx, R.color.fb_text_secondary))
            })
            return
        }
        questions.forEachIndexed { index, q ->
            val card = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(14), dp(12), dp(14), dp(12))
                setBackgroundColor(ContextCompat.getColor(ctx, R.color.fb_card_bg))
                setOnClickListener {
                    startQuestions(listOf(q), "单题复习")
                }
            }
            card.addView(TextView(ctx).apply {
                text = "${index + 1}. ${q.stem.take(120)}"
                textSize = 15f
                setTextColor(ContextCompat.getColor(ctx, R.color.fb_text_primary))
            })
            val meta = buildList {
                if (q.subject.isNotBlank()) add(q.subject)
                if (q.knowledge.isNotBlank()) add(q.knowledge)
                add(if (mode == "suspended") "已暂停" else "复习中")
            }.joinToString(" · ")
            card.addView(TextView(ctx).apply {
                text = meta
                textSize = 12f
                setPadding(0, dp(4), 0, dp(6))
                setTextColor(ContextCompat.getColor(ctx, R.color.fb_text_secondary))
            })
            if (mode != "favorite") {
                card.addView(Button(ctx).apply {
                    text = if (mode == "suspended") "恢复复习" else "不再复习"
                    isAllCaps = false
                    minHeight = dp(44)
                    setOnClickListener { toggleReview(q.id) }
                })
            }
            list.addView(card, LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { bottomMargin = dp(10) })
        }
    }

    private fun toggleReview(questionId: Long) {
        viewLifecycleOwner.lifecycleScope.launch {
            withContext(Dispatchers.IO) {
                val recordId = db.latestReviewSource(questionId) ?: return@withContext
                val action = if (mode == "suspended") "resume" else "suspend"
                db.applyManualReview(recordId, questionId, action, "ui:" + UUID.randomUUID())
            }
            load()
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

    private fun dp(value: Int): Int =
        (value * resources.displayMetrics.density + 0.5f).toInt()
}
