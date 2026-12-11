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
import com.lytree.qbank.data.model.PaperRef
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.databinding.FragmentStudyBinding
import com.lytree.qbank.engine.SessionPreset
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.FbDialog
import com.lytree.qbank.ui.Refreshable
import com.lytree.qbank.ui.ReportActivity
import com.lytree.qbank.ui.record.RecordAdapter
import com.lytree.qbank.ui.review.ReviewSettingsFragment
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

/**
 * 学习中心：「记录」Tab 的首页，把原来分开的「记录 / 复习」两页并成一页。
 *
 * 版式：标题栏（「复习偏好」文字入口）+ 学习概览 + 主按钮 + 「复习任务 / 练习记录」二级切换
 * + 一个 RecyclerView。列表按当前分栏换适配器：
 * - 复习任务：到期 / 薄弱 / 收藏 / 已掌握 / 不再复习五档，主按钮一键开当前档位；
 * - 练习记录：沿用分页加载，点开看报告或续做。
 *
 * 两个分栏共用同一份概览，切换只换列表内容，不换页面。
 */
class StudyFragment : Fragment(), Refreshable {

    private var _binding: FragmentStudyBinding? = null
    private val binding get() = _binding!!
    private lateinit var db: QBankDb

    private enum class Section { REVIEW, RECORDS, PENDING }

    private var section = Section.REVIEW
    private var reviewMode = "due"
    private var recordFilter = StudyRecordFilter()
    private var recordFilterLabel = "全部记录"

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

    /** 练习记录已经装进列表的条数（= 下一页的 offset） */
    private var recordsLoaded = 0
    /** 库里一共多少条：判断还有没有下一页 */
    private var recordsTotal = 0
    private var loadingMore = false

    private data class HeaderData(
        val overview: StudyOverview,
        val ongoing: ExamRecord?,
        val pendingCount: Int,
        val dueCount: Int,
    )

    private var latestOngoing: ExamRecord? = null
    private var recordFilterAction: TextView? = null

    private data class PendingPackage(val json: String)
    private var pendingPackage: PendingPackage? = null
    private val createPackageDocument = registerForActivityResult(
        ActivityResultContracts.CreateDocument("application/json")
    ) { uri ->
        val pending = pendingPackage
        pendingPackage = null
        if (uri != null && pending != null) {
            viewLifecycleOwner.lifecycleScope.launch {
                val ok = withContext(Dispatchers.IO) {
                    AttemptPackageSaver.write(requireContext().contentResolver, uri, pending.json).isSuccess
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
        // 右上角不再放齿轮；文字入口同样可达，且更明确地表达当前设置范围。
        binding.titleBar.addTextAction("复习偏好") { openSettings() }

        reviewTabs["due"] = binding.tabDue
        reviewTabs["weak"] = binding.tabWeak
        reviewTabs["favorite"] = binding.tabFavorite
        reviewTabs["mastered"] = binding.tabMastered
        reviewTabs["suspended"] = binding.tabSuspended
        reviewTabs.forEach { (key, tab) -> tab.setOnClickListener { switchReviewMode(key) } }

        binding.segReview.setOnClickListener { switchSection(Section.REVIEW) }
        binding.segRecords.setOnClickListener { switchSection(Section.RECORDS) }
        binding.segPending.setOnClickListener { switchSection(Section.PENDING) }
        recordFilterAction = binding.titleBar.addTextAction("筛选") { showRecordFilter() }
        binding.btnStart.setOnClickListener { startSelected() }
        binding.quickDue.setOnClickListener { openQuickReview("due") }
        binding.quickWrong.setOnClickListener { openQuickReview("weak") }
        binding.quickFavorite.setOnClickListener { openQuickReview("favorite") }
        binding.quickPending.setOnClickListener { switchSection(Section.PENDING) }
        binding.continueCard.setOnClickListener { latestOngoing?.let(::openRecord) }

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

        switchSection(Section.REVIEW)
    }

    override fun onDestroyView() {
        _binding = null
        super.onDestroyView()
    }

    override fun refresh() {
        if (_binding == null) return
        refreshJob?.cancel()
        refreshJob = viewLifecycleOwner.lifecycleScope.launch {
            val header = withContext(Dispatchers.IO) { loadHeader() }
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
                val pending = section == Section.PENDING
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
                            db.studyRecordCount(recordFilter),
                            db.studyRecords(recordFilter, want, 0),
                            header,
                        )
                    }
                }
                if (_binding == null || section != this@StudyFragment.section) return@launch
                recordsTotal = page.first
                recordsLoaded = page.second.size
                loadingMore = false
                recordAdapter.submit(page.second, hasMore = recordsLoaded < recordsTotal)
                showEmpty(
                    page.second.isEmpty(),
                    if (pending) "没有等待评分的记录。主观题确认答案后会出现在这里。"
                    else getString(R.string.empty_records_hint),
                )
                // 一页没填满屏幕（平板 / 大屏）：先续取一页，否则尾部停着「上滑加载更多」却滑不动
                binding.list.post {
                    if (_binding != null && !binding.list.canScrollVertically(1)) loadMore()
                }
            }
        }
    }

    // ---------------------------------------------------------------- 分栏切换

    private fun switchSection(next: Section) {
        if (section != next) recordsLoaded = 0
        loadingMore = false
        section = next
        val review = next == Section.REVIEW
        styleSegments()
        styleReviewTabs()
        recordFilterAction?.visibility = if (next == Section.RECORDS) View.VISIBLE else View.GONE
        recordFilterAction?.text = if (recordFilter.active) "筛选 · 已选" else "筛选"
        binding.reviewTabsWrap.visibility = if (review) View.VISIBLE else View.GONE
        // 复习卡自己没有外边距（靠列表内边距），记录卡自带左右外边距
        val side = if (review) resources.getDimensionPixelSize(R.dimen.fb_page_pad) else 0
        binding.list.setPadding(side, binding.list.paddingTop, side, binding.list.paddingBottom)
        binding.btnStart.visibility =
            if (review && reviewMode in START_MODES) View.VISIBLE else View.GONE
        binding.list.adapter = if (review) reviewAdapter else recordAdapter
        binding.list.scrollToPosition(0)
        refresh()
    }

    private fun styleSegments() {
        val activeColor = ContextCompat.getColor(requireContext(), R.color.fb_text_on_primary)
        val normalColor = ContextCompat.getColor(requireContext(), R.color.fb_text_secondary)
        fun apply(tab: TextView, active: Boolean) {
            tab.setBackgroundResource(
                if (active) R.drawable.bg_fb_chip_selected else R.drawable.bg_fb_chip,
            )
            tab.setTextColor(if (active) activeColor else normalColor)
            tab.setTypeface(null, if (active) Typeface.BOLD else Typeface.NORMAL)
        }
        apply(binding.segReview, section == Section.REVIEW)
        apply(binding.segRecords, section == Section.RECORDS)
        apply(binding.segPending, section == Section.PENDING)
    }

    private fun switchReviewMode(next: String) {
        if (reviewMode == next && section == Section.REVIEW) return
        reviewMode = next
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
            tab.contentDescription = "${reviewModes[key]}，${tab.text}"
        }
    }

    private fun openQuickReview(mode: String) {
        reviewMode = mode
        if (section == Section.REVIEW) switchReviewMode(mode) else switchSection(Section.REVIEW)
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
     * 已完成 → 成绩报告；未完成 → 回答题页接着做。
     */
    private fun openRecord(record: ExamRecord) {
        if (record.isDone) {
            startActivity(Intent(requireContext(), ReportActivity::class.java).apply {
                putExtra(ReportActivity.EXTRA_RECORD_ID, record.id)
            })
            return
        }
        if (!PaperRef.isValid(record.paperId)) {
            FbDialog.alert(requireContext(), "这份试卷已经删掉了，这条记录只看得到当时做了多少题。")
            return
        }
        // 卷是否存在要查库：放后台查，回来再开页面；本页视图销毁后结果直接丢弃
        val ctx = requireContext()
        viewLifecycleOwner.lifecycleScope.launch {
            val exists = withContext(Dispatchers.IO) { db.getPaperOrGroup(record.paperId) != null }
            if (exists) {
                startActivity(Intent(ctx, ExamActivity::class.java).apply {
                    putExtra(ExamActivity.EXTRA_PAPER_ID, record.paperId)
                    // 卷名不带范围，范围另外带：答题页自己拼「卷名 · 资料分析」
                    putExtra(
                        ExamActivity.EXTRA_PAPER_NAME,
                        record.paperName.ifBlank { record.displayTitle }
                    )
                    putExtra(ExamActivity.EXTRA_SCOPE_KEY, record.scope)
                    if (record.preset.isNotBlank()) {
                        putExtra(ExamActivity.EXTRA_SESSION_PRESET, record.preset)
                    }
                    // 续做必须显式带会话键：同卷不同模板/两次重练不能只靠 paper+scope 猜。
                    if (record.isOngoing && record.clientSessionId.isNotBlank()) {
                        putExtra(ExamActivity.EXTRA_CLIENT_SESSION_ID, record.clientSessionId)
                    }
                })
            } else {
                FbDialog.alert(ctx, "这份试卷已经删掉了，这条记录只看得到当时做了多少题。")
            }
        }
    }

    private fun showRecordFilter() {
        val ranges = arrayOf("全部时间", "最近 7 天", "最近 30 天")
        val now = System.currentTimeMillis()
        val rangeSince = longArrayOf(0L, now - 7L * 24 * 60 * 60 * 1000, now - 30L * 24 * 60 * 60 * 1000)
        FbDialog.list(
            requireContext(),
            title = "按时间筛选",
            message = if (recordFilter.active) "当前：$recordFilterLabel" else recordFilterLabel,
            items = ranges,
            onPick = { which ->
                val since = rangeSince.getOrElse(which) { 0L }
                viewLifecycleOwner.lifecycleScope.launch {
                    val papers = withContext(Dispatchers.IO) { db.listPapers(includeDisabled = true) }
                    val names = arrayOf("全部试卷") + papers.map { it.name }.toTypedArray()
                    FbDialog.list(
                        requireContext(),
                        title = "按试卷筛选",
                        message = "再选择要查看的试卷；时间范围为「${ranges.getOrElse(which) { "全部时间" }}」。",
                        items = names,
                        onPick = { paperIndex ->
                            recordFilter = StudyRecordFilter(
                                paperId = if (paperIndex > 0) papers[paperIndex - 1].id else 0L,
                                since = since,
                            )
                            recordFilterAction?.text = if (recordFilter.active) "筛选 · 已选" else "筛选"
                            val paperName = if (paperIndex > 0) names[paperIndex] else "全部试卷"
                            recordFilterLabel = "$paperName · ${ranges.getOrElse(which) { "全部时间" }}"
                            recordsLoaded = 0
                            toast(if (recordFilter.active) recordFilterLabel else "已显示全部记录")
                            refresh()
                        },
                    )
                }
            },
        )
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
                append("· 删除这一场的作答、草稿、成绩、评分字段、笔迹、每题用时、会话明细\n")
                append("· 撤回本场对复习的贡献并重新计算复习投影\n")
                if (!record.isDone) append("· 清理本范围的续做进度与题序\n")
                append("· 已同步记录会产生删除同步 / tombstone\n\n")
                append("· 不删除题目、题目级收藏、题目级笔记、试卷本身\n")
                append("删了不能恢复；确认前可先创建完整安全备份。")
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
        if (_binding == null || section == Section.REVIEW) return
        if (loadingMore || recordsLoaded >= recordsTotal) return
        val sectionAtStart = section
        val filterAtStart = recordFilter
        val offset = recordsLoaded
        loadingMore = true
        recordAdapter.setLoading(true)
        viewLifecycleOwner.lifecycleScope.launch {
            val more = withContext(Dispatchers.IO) {
                if (sectionAtStart == Section.PENDING) {
                    db.studyPendingGradingRecords(RecordAdapter.PAGE_SIZE, offset)
                } else {
                    db.studyRecords(recordFilter, RecordAdapter.PAGE_SIZE, offset)
                }
            }
            loadingMore = false
            if (_binding == null || section != sectionAtStart) return@launch
            if (sectionAtStart == Section.RECORDS && recordFilter != filterAtStart) return@launch
            recordsLoaded += more.size
            // 取到空页（这期间记录被删了）也算到底：否则 recordsLoaded 不动会一直请求同一页
            recordAdapter.append(more, hasMore = more.isNotEmpty() && recordsLoaded < recordsTotal)
        }
    }

    // ---------------------------------------------------------------- 公共

    private fun loadHeader(): HeaderData = HeaderData(
        overview = db.studyOverview(),
        ongoing = db.studyLatestOngoingRecord(),
        pendingCount = db.studyPendingGradingCount(),
        dueCount = db.reviewQuestionIds("due").size,
    )

    /** 首屏只呈现与下一步行动有关的数据；累计值放在摘要，避免六宫格挤占列表。 */
    private fun bindHeader(header: HeaderData) {
        val overview = header.overview
        latestOngoing = header.ongoing
        val todayRate = if (overview.todayGraded > 0) {
            overview.todayCorrect.toDouble() / overview.todayGraded
        } else {
            0.0
        }
        binding.ovToday.text = overview.todayAnswered.toString()
        binding.ovAccuracy.text = "${(todayRate * 100).toInt()}%"
        binding.ovStreak.text = "${overview.streakDays} 天"
        binding.ovSummary.text = "累计 ${overview.doneSessions} 场 · ${overview.answeredTotal} 题"
        binding.quickDueValue.text = header.dueCount.toString()
        binding.quickWrongValue.text = overview.wrongCount.toString()
        binding.quickFavoriteValue.text = overview.favoriteCount.toString()
        binding.quickPendingValue.text = header.pendingCount.toString()
        binding.segPending.text = if (header.pendingCount > 0) "待评 ${header.pendingCount}" else "待评"

        val ongoing = header.ongoing
        binding.continueCard.visibility = if (ongoing == null) View.GONE else View.VISIBLE
        if (ongoing != null) {
            binding.continueTitle.text = ongoing.displayTitle
            binding.continueMeta.text = buildString {
                append("已答 ${ongoing.answeredCount}/${ongoing.totalCount}")
                if (ongoing.scope.isNotBlank()) append(" · ${ongoing.scope}")
                append(" · 点击恢复")
            }
            binding.continueCard.contentDescription =
                "继续 ${ongoing.displayTitle}，已答 ${ongoing.answeredCount} 题，共 ${ongoing.totalCount} 题"
        }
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

    private fun toast(text: CharSequence) {
        if (_binding == null) return
        Toast.makeText(requireContext(), text, Toast.LENGTH_SHORT).show()
    }

    private companion object {
        /** 还剩几条进入视野时就去取下一页（含尾部状态行所占的一行） */
        const val PREFETCH = 3

        /** 这三档才有「整档开练」的主按钮 */
        val START_MODES = setOf("due", "weak", "favorite")
    }
}
