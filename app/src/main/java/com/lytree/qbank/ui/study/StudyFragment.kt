package com.lytree.qbank.ui.study

import android.content.Intent
import android.graphics.Typeface
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.lytree.qbank.R
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.db.StudyOverview
import com.lytree.qbank.data.export.AttemptPackageExport
import com.lytree.qbank.data.export.AttemptPackageSaver
import com.lytree.qbank.data.export.RecordExport
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.databinding.FragmentStudyBinding
import com.lytree.qbank.engine.SessionPreset
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.widget.FbDialog
import com.lytree.qbank.ui.Refreshable
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.record.RecordAdapter
import com.lytree.qbank.ui.record.RecordLauncher
import com.lytree.qbank.ui.review.ReviewSettingsFragment
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID

/**
 * 学习中心：「记录」Tab 的首页，把原来分开的「记录 / 复习」两页并成一页。
 *
 * 版式：标题栏（「学习记录 / 复习偏好」文字入口）+ 学习概览 + 主按钮
 * + 「复习任务 / 练习记录 / 待评」分段控件 + 一个 RecyclerView。列表按当前分栏换适配器：
 * - 复习任务：到期 / 薄弱 / 收藏 / 已掌握 / 不再复习五档，主按钮一键开当前档位；
 * - 练习记录：只放今天开始的场次，按试卷筛选、分页加载，点开看报告或续做；
 * - 待评：跨天的任务队列，确认主观题评分后从这里消掉。
 *
 * 昨天及更早的练习记录统一在右上角「学习记录」页按天查看（[StudyHistoryFragment]）。
 */
class StudyFragment : Fragment(), Refreshable {

    private var _binding: FragmentStudyBinding? = null
    private val binding get() = _binding!!
    private lateinit var db: QBankDb

    enum class Mode { HOME, REVIEW, SCORES }
    private val legacyMode: Mode get() = Mode.valueOf(arguments?.getString("mode") ?: Mode.HOME.name)
    val mode: Mode get() = Mode.HOME
    private enum class Section { OVERVIEW, REVIEW, RECORDS, PENDING }

    private var section = Section.OVERVIEW
    private var reviewMode = "due"
    /** 只按试卷筛选；时间范围固定为「今天」，过往记录去「学习记录」页看 */
    private var recordFilter = StudyRecordFilter()
    private var recordFilterLabel = "全部试卷"

    private val reviewModes = linkedMapOf(
        "due" to "到期",
        "weak" to "薄弱",
        "favorite" to "收藏",
        "mastered" to "已掌握",
        "suspended" to "不再复习",
    )
    private val reviewTabs = LinkedHashMap<String, TextView>()

    private val reviewAdapter = ReviewQuestionAdapter()
    private val recordAdapter = RecordAdapter()
    private var reviewQuestions: List<Question> = emptyList()

    /** 列表刷新任务：连续刷新时取消上一次，避免旧结果后到覆盖新结果 */
    private var refreshJob: Job? = null
    private var loadMoreJob: Job? = null

    /** 练习记录已经装进列表的条数（= 下一页的 offset） */
    private var recordsLoaded = 0
    /** 库里一共多少条：判断还有没有下一页 */
    private var recordsTotal = 0
    private var loadingMore = false

    private var recordFilterAction: TextView? = null
    private var reviewSettingsAction: TextView? = null

    private data class PendingPackage(val json: String)
    private var pendingPackage: PendingPackage? = null
    private val createPackageDocument = registerForActivityResult(
        ActivityResultContracts.CreateDocument("application/json")
    ) { uri ->
        val pending = pendingPackage
        pendingPackage = null
        if (uri != null && pending != null) {
            val resolver = context?.contentResolver ?: return@registerForActivityResult
            if (_binding == null) return@registerForActivityResult
            viewLifecycleOwner.lifecycleScope.launch {
                val ok = withContext(Dispatchers.IO) {
                    AttemptPackageSaver.write(resolver, uri, pending.json).isSuccess
                }
                if (_binding != null) {
                    Toast.makeText(
                        requireContext(),
                        if (ok) "结构化作答包已保存（未上传）" else "保存失败，请重新选择位置",
                        Toast.LENGTH_SHORT,
                    ).show()
                }
            }
        }
    }

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentStudyBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        db = QBankDb.get(requireContext())
        binding.titleBar.usePageTitleStyle()
        binding.titleBar.setTitle("学习中心")
        binding.overviewBox.addView(PlanView(requireContext(), viewLifecycleOwner.lifecycleScope) { action ->
            viewLifecycleOwner.lifecycleScope.launch {
                val draft=withContext(Dispatchers.IO) { action.draftId?.let(db::recordById) }
                if(action.contrastCount>0)parentFragmentManager.beginTransaction().replace(R.id.container,com.lytree.qbank.ui.recite.ReciteHubFragment.newPlanContrast(action.contrastCount,action.contrastGroupGid)).addToBackStack(null).commit()
                else if(action.calcCount>0)parentFragmentManager.beginTransaction().replace(R.id.container,com.lytree.qbank.ui.recite.ReciteHubFragment.newPlanCalculation(action.calcCount)).addToBackStack(null).commit()
                else if(draft!=null && !draft.isDone)openRecord(draft)
                else if(action.ids.isEmpty()) (activity as? MainActivity)?.openPlanPapers()
                else startActivity(Intent(requireContext(), ExamActivity::class.java).apply {
                    putExtra(ExamActivity.EXTRA_QUESTION_IDS,action.ids.toLongArray())
                    putExtra(ExamActivity.EXTRA_PAPER_NAME,if(action.redo)"今日计划 · 错题重练" else "今日计划 · 刷题")
                    putExtra(ExamActivity.EXTRA_SESSION_PRESET,(if(action.redo)SessionPreset.WRONG_REDO else SessionPreset.PAPER_PRACTICE).code)
                })
            }
        }, 0)
        binding.sectionSeg.visibility = View.VISIBLE
        binding.titleBar.addTextAction("学习记录") { openHistory() }
        reviewSettingsAction = binding.titleBar.addTextAction("复习偏好") { openSettings() }
        savedInstanceState?.let { recordFilter=StudyRecordFilter(it.getLong("v4_paper"),it.getLong("v4_since"),it.getLong("v4_until"));recordFilterLabel=it.getString("v4_filter_label")?:"全部试卷" }
        reviewMode = savedInstanceState?.getString("review_mode") ?: arguments?.getString("review_mode") ?: "due"
        section = savedInstanceState?.getString("study_section")?.let { runCatching { Section.valueOf(it) }.getOrNull() }
            ?: when {
                arguments?.getBoolean("review_requested") == true || legacyMode == Mode.REVIEW -> Section.REVIEW
                (savedInstanceState?.getBoolean("pending") ?: arguments?.getBoolean("pending") ?: false) -> Section.PENDING
                arguments?.getBoolean("scores") == true || legacyMode == Mode.SCORES -> Section.RECORDS
                else -> Section.OVERVIEW
            }

        reviewTabs["due"] = binding.tabDue
        reviewTabs["weak"] = binding.tabWeak
        reviewTabs["favorite"] = binding.tabFavorite
        reviewTabs["mastered"] = binding.tabMastered
        reviewTabs["suspended"] = binding.tabSuspended
        reviewTabs.forEach { (key, tab) -> tab.setOnClickListener { switchReviewMode(key) } }

        binding.segOverview.setOnClickListener { switchSection(Section.OVERVIEW) }
        binding.segReview.setOnClickListener { switchSection(Section.REVIEW) }
        binding.segRecords.setOnClickListener { switchSection(Section.RECORDS) }
        binding.segPending.setOnClickListener { switchSection(Section.PENDING) }
        recordFilterAction = binding.titleBar.addTextAction("筛选") { showRecordFilter() }
        binding.btnStart.setOnClickListener { startSelected() }
        binding.quickDue.setOnClickListener { openQuickReview("due") }
        binding.quickWrong.setOnClickListener { openQuickReview("weak") }
        binding.quickFavorite.setOnClickListener { openQuickReview("favorite") }
        binding.quickPending.setOnClickListener { (activity as? MainActivity)?.openScores(true) }

        binding.list.layoutManager = LinearLayoutManager(requireContext())
        reviewAdapter.onOpen = { question -> startQuestions(listOf(question), "单题复习") }
        reviewAdapter.onAction = { question -> onReviewAction(question) }
        recordAdapter.onClick = { record -> openRecord(record) }
        recordAdapter.onActions = { record -> showRecordActions(record) }

        binding.list.addOnScrollListener(object : RecyclerView.OnScrollListener() {
            override fun onScrolled(rv: RecyclerView, dx: Int, dy: Int) {
                if (section == Section.REVIEW || dy <= 0) return // 只在下滑时取，往回翻不触发
                val lm = rv.layoutManager as? LinearLayoutManager ?: return
                if (lm.findLastVisibleItemPosition() >= recordAdapter.itemCount - PREFETCH) loadMore()
            }
        })

        switchSection(section)
        viewLifecycleOwner.lifecycleScope.launch {
            if(com.lytree.qbank.ui.paper.StudyExportHost.capability(requireContext())&&_binding!=null){
                exportAction=binding.titleBar.addTextAction("错题导出"){
                    val ids=db.wrongQuestionIds(db.reviewPreference("includePartialWrong","1")=="1")
                    com.lytree.qbank.ui.paper.StudyExportHost.openWrong(requireContext(),viewLifecycleOwner.lifecycleScope,ids)
                }.apply{visibility=if(section==Section.REVIEW&&reviewMode=="weak")View.VISIBLE else View.GONE}
            }
        }
    }

    override fun onDestroyView() {
        refreshJob?.cancel()
        loadMoreJob?.cancel()
        refreshJob = null
        loadMoreJob = null
        loadingMore = false
        exportAction=null
        _binding = null
        super.onDestroyView()
    }

    override fun refresh() {
        val currentBinding = _binding ?: return
        // Capture resource configuration before leaving the attached main-thread view.
        (currentBinding.overviewBox.getChildAt(0) as? PlanView)?.refresh()
        val headerQuery = StudyHeaderQuery(db, resources.getBoolean(R.bool.review_tasks_enabled))
        refreshJob?.cancel()
        loadMoreJob?.cancel()
        loadMoreJob = null
        loadingMore = false
        refreshJob = viewLifecycleOwner.lifecycleScope.launch {
            val header = withContext(Dispatchers.IO) { headerQuery.load() }
            if (_binding !== currentBinding) return@launch
            bindHeader(header)
            if (section == Section.REVIEW) {
                val target = reviewMode
                val data = withContext(Dispatchers.IO) { loadReviewData(target) }
                if (_binding == null || section != Section.REVIEW || reviewMode != target) return@launch
                reviewQuestions = data.first
                reviewAdapter.mode = target
                reviewAdapter.submit(data.first)
                updateTabs(data.second)
                updateStartButton(data.second)
                showEmpty(data.first.isEmpty(), reviewEmptyText(target))
            } else {
                val sectionAtStart = section
                val filterAtStart = recordFilter
                val pending = sectionAtStart == Section.PENDING
                // 练习记录只看今天：0 点之后开始的场次；待评是全量任务队列，不受日期限制。
                val filter = scopedFilter(recordFilter)
                val want = recordsLoaded.coerceAtLeast(RecordAdapter.PAGE_SIZE)
                val page = withContext(Dispatchers.IO) {
                    if (pending) {
                        Triple(
                            db.studyPendingGradingCount(),
                            db.studyPendingGradingRecords(want, 0),
                            header,
                        )
                    } else {
                        Triple(
                            db.studyRecordCount(filter),
                            db.studyRecords(filter, want, 0),
                            header,
                        )
                    }
                }
                if (_binding == null || section != sectionAtStart || recordFilter != filterAtStart) return@launch
                recordsTotal = page.first
                recordsLoaded = page.second.size
                loadingMore = false
                recordAdapter.submit(page.second, hasMore = recordsLoaded < recordsTotal)
                showEmpty(
                    page.second.isEmpty(),
                    if (pending) "没有等待评分的记录。主观题确认答案后会出现在这里。"
                    else if (sectionAtStart == Section.OVERVIEW) "今天还没有练习记录。历史成绩在「成绩」。" else "没有符合当前筛选的练习记录。",
                )
                // 一页没填满屏幕（平板 / 大屏）：先续取一页，否则尾部停着「上滑加载更多」却滑不动
                binding.list.post {
                    if (_binding != null && !binding.list.canScrollVertically(1)) loadMore()
                }
            }
        }
    }

    // ---------------------------------------------------------------- 分栏切换

    fun showScores(pending: Boolean = false) = switchSection(if (pending) Section.PENDING else Section.RECORDS)

    fun showReview(mode: String = "due") {
        reviewMode = mode
        switchSection(Section.REVIEW)
    }

    private var exportAction:TextView?=null
    private fun switchSection(next: Section) {
        if (section != next) recordsLoaded = 0
        loadingMore = false
        section = next
        exportAction?.visibility=if(next==Section.REVIEW&&reviewMode=="weak")View.VISIBLE else View.GONE
        val review = next == Section.REVIEW
        binding.overviewBox.visibility = if (next == Section.OVERVIEW) View.VISIBLE else View.GONE
        styleSegments()
        styleReviewTabs()
        recordFilterAction?.visibility = if (next == Section.RECORDS) View.VISIBLE else View.GONE
        reviewSettingsAction?.visibility = if (review) View.VISIBLE else View.GONE
        recordFilterAction?.text = if (recordFilter.active) "筛选 · 已选" else "筛选"
        binding.reviewTabsWrap.visibility = if (review) View.VISIBLE else View.GONE
        // 复习卡自己没有外边距（靠列表内边距），记录卡自带左右外边距；
        // 复习页底部给悬浮的「开始复习」条留出等高留白，记录页没有这条、恢复常规边距。
        val side = if (review) resources.getDimensionPixelSize(R.dimen.fb_page_pad) else 0
        val bottom = resources.getDimensionPixelSize(
            if (review) R.dimen.fb_list_pad_bar else R.dimen.fb_space_24
        )
        binding.list.setPadding(side, binding.list.paddingTop, side, bottom)
        binding.btnStart.visibility =
            if (review && reviewMode in START_MODES) View.VISIBLE else View.GONE
        binding.list.adapter = if (review) reviewAdapter else recordAdapter
        binding.list.scrollToPosition(0)
        refresh()
    }

    /** 一级分栏：轨道上的三段，选中段切白底胶囊 + 加粗（和更多面板的分段控件同一套语言） */
    private fun styleSegments() {
        val activeColor = ContextCompat.getColor(requireContext(), R.color.fb_text_title)
        val normalColor = ContextCompat.getColor(requireContext(), R.color.fb_text_secondary)
        fun apply(tab: TextView, active: Boolean) {
            tab.setBackgroundResource(
                if (active) R.drawable.bg_fb_seg_pill else R.drawable.bg_fb_seg_pill_off,
            )
            tab.setTextColor(if (active) activeColor else normalColor)
            tab.setTypeface(null, if (active) Typeface.BOLD else Typeface.NORMAL)
            tab.isSelected = active
        }
        apply(binding.segOverview, section == Section.OVERVIEW)
        apply(binding.segReview, section == Section.REVIEW)
        apply(binding.segRecords, section == Section.RECORDS)
        apply(binding.segPending, section == Section.PENDING)
    }

    private fun switchReviewMode(next: String) {
        if (reviewMode == next && section == Section.REVIEW) return
        reviewMode = next
        exportAction?.visibility=if(section==Section.REVIEW&&reviewMode=="weak")View.VISIBLE else View.GONE
        binding.btnStart.visibility = if (reviewMode in START_MODES) View.VISIBLE else View.GONE
        styleReviewTabs()
        binding.list.scrollToPosition(0)
        refresh()
    }

    private fun styleReviewTabs() {
        val activeColor = ContextCompat.getColor(requireContext(), R.color.fb_text_on_primary)
        val normalColor = ContextCompat.getColor(requireContext(), R.color.fb_text_secondary)
        reviewTabs.forEach { (key, tab) ->
            val active = section == Section.REVIEW && key == reviewMode
            tab.setBackgroundResource(
                if (active) R.drawable.bg_fb_chip_selected else R.drawable.bg_fb_chip,
            )
            tab.setTextColor(if (active) activeColor else normalColor)
            tab.setTypeface(null, if (active) Typeface.BOLD else Typeface.NORMAL)
            tab.isSelected = active
            tab.contentDescription = "${reviewModes[key]}，${tab.text}"
        }
    }

    private fun openQuickReview(mode: String) {
        (activity as? MainActivity)?.openReview(mode)
    }

    // ---------------------------------------------------------------- 复习任务

    private fun loadReviewData(
        mode: String,
    ): Triple<List<Question>, Map<String, Int>, StudyOverview> {
        val includePartial = db.reviewPreference("includePartialWrong", "1") == "1"
        val ids = when (mode) {
            "favorite" -> db.listFavoriteIds().toList()
            "weak" -> db.wrongQuestionIds(includePartial)
            else -> db.reviewQuestionIds(mode)
        }
        val counts = reviewModes.keys.associateWith {
            when (it) {
                "favorite" -> db.listFavoriteIds().size
                "weak" -> db.wrongQuestionIds(includePartial).size
                else -> db.reviewQuestionIds(it).size
            }
        }
        return Triple(db.getQuestionsInOrder(ids), counts, db.studyOverview())
    }

    private fun updateTabs(counts: Map<String, Int>) {
        reviewTabs.forEach { (key, tab) ->
            tab.text = "${reviewModes[key]} ${counts[key] ?: 0}"
        }
    }

    private fun updateStartButton(counts: Map<String, Int>? = null) {
        if (section != Section.REVIEW) {
            binding.btnStart.visibility = View.GONE
            return
        }
        val label = when (reviewMode) {
            "due" -> "开始到期复习"
            "weak" -> "开始薄弱重练"
            "favorite" -> "开始收藏重练"
            else -> null
        }
        if (label == null) {
            binding.btnStart.visibility = View.GONE
            return
        }
        val count = counts?.get(reviewMode) ?: reviewQuestions.size
        binding.btnStart.visibility = View.VISIBLE
        binding.btnStart.text = if (count > 0) "$label（$count）" else label
        binding.btnStart.isEnabled = count > 0
    }

    private fun reviewEmptyText(mode: String): String = when (mode) {
        "due" -> "今天没有到期题目。"
        "weak" -> "没有需要重练的错题。"
        "favorite" -> "还没有收藏题目，可在答题页点收藏。"
        "mastered" -> "还没有标记为已掌握的题。"
        else -> "没有暂停复习的题。"
    }

    private fun onReviewAction(question: Question) {
        when (reviewMode) {
            "favorite" -> removeFavorite(question.id)
            "mastered" -> restartMastered(question.id)
            else -> toggleReview(question.id)
        }
    }

    private fun removeFavorite(questionId: Long) {
        viewLifecycleOwner.lifecycleScope.launch {
            withContext(Dispatchers.IO) { db.setFavorite(questionId, false) }
            if (_binding == null) return@launch
            toast("已取消收藏")
            refresh()
        }
    }

    private fun toggleReview(questionId: Long) {
        viewLifecycleOwner.lifecycleScope.launch {
            withContext(Dispatchers.IO) {
                val recordId = db.latestReviewSource(questionId) ?: return@withContext
                val action = if (reviewMode == "suspended") "resume" else "suspend"
                db.applyManualReview(recordId, questionId, action, "ui:" + UUID.randomUUID())
            }
            if (_binding == null) return@launch
            refresh()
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
            if (changed) refresh()
        }
    }

    private fun startSelected() {
        if (reviewQuestions.isEmpty()) return
        startQuestions(
            reviewQuestions,
            when (reviewMode) {
                "due" -> "到期复习"
                "favorite" -> "收藏重练"
                else -> "错题重练"
            },
        )
    }

    private fun startQuestions(questions: List<Question>, title: String) {
        if (questions.isEmpty()) return
        val preset = when (reviewMode) {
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

    // ---------------------------------------------------------------- 练习记录

    /**
     * 行尾「⋯」（或长按）：看 / 继续 / 导出生答包 / 删。
     *
     * 删除放在最后一项、并且要二次确认——记录里带的是这一场的作答、成绩和笔迹，
     * 删了没有回收站。
     */
    private fun showRecordActions(record: ExamRecord) {
        val items = arrayOf(
            getString(if (record.isDone) R.string.record_action_open else R.string.record_action_resume),
            "结构化作答包 JSON（v1）",
            getString(R.string.action_delete),
        )
        FbDialog.list(
            context = requireContext(),
            title = record.displayTitle,
            message = "导出当前记录与题库题干快照；不会自动上传，也不包含图片 ZIP。",
            items = items,
            onPick = { which ->
                when (which) {
                    0 -> openRecord(record)
                    1 -> exportAttemptPackage(record)
                    else -> confirmDeleteRecord(record)
                }
            }
        )
    }

    private fun exportAttemptPackage(record: ExamRecord) {
        viewLifecycleOwner.lifecycleScope.launch {
            val exportedAt = System.currentTimeMillis()
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val bundle = AttemptPackageExport.fromDatabase(db, record.id)
                        ?: error("记录不存在")
                    val json = AttemptPackageExport.buildJson(bundle, exportedAt).toString(2)
                    json to "${RecordExport.fileBaseName(bundle.record, exportedAt)}.attempt-v1.json"
                }
            }
            result.onSuccess { (json, fileName) ->
                pendingPackage = PendingPackage(json)
                createPackageDocument.launch(fileName)
            }.onFailure {
                if (_binding != null) {
                    Toast.makeText(
                        requireContext(),
                        "结构化作答包生成失败：${it.message ?: "没有可导出的题目"}",
                        Toast.LENGTH_LONG,
                    ).show()
                }
            }
        }
    }

    /**
     * 已完成 → 成绩报告；未完成 → 回答题页接着做。跳转口径与「学习记录」页共用 [RecordLauncher]。
     */
    private fun openRecord(record: ExamRecord) {
        RecordLauncher.open(requireContext(), db, record, viewLifecycleOwner.lifecycleScope)
    }

    /**
     * 今天的记录只按试卷筛：时间已经固定为今天，过往记录统一进「学习记录」页。
     */
    private fun showRecordFilter() {
        viewLifecycleOwner.lifecycleScope.launch {
            val papers = withContext(Dispatchers.IO) { db.listPapers(includeDisabled = true) }
            if (_binding == null) return@launch
            val names = arrayOf("全部试卷") + papers.map { it.name }.toTypedArray()
            FbDialog.list(
                requireContext(),
                title = "按试卷筛选",
                message = if (recordFilter.active) "当前：$recordFilterLabel" else "全部练习记录。",
                items = names,
                onPick = { paperIndex ->
                    recordFilter = StudyRecordFilter(
                        paperId = if (paperIndex > 0) papers[paperIndex - 1].id else 0L,
                    )
                    recordFilterAction?.text = if (recordFilter.active) "筛选 · 已选" else "筛选"
                    recordFilterLabel = if (paperIndex > 0) names[paperIndex] else "全部试卷"
                    recordsLoaded = 0
                    toast(if (recordFilter.active) recordFilterLabel else "已显示全部试卷")
                    refresh()
                },
            )
        }
    }

    private var deleteRecordBusy = false

    private fun confirmDeleteRecord(record: ExamRecord) {
        val pendingReview = record.results.count { it.pendingReview }
        val pendingKey = record.pendingCount
        FbDialog.confirm(
            context = requireContext(),
            title = "删除这一场练习？",
            message = buildString {
                append("「").append(record.displayTitle).append("」\n")
                append("试卷：").append(record.paperName.ifBlank { "未知" }).append("；状态：").append(record.status).append('\n')
                append("已答 ").append(record.answeredCount).append(" / ").append(record.totalCount)
                append("；正确 ").append(record.correctCount)
                append("；部分 ").append(record.partialCount).append('\n')
                append("得分 ").append(record.score).append(" / ").append(record.fullScore)
                append("；已用 ").append(record.durationSec).append(" 秒")
                append("；标记 ").append(record.marked.size).append('\n')
                if (pendingReview > 0) append("待人工确认 ").append(pendingReview).append(" 题；")
                if (pendingKey > 0) append("缺少标准答案 ").append(pendingKey).append(" 题；")
                if (pendingReview > 0 || pendingKey > 0) append('\n')
                if (record.scope.isNotBlank()) append("范围：").append(record.scope).append('\n')
                append('\n')
                append("· 隐藏这场练习，保留作答、成绩、笔迹和每题用时\n")
                append("· 撤回本场对复习的贡献并重新计算复习投影\n")
                if (!record.isDone) append("· 清理本范围的续做进度与题序\n")
                append("· 同步后其他设备也会隐藏此记录\n\n")
                append("· 不删除题目、题目级收藏、题目级笔记、试卷本身\n")
                append("目前没有直接恢复入口。")
            },
            okText = getString(R.string.action_delete),
            cancelText = getString(R.string.action_cancel),
            destructive = true,
            onOk = { deleteRecord(record) },
        )
    }

    private fun deleteRecord(record: ExamRecord) {
        if (deleteRecordBusy) return
        deleteRecordBusy = true
        viewLifecycleOwner.lifecycleScope.launch {
            try {
                val ctx = requireContext()
                withContext(Dispatchers.IO) {
                    // 未完成的记录删掉等于放弃这一轮：连进度一起清，别让下次进卷又弹「继续答题」
                    if (!record.isDone) {
                        db.clearProgress(record.paperId, record.scope)
                        com.lytree.qbank.engine.ExamOrder.clear(
                            ctx, record.paperId, record.scope
                        )
                    }
                    db.deleteRecord(record.id)
                }
                if (_binding == null) return@launch
                refresh()
                Toast.makeText(requireContext(), R.string.record_deleted, Toast.LENGTH_SHORT).show()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                if (_binding == null) return@launch
                FbDialog.confirm(
                    requireContext(),
                    "删除「${record.displayTitle}」失败。\n\n${e.message ?: "请重试。"}\n\n请刷新确认；失败可能已部分清理进度，记录删除本身是事务。",
                    title = "删除失败",
                    okText = "重试",
                    cancelText = "关闭",
                    onOk = { confirmDeleteRecord(record) },
                )
            } finally {
                deleteRecordBusy = false
            }
        }
    }

    /** 取下一页：接在已加载的条数后面，取完了把 hasMore 交回适配器决定尾部写什么 */
    private fun loadMore() {
        val currentBinding = _binding ?: return
        if (section == Section.REVIEW) return
        if (refreshJob?.isActive == true || loadingMore || recordsLoaded >= recordsTotal) return
        val sectionAtStart = section
        val filterAtStart = recordFilter
        val offset = recordsLoaded
        loadingMore = true
        recordAdapter.setLoading(true)
        loadMoreJob = viewLifecycleOwner.lifecycleScope.launch {
            val more = withContext(Dispatchers.IO) {
                if (sectionAtStart == Section.PENDING) {
                    db.studyPendingGradingRecords(RecordAdapter.PAGE_SIZE, offset)
                } else {
                    db.studyRecords(scopedFilter(filterAtStart, sectionAtStart), RecordAdapter.PAGE_SIZE, offset)
                }
            }
            loadingMore = false
            if (_binding !== currentBinding || section != sectionAtStart) return@launch
            if (sectionAtStart == Section.RECORDS && recordFilter != filterAtStart) return@launch
            recordsLoaded += more.size
            // 取到空页（这期间记录被删了）也算到底：否则 recordsLoaded 不动会一直请求同一页
            recordAdapter.append(more, hasMore = more.isNotEmpty() && recordsLoaded < recordsTotal)
        }
    }

    // ---------------------------------------------------------------- 公共

    /** 首屏只呈现与下一步行动有关的数据；累计值放在摘要，避免六宫格挤占列表。 */
    private fun bindHeader(header: StudyHeaderData) {
        val overview = header.overview
        val todayRate = if (overview.todayGraded > 0) {
            overview.todayCorrect.toDouble() / overview.todayGraded
        } else {
            0.0
        }
        binding.ovToday.text = overview.todayAnswered.toString()
        binding.ovAccuracy.text = if (overview.todayGraded > 0) "${(todayRate * 100).toInt()}%" else "—"
        binding.ovStreak.text = "${overview.streakDays} 天"
        binding.ovSummary.text = "累计 ${overview.doneSessions} 场 · ${overview.answeredTotal} 题"
        binding.quickDueValue.text = header.dueCount.toString()
        binding.quickWrongValue.text = overview.wrongCount.toString()
        binding.quickFavoriteValue.text = overview.favoriteCount.toString()
        binding.quickPendingValue.text = header.pendingCount.toString()
        binding.segPending.text = if (header.pendingCount > 0) "待评 ${header.pendingCount}" else "待评"
    }

    private fun showEmpty(empty: Boolean, text: String) {
        binding.emptyBox.visibility = if (empty) View.VISIBLE else View.GONE
        binding.empty.text = text
    }

    private fun openSettings() {
        parentFragmentManager.beginTransaction()
            .replace(R.id.container, ReviewSettingsFragment())
            .addToBackStack(null)
            .commit()
    }

    /** 过往每天的学习记录：独立一页，按天汇总，展开看当天每一场 */
    private fun openHistory() {
        parentFragmentManager.beginTransaction()
            .replace(R.id.container, StudyHistoryFragment())
            .addToBackStack(null)
            .commit()
    }

    /** 今天的 0 点（本地时区）：练习记录只看今天开始的场次 */
    private fun scopedFilter(filter: StudyRecordFilter, scope: Section = section): StudyRecordFilter {
        if (scope != Section.OVERVIEW) return filter
        val zone = ZoneId.systemDefault()
        val today = LocalDate.now()
        val since = today.atStartOfDay(zone).toInstant().toEpochMilli()
        val until = today.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
        return StudyRecordFilter(since = since, until = until)
    }

    private fun toast(text: CharSequence) {
        if (_binding == null) return
        Toast.makeText(requireContext(), text, Toast.LENGTH_SHORT).show()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("study_section", section.name)
        outState.putBoolean("pending", section == Section.PENDING)
        outState.putString("review_mode", reviewMode)
        outState.putLong("v4_paper",recordFilter.paperId);outState.putLong("v4_since",recordFilter.since);outState.putLong("v4_until",recordFilter.until);outState.putString("v4_filter_label",recordFilterLabel)
    }

    companion object {
        fun newInstance(mode: Mode, reviewMode: String = "due", pending: Boolean = false, scores: Boolean = false, reviewRequested: Boolean = false) = StudyFragment().apply {
            arguments = Bundle().apply {
                putString("mode", mode.name)
                putString("review_mode", reviewMode)
                putBoolean("pending", pending)
                putBoolean("scores", scores)
                putBoolean("review_requested", reviewRequested)
            }
        }
        /** 还剩几条进入视野时就去取下一页（含尾部状态行所占的一行） */
        const val PREFETCH = 3

        /** 这三档才有「整档开练」的主按钮 */
        val START_MODES = setOf("due", "weak", "favorite")
    }
}
