package com.lytree.qbank.ui.paper

import android.content.Intent
import android.graphics.Typeface
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import android.widget.ImageView
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.core.widget.doAfterTextChanged
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import com.lytree.qbank.R
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.EssayLearningClient
import com.lytree.qbank.data.db.PaperSet
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.Paper
import com.lytree.qbank.data.model.PaperKind
import com.lytree.qbank.data.model.PaperSetTree
import com.lytree.qbank.data.model.PaperStructure
import com.lytree.qbank.data.offline.DownloadTask
import com.lytree.qbank.data.offline.PaperDownloadRepository
import com.lytree.qbank.data.offline.PaperDownloads
import com.lytree.qbank.databinding.FragmentListBinding
import com.lytree.qbank.engine.SessionPreset
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.essay.EssayLearningActivity
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.widget.FbDialog
import com.lytree.qbank.ui.Refreshable
import com.lytree.qbank.ui.search.QuestionSearchActivity
import com.lytree.qbank.ui.settings.SettingsFragment
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 首页试卷树：**题库组 → 试卷 → 大类 → 材料**四级，**每层都能直接当一张卷来答**。
 *
 * 题库内容由 Web / Server 维护，手机端只负责下载、离线作答与记录复盘；
 * 组标题可折叠、可重命名、可整组归档 / 删除，行尾箭头只负责展开层级（懒加载）。
 */
class PaperListFragment : Fragment(), Refreshable {

    private var _binding: FragmentListBinding? = null
    private val binding get() = _binding!!
    private val adapter = PaperTreeAdapter()
    /** 列表刷新任务：连续刷新时取消上一次，避免旧结果后到覆盖新结果 */
    private var refreshJob: Job? = null
    private var paperOperationBusy = false
    private lateinit var db: QBankDb

    /** 收起的组 id（存本地，切 Tab / 重进 App 都保持） */
    private val collapsed = HashSet<Long>()
    private val searchCollapsed = HashSet<Long>()
    private val activeFolds get() = if (binding.catalogSearch.text.isBlank()) collapsed else searchCollapsed

    /** 展开了层级的试卷 id（存本地）：层级是懒加载的，只有展开过的卷才会去读题 */
    private val expandedPapers = HashSet<Long>()

    /** 展开了材料的大类（键见 [PaperTreeAdapter.sectionKey]） */
    private val expandedSections = HashSet<String>()

    /** 已加载的试卷结构：展开过一次就留着，反复折叠不再读库 */
    private val structures = HashMap<Long, PaperStructure>()

    private var local = true
    private var restoredList: android.os.Parcelable? = null
    private var fullSets: Map<Long, PaperSet> = emptyMap()
    private var remoteTypes: Map<String, CatalogType?>? = null
    private val catalogGids get() = remoteTypes?.keys
    private var selectedType = CatalogType.ALL
    private var localRoots: List<PaperSet> = emptyList()
    private var remoteRoots: List<PaperSet> = emptyList()
    private val roots get() = if (local) localRoots else remoteRoots
    private fun visiblePapers() = roots.flatMap(::subtreePapers)

    /** 归档的组：默认不在树上，点顶栏「归档」才列出来（可恢复） */
    private var archivedSets: List<PaperSet> = emptyList()

    /** 顶栏「归档」动作，归档数量变了要改文案 */
    private var archiveAction: android.widget.TextView? = null

    /** 顶栏「下载」动作：非选择态进入多选，选择态提交所选范围 */
    private var downloadAction: android.widget.TextView? = null
    private var searchAction: ImageView? = null
    private var toolsAction: ImageView? = null
    private var quickPanel: android.app.Dialog? = null

    /** 进行中的下载任务，按 paper gid 索引；状态变化只重排列表，不再查库 */
    private var downloadTasks: Map<String, DownloadTask> = emptyMap()

    private var selecting = false
    private val selectedPapers = LinkedHashSet<String>()
    private var catalogLoading = false

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, s: Bundle?): View {
        _binding = FragmentListBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        db = QBankDb.get(requireContext())
        local = savedInstanceState?.getBoolean("v4_local",true) ?: true
        @Suppress("DEPRECATION")
        restoredList=savedInstanceState?.getParcelable("v4_list")
        savedInstanceState?.getInt("v4_filter",R.id.filterAll)?.let { binding.studyFilter.check(it) }
        binding.titleBar.usePageTitleStyle()
        binding.studyFilter.setOnCheckedChangeListener { _, _ -> render() }
        selectedType = CatalogType.entries.firstOrNull { it.name == savedInstanceState?.getString("catalog_type") }
            ?: CatalogType.ALL
        adapter.typeOf = { paper ->
            if (local) catalogType(paper.questionCount, paper.subjectiveCount) else remoteTypes?.get(paper.gid)
        }
        binding.catalogType.text = selectedType.label
        binding.catalogType.setOnClickListener { anchor ->
            android.widget.PopupMenu(requireContext(), anchor).apply {
                CatalogType.entries.forEach { menu.add(0, it.ordinal, it.ordinal, it.label) }
                setOnMenuItemClickListener {
                    selectedType = CatalogType.entries[it.itemId]
                    binding.catalogType.text = selectedType.label
                    render()
                    binding.list.scrollToPosition(0)
                    true
                }
                show()
            }
        }
        binding.catalogSearch.doAfterTextChanged {
            searchCollapsed.clear()
            render()
            binding.list.scrollToPosition(0)
        }
        binding.catalogSearch.setOnEditorActionListener { field, action, _ ->
            if (action != android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH) return@setOnEditorActionListener false
            field.clearFocus()
            androidx.core.view.WindowCompat.getInsetsController(requireActivity().window, field)
                .hide(androidx.core.view.WindowInsetsCompat.Type.ime())
            true
        }
        binding.titleBar.setTitle("练习")
        archiveAction = binding.titleBar.addTextAction(getString(R.string.action_archive)) {
            if (selecting) exitSelection() else showArchivedSets()
        }
        downloadAction = binding.titleBar.addTextAction(getString(R.string.action_download)) {
            onDownloadAction()
        }
        searchAction = binding.titleBar.addIconAction(R.drawable.ic_search, "题目检索") { openQuestionSearch() }
        toolsAction = binding.titleBar.addIconAction(R.drawable.ic_bank_tools, "练习工具") { showQuickTools() }

        binding.list.layoutManager = LinearLayoutManager(requireContext())
        binding.list.adapter = adapter
        // 整行 = 原作答入口；左侧箭头只管展开层级
        adapter.onRecord = { record ->
            com.lytree.qbank.ui.record.RecordLauncher.open(requireContext(), db, record, viewLifecycleOwner.lifecycleScope)
        }
        adapter.onPaperClick = { paper ->
            if (paper.isLocallyUsable) startExam(paper.id, paper.name) else promptDownload(paper)
        }
        adapter.onTogglePaper = { paper, expand -> togglePaper(paper, expand) }
        adapter.onToggleSection = { key -> toggleSection(key) }
        adapter.onAnswerScope = { paperId, scopeKey -> answerScope(paperId, scopeKey) }
        adapter.onToggleSet = { set, fold -> toggle(set, fold) }
        adapter.onSetLongClick = { set -> showSetActions(set) }
        adapter.onPaperLongClick = { paper -> showPaperMetaActions(paper) }
        adapter.onProfileClick = { paper -> showPaperMetaActions(paper) }
        adapter.onTogglePaperSelect = { paper -> togglePaperSelection(paper) }
        adapter.onToggleSetSelect = { set -> toggleSetSelection(set) }
        adapter.onDownloadStateClick = { paper -> showDownloadState(paper) }
        binding.localPapers.setOnClickListener { switchSource(true) }
        binding.remotePapers.setOnClickListener { switchSource(false) }
        binding.emptyAction.setOnClickListener { if (local) switchSource(false) else openSettings() }
        updateSource()

        observeDownloads()
        refreshCatalog()
    }

    /** 下载状态从仓库流里拿，进度变化只重排节点，不做数据库全量查询。 */
    private fun observeDownloads() {
        val repo = PaperDownloads.bindSession(requireContext(), CloudSync.load(requireContext()))
        viewLifecycleOwner.lifecycleScope.launch {
            repo.tasks.collect { list ->
                val installed = list.any {
                    it.state == DownloadTask.STATE_DOWNLOADED && downloadTasks[it.paperGid] != it
                }
                downloadTasks = list.associateBy { it.paperGid }
                if (installed) refresh() else render()
            }
        }
        repo.resumeAsync()
    }

    /**
     * 登录状态下首次进题库只拉轻量目录（组/卷元数据与版本），不请求详情、不预取媒体。
     * 目录失败不影响本地旧数据浏览。
     */
    private fun refreshCatalog() {
        if (catalogLoading) return
        val session = CloudSync.load(requireContext()) ?: return
        catalogLoading = true
        updateSource()
        viewLifecycleOwner.lifecycleScope.launch {
            // null = 这次目录没拉到（离线 / 服务端出错），保留本地旧数据
            val types = withContext(Dispatchers.IO) {
                runCatching {
                    val catalog = CloudSync.pullCatalog(session)
                    db.applyCatalog(catalog)
                    catalog.flatMap { it.papers }.associate { it.gid to catalogType(it.questionCount, it.subjectiveCount) }
                }.getOrNull()
            }
            // 目录里可能只是「组的次序变了」而没有卷增删，所以只要落库成功就重排一次，
            // 不能只看新增/更新的卷数——否则编辑器里拖过的次序要等下次进页面才生效。
            catalogLoading = false
            if (types != null && _binding != null) {
                remoteTypes = types
                refresh()
            } else {
                if (_binding != null) {
                    updateSource()
                    if (!local && catalogGids != null) toast("目录刷新失败，当前显示上次获取的试卷")
                }
            }
        }
    }

    /** 服务器 / 云端恢复：题库内容在 Web 端编辑，手机端只负责下载与做题 */
    private fun openSettings() {
        parentFragmentManager.beginTransaction()
            .replace(R.id.container, SettingsFragment())
            .addToBackStack(null)
            .commit()
    }

    private fun showQuickTools() {
        if (quickPanel?.isShowing == true || _binding == null) return
        val main = activity as? MainActivity ?: return
        val items = buildList {
            add(PaperQuickTools.Action(R.drawable.ic_fb_analysis, "练习记录") { main.openScores() })
            add(PaperQuickTools.Action(R.drawable.ic_fb_clock, "历史汇总") {
                parentFragmentManager.beginTransaction()
                    .replace(R.id.container, com.lytree.qbank.ui.study.StudyHistoryFragment())
                    .addToBackStack(null).commit()
            })
            add(PaperQuickTools.Action(R.drawable.ic_tab_review, "我的错题") { main.openReview("weak") })
            add(PaperQuickTools.Action(R.drawable.ic_fb_star_outline, "我的收藏") { main.openReview("favorite") })
            add(PaperQuickTools.Action(R.drawable.ic_search, "自选刷题") { openQuestionSearch() })
            add(PaperQuickTools.Action(R.drawable.ic_bank_archive,
                if (archivedSets.isEmpty()) "归档" else "归档（${archivedSets.size}）") { showArchivedSets() })
            if (!local && roots.isNotEmpty()) {
                add(PaperQuickTools.Action(R.drawable.ic_fb_download, "批量下载") { onDownloadAction() })
            } else {
                add(PaperQuickTools.Action(R.drawable.ic_fb_download, "服务端题库") { switchSource(false) })
            }
        }
        quickPanel = PaperQuickTools.show(requireContext(), items)
    }
    /** 全库检索：在手机上直接搜题，选中的题按顺序开一场自选题集 */
    private fun openQuestionSearch() {
        startActivity(Intent(requireContext(), QuestionSearchActivity::class.java))
    }

    // ---------------------------------------------------------------- 下载

    private fun repository(): PaperDownloadRepository? {
        val session = CloudSync.load(requireContext()) ?: run {
            toast("请先在「设置」里登录服务器，再下载题库内容")
            return null
        }
        return PaperDownloads.bindSession(requireContext(), session)
    }

    private fun onDownloadAction() {
        if (!selecting) {
            selecting = true
            selectedPapers.clear()
            updateTitleActions()
            render()
            toast("点选要下载的试卷，再点右上角「下载」")
            return
        }
        val gids = selectedPapers.toList()
        if (gids.isEmpty()) {
            toast("先勾选要下载的试卷")
            return
        }
        FbDialog.confirm(
            requireContext(),
            "下载选中的 ${gids.size} 份试卷？只会拉取这些卷的正文与配图，其它卷保持现状。",
            okText = getString(R.string.action_download),
            onOk = {
                enqueuePapers(gids)
                exitSelection()
            },
        )
    }

    private fun exitSelection() {
        selecting = false
        selectedPapers.clear()
        updateTitleActions()
        render()
    }

    private fun updateTitleActions() {
        archiveAction?.visibility = if (selecting) View.VISIBLE else View.GONE
        downloadAction?.visibility = if (selecting) View.VISIBLE else View.GONE
        searchAction?.visibility = if (selecting) View.GONE else View.VISIBLE
        toolsAction?.visibility = if (selecting) View.GONE else View.VISIBLE
        archiveAction?.text = if (selecting) {
            "取消"
        } else if (archivedSets.isEmpty()) {
            getString(R.string.action_archive)
        } else {
            getString(R.string.action_archive_count, archivedSets.size)
        }
        downloadAction?.text = if (selecting) {
            "下载(${selectedPapers.size})"
        } else {
            getString(R.string.action_download)
        }
    }

    private fun togglePaperSelection(paper: Paper) {
        if (paper.gid.isBlank()) {
            toast("这卷还没有在线目录 gid，请先在设置里全量同步一次")
            return
        }
        if (!selectedPapers.remove(paper.gid)) selectedPapers.add(paper.gid)
        updateTitleActions()
        render()
    }

    private fun toggleSetSelection(set: PaperSet) {
        val gids = subtreePapers(set).map { it.gid }.filter { it.isNotBlank() }
        if (gids.isEmpty()) return
        val allSelected = gids.all { it in selectedPapers }
        if (allSelected) selectedPapers.removeAll(gids.toSet()) else selectedPapers.addAll(gids)
        updateTitleActions()
        render()
    }

    private fun enqueuePapers(gids: Collection<String>) {
        val repo = repository() ?: return
        viewLifecycleOwner.lifecycleScope.launch {
            repo.enqueuePapers(gids)
            toast("已加入下载队列（${gids.size} 卷）")
        }
    }

    private fun enqueueSet(set: PaperSet) {
        val gids = subtreePapers(set).map { it.gid }.filter { it.isNotBlank() }
        if (gids.isEmpty()) {
            toast("这一组还没有在线目录 gid，请先在设置里全量同步一次")
            return
        }
        enqueuePapers(gids)
    }

    /** 组自己直接挂的卷 + 所有子孙套卷里的卷（下载、删除这类整组操作用） */
    private fun subtreePapers(set: PaperSet): List<Paper> =
        set.papers + set.children.flatMap { subtreePapers(it) }

    /** 未下载卷开练前的统一提示：确认后再开卷，不偷偷用空卷。 */
    private fun promptDownload(paper: Paper) {
        if (paper.gid.isBlank()) {
            FbDialog.alert(
                requireContext(),
                "这卷还没有下载正文。请先在「设置」里全量同步目录，再回到这里下载。",
            )
            return
        }
        FbDialog.confirm(
            requireContext(),
            "「${paper.name}」还没有下载正文，无法离线作答。现在下载这一卷？",
            okText = getString(R.string.action_download),
            onOk = { enqueuePapers(listOf(paper.gid)) },
        )
    }

    private fun showDownloadState(paper: Paper) {
        if (paper.gid.isBlank()) {
            FbDialog.alert(
                requireContext(),
                "这卷还没有在线目录 gid，请先在「设置」里全量同步一次。",
            )
            return
        }
        val task = downloadTasks[paper.gid]
        val state = task?.state ?: paper.downloadState
        when (state) {
            DownloadTask.STATE_FAILED, DownloadTask.STATE_CANCELLED -> FbDialog.list(
                requireContext(),
                title = paper.name,
                message = buildString {
                    append(task?.errorMessage.orEmpty().ifBlank { "上次下载没有完成" })
                    if (paper.isLocallyUsable) append("\n旧包仍可继续使用，学习记录未受影响。")
                },
                items = arrayOf("重试下载", "删除离线内容"),
            ) { which ->
                val repo = repository() ?: return@list
                if (which == 0) {
                    viewLifecycleOwner.lifecycleScope.launch { repo.retry(paper.gid) }
                } else {
                    confirmDeleteDownload(paper)
                }
            }
            DownloadTask.STATE_QUEUED, DownloadTask.STATE_DOWNLOADING,
            DownloadTask.STATE_VERIFYING, DownloadTask.STATE_INSTALLING -> FbDialog.confirm(
                requireContext(),
                "正在下载「${paper.name}」。取消只会停止这次下载，不会删除已有的正文与学习记录。",
                okText = "取消下载",
                onOk = {
                    val repo = repository() ?: return@confirm
                    viewLifecycleOwner.lifecycleScope.launch { repo.cancel(paper.gid) }
                },
            )
            else -> {
                val items = ArrayList<String>()
                if (paper.updateAvailable) items.add("下载更新")
                if (!paper.isLocallyUsable) items.add("下载本卷")
                if (paper.isLocallyUsable) items.add("检查更新")
                if (paper.isLocallyUsable) items.add("删除离线内容")
                FbDialog.list(requireContext(), title = paper.name, items = items.toTypedArray()) { which ->
                    val choice = items[which]
                    when (choice) {
                        "下载更新", "下载本卷" -> enqueuePapers(listOf(paper.gid))
                        "检查更新" -> checkUpdates(listOf(paper.gid), "这一卷")
                        else -> confirmDeleteDownload(paper)
                    }
                }
            }
        }
    }

    private fun confirmDeleteDownload(paper: Paper) {
        FbDialog.confirm(
            requireContext(),
            message = buildString {
                append("删除「").append(paper.name).append("」的离线正文？\n\n")
                append("· 只删除正文、配图与离线包；可重新下载，可能需要联网\n")
                append("· 作答记录、草稿、收藏、笔记、已掌握与复习进度都会保留\n")
                append("· 不删除服务端题库")
            },
            title = "删除离线内容？",
            okText = getString(R.string.action_delete),
            cancelText = getString(R.string.action_cancel),
            destructive = true,
            onOk = { deleteDownload(paper) },
        )
    }

    private fun deleteDownload(paper: Paper) {
        if (paperOperationBusy) return
        val repo = repository() ?: return
        paperOperationBusy = true
        viewLifecycleOwner.lifecycleScope.launch {
            try {
                val removed = repo.deleteDownload(paper.gid)
                if (_binding == null) return@launch
                if (removed) {
                    refresh()
                    toast("已删除离线内容，学习记录已保留")
                } else {
                    FbDialog.alert(requireContext(), "没有找到可删除的离线内容。")
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (_binding == null) return@launch
                FbDialog.confirm(
                    requireContext(),
                    "删除「${paper.name}」离线内容失败。\n\n${e.message ?: "请重试。"}",
                    title = "删除失败",
                    okText = "重试",
                    cancelText = "关闭",
                    onOk = { confirmDeleteDownload(paper) },
                )
            } finally {
                paperOperationBusy = false
            }
        }
    }

    private fun checkUpdates(gids: Collection<String>, label: String) {
        val session = CloudSync.load(requireContext()) ?: return toast("请先登录服务器")
        if (gids.isEmpty()) return toast("这些卷还没有在线目录 gid，请先在设置里全量同步一次")
        val repo = PaperDownloads.bindSession(requireContext(), session)
        viewLifecycleOwner.lifecycleScope.launch {
            val updates = withContext(Dispatchers.IO) { repo.checkUpdates(session, gids) }
            refresh()
            toast(if (updates > 0) "$label 有 $updates 卷可更新，点状态胶囊查看" else "$label 已是最新")
        }
    }

    private fun toast(text: String) {
        if (_binding == null) return
        Toast.makeText(requireContext(), text, Toast.LENGTH_SHORT).show()
    }

    // ---------------------------------------------------------------- 开练

    /**
     * 开一场考试：整卷 / 整组 / 大类 / 材料都走这里。
     *
     * 安卓端固定按**考试**模板开卷（不提供练习 / 背题模板）：作答后不即时判分，
     * 交卷后再看答案与解析。[order] 只在首页长按菜单选「随机顺序」时传。
     */
    private fun startExam(
        paperId: Long,
        name: String,
        scopeKey: String = "",
        order: String? = null,
    ) {
        // 未下载的卷不偷偷开空卷：先提示下载，用户确认后加入队列。
        val paper = visiblePapers().firstOrNull { it.id == paperId }
        if (paper != null && paper.needsDownload) {
            promptDownload(paper)
            return
        }
        viewLifecycleOwner.lifecycleScope.launch {
            val total = withContext(Dispatchers.IO) {
                if (scopeKey.isBlank()) {
                    db.getPaperOrGroup(paperId)?.questions?.size ?: 0
                } else {
                    val paper = db.getPaperOrGroup(paperId) ?: return@withContext 0
                    val structure = com.lytree.qbank.data.model.PaperStructure(paper.questions)
                    com.lytree.qbank.data.model.ExamScope.fromKey(scopeKey)
                        .resolve(structure).size
                }
            }
            if (_binding == null || !isAdded) return@launch
            com.lytree.qbank.ui.exam.StartExamDialog.show(
                requireContext(), name, total, com.lytree.qbank.data.cloud.PaceSyncCoordinator.available(requireContext()),
            ) { result ->
                val options = if (order == "random") result.options.copy(randomOrder = true) else result.options
                launchExam(paperId, name, scopeKey, order, options, result.practice,result.pace)
            }
        }
    }

    private fun launchExam(
        paperId: Long,
        name: String,
        scopeKey: String,
        order: String?,
        selection: com.lytree.qbank.engine.ExamSelectionOptions?,
        /** true = 练习模式（正计时 + 即时判分）；false = 考试模式（倒计时） */
        practice: Boolean = false,
        pace:Boolean=false,
    ) {
        // 错题本 / 收藏夹的「当前试卷」筛选靠它：真实试卷才记，整组虚拟卷（负数）不记。
        if (paperId > 0) {
            requireContext().getSharedPreferences("exam_prefs", android.content.Context.MODE_PRIVATE)
                .edit().putLong("last_paper_id", paperId).apply()
        }
        startActivity(Intent(requireContext(), ExamActivity::class.java).apply {
            putExtra(ExamActivity.EXTRA_PAPER_ID, paperId)
            // 卷名不带范围，范围单独带：答题页自己拼「卷名 · 资料分析」
            putExtra(ExamActivity.EXTRA_PAPER_NAME, name)
            putExtra(ExamActivity.EXTRA_SCOPE_KEY, scopeKey)
            putExtra(ExamActivity.EXTRA_PACE_CONFIGURE,pace)
            // 开考弹窗选的模式落到会话模板：练习走正计时，考试走倒计时
            putExtra(
                ExamActivity.EXTRA_SESSION_PRESET,
                if (practice) SessionPreset.PAPER_PRACTICE.code else SessionPreset.PAPER_EXAM.code,
            )
            val selectedOrder = selection?.randomOrder?.let { if (it) "random" else "paper" } ?: order
            selectedOrder?.let { putExtra(ExamActivity.EXTRA_ORDER, it) }
            if (selection != null) {
                putExtra(ExamActivity.EXTRA_NEW_SESSION, true)
                putExtra(ExamActivity.EXTRA_COUNT, selection.count)
                putExtra(ExamActivity.EXTRA_UNANSWERED_ONLY, selection.unansweredOnly)
            }
        })
    }

    /** 大类 / 材料：答题页按范围切题，记录与进度也按范围分桶 */
    private fun answerScope(paperId: Long, scopeKey: String) {
        val paper = visiblePapers().firstOrNull { it.id == paperId } ?: return
        startExam(paperId, paper.name, scopeKey)
    }

    // ---------------------------------------------------------------- 层级展开

    /**
     * 展开 / 收起一份卷的大类。
     *
     * 结构是**懒加载**的：第一次展开才读这份卷的题目、建 [PaperStructure]；
     * 之后折叠再展开直接用缓存，首页不用一上来就把几十份卷的题目读进内存。
     */
    private fun togglePaper(paper: Paper, expand: Boolean) {
        if (!expand) {
            expandedPapers.remove(paper.id)
            saveExpanded()
            render()
            return
        }
        expandedPapers.add(paper.id)
        saveExpanded()
        if (structures.containsKey(paper.id)) {
            render()
            return
        }
        viewLifecycleOwner.lifecycleScope.launch {
            val structure = withContext(Dispatchers.IO) {
                db.getPaper(paper.id)?.let { PaperStructure(it.questions) }
            }
            if (_binding == null) return@launch
            if (structure != null) structures[paper.id] = structure
            render()
        }
    }

    /** 展开 / 收起某个大类的材料 */
    private fun toggleSection(key: String) {
        if (!expandedSections.remove(key)) expandedSections.add(key)
        saveExpanded()
        render()
    }

    // ---------------------------------------------------------------- 组（标题）

    private fun toggle(set: PaperSet, fold: Boolean) {
        val key = adapter.keyOf(set)
        if (fold) activeFolds.add(key) else activeFolds.remove(key)
        if (activeFolds === collapsed) saveCollapsed()
        // 折叠只是重排节点，不必回库再读一遍
        render()
    }

    /**
     * 单卷操作：随机顺序开考 + 元数据编辑。
     * 安卓端只有考试一种开考口径，练习 / 背题模板入口已下线。
     */
    private fun showPaperMetaActions(paper: Paper) {
        viewLifecycleOwner.lifecycleScope.launch {
            val context=requireContext()
            val s=CloudSync.load(context)
            val (privateAvailable,essayAvailable,mathAvailable)=withContext(Dispatchers.IO) {
                val privateAvailable=if(s==null||!paper.isLocallyUsable||paper.gid.isBlank()) false else runCatching {
                    val full=db.getPaper(paper.id)
                    full!=null && com.lytree.qbank.data.ai.PrivateMixedPracticeRules.supports(full.questions,com.lytree.qbank.data.ai.PrivatePaperPracticeClient(context).capability(s),com.lytree.qbank.data.ai.PrivateMixedPracticeRules.enabled(context))
                }.getOrDefault(false)
                // 只信中心当前账号的已发布申论配置；旧中心/失败不显示入口。
                val essayAvailable=if(s==null||paper.gid.isBlank()||(paper.profile.name!="SHENLUN"&&(paper.subjectiveCount?:0)==0)) false else try{
                    val client=EssayLearningClient(context)
                    client.capability(s)&&client.catalog(s).papers.any{it.gid==paper.gid}
                }catch(e:CancellationException){throw e}catch(_:Exception){false}
                val mathAvailable=if(s==null||paper.gid.isBlank()||paper.profile.name!="MATH")false else try{val client=com.lytree.qbank.data.cloud.MathTimedClient(context,s);client.capability()&&client.catalog().let{c->c.papers.any{it.gid==paper.gid}||c.attempts.any{it.paper==paper.gid}}}catch(e:CancellationException){throw e}catch(_:Exception){false}
                Triple(privateAvailable,essayAvailable,mathAvailable)
            }
            if(isAdded && _binding!=null && CloudSync.load(context)==s) showPaperMetaActions(paper,privateAvailable,essayAvailable,mathAvailable)
        }
    }
    private fun showPaperMetaActions(paper:Paper,privateAvailable:Boolean,essayAvailable:Boolean,mathAvailable:Boolean) {
        val actions = arrayOf(
            "随机顺序开考（打乱大题 / 材料组）",
            "打印版（A4 / PDF）",
            if (paper.isLocallyUsable) "管理离线内容（版本 / 删除）" else "下载离线内容",
            "检查这一卷是否有新版本",
            "改来源卷种（${paper.sourceKind.label}）",
            "改考试年份（${paper.examYear.ifBlank { "未填" }}）",
            "改考试地区（${paper.examRegion.ifBlank { "未填" }}）",
            if (paper.isLocallyUsable) "试卷详情 · 按题型预览" else "下载后预览试卷",
        ) + (if(privateAvailable) arrayOf("纸质答卷练习（不限时）") else emptyArray()) +
            (if(essayAvailable) arrayOf("申论训练（严格计时）") else emptyArray()) + (if(mathAvailable) arrayOf("数学限时正式作答（中心收件）") else emptyArray())
        val privateIndex=if(privateAvailable)8 else -1
        val essayIndex=if(essayAvailable)8+(if(privateAvailable)1 else 0) else -1
        val mathIndex=if(mathAvailable)8+(if(privateAvailable)1 else 0)+(if(essayAvailable)1 else 0) else -1
        FbDialog.list(requireContext(), title = paper.name, items = actions) { index ->
            when (index) {
                0 -> startExam(paper.id, paper.name, order = "random")
                1 -> openPrintPreview(paper)
                2 -> showDownloadState(paper)
                3 -> checkUpdates(listOf(paper.gid), "「${paper.name}」")
                4 -> FbDialog.list(
                    requireContext(),
                    title = "来源卷种",
                    message = "旧卷默认「其他」，不会按卷名自动猜真题",
                    items = PaperKind.entries.map { it.label }.toTypedArray(),
                ) { pick ->
                    updatePaperMeta(paper.id, sourceKind = PaperKind.entries[pick])
                }
                5 -> FbDialog.input(
                    requireContext(),
                    title = "考试年份",
                    initial = paper.examYear,
                    hint = "如 2024、2024下半年；留空表示清除",
                    multiline = false,
                    onOk = { text -> updatePaperMeta(paper.id, examYear = text) },
                )
                6 -> FbDialog.input(
                    requireContext(),
                    title = "考试地区",
                    initial = paper.examRegion,
                    hint = "如 国考、浙江省考；留空表示清除",
                    multiline = false,
                    onOk = { text -> updatePaperMeta(paper.id, examRegion = text) },
                )
                7 -> if (!paper.isLocallyUsable) promptDownload(paper) else startActivity(
                    Intent(requireContext(), PaperDetailActivity::class.java)
                        .putExtra(PaperDetailActivity.EXTRA_PAPER_ID, paper.id)
                        .putExtra(PaperDetailActivity.EXTRA_PAPER_NAME, paper.name)
                )
                privateIndex -> if(privateAvailable) startActivity(Intent(requireContext(),PrivatePaperPracticeActivity::class.java).putExtra(PrivatePaperPracticeActivity.PAPER,paper.id))
                essayIndex -> if(essayAvailable) startActivity(Intent(requireContext(),EssayLearningActivity::class.java).putExtra(EssayLearningActivity.PAPER,paper.gid))
                mathIndex -> if(mathAvailable) startActivity(Intent(requireContext(),com.lytree.qbank.ui.math.MathTimedActivity::class.java).putExtra(com.lytree.qbank.ui.math.MathTimedActivity.PAPER,paper.gid))
            }
        }
    }

    /** 打印版：只读 PDF，由服务端排版；需要该卷已发布到服务器。 */
    private fun openPrintPreview(paper: Paper) {
        viewLifecycleOwner.lifecycleScope.launch {
            val gid = withContext(Dispatchers.IO) { db.gidOf("paper", paper.id) }
            if (!isAdded) return@launch
            PaperPrintPreview.show(
                requireContext(),
                viewLifecycleOwner.lifecycleScope,
                paper.name,
                gid,
            )
        }
    }

    private fun updatePaperMeta(
        paperId: Long,
        sourceKind: PaperKind? = null,
        examYear: String? = null,
        examRegion: String? = null,
    ) {
        lifecycleScope.launch {
            withContext(Dispatchers.IO) {
                db.updatePaperMetadata(
                    paperId,
                    sourceKind = sourceKind,
                    examYear = examYear,
                    examRegion = examRegion,
                )
            }
            refresh()
        }
    }

    private fun showSetActions(set: PaperSet) {
        val allPapers = subtreePapers(set)
        // 归档和删除影响整个套卷，确认数量包括另一栏的卷。
        val full = fullSets[set.id] ?: return
        val childCount = full.children.size
        val fullCount = subtreePapers(full).size
        val items = ArrayList<String>()
        val downloadGids = allPapers.map { it.gid }.filter { it.isNotBlank() }
        val downloadIndex = if (downloadGids.isNotEmpty()) {
            items.add("下载 / 更新整组（${downloadGids.size} 卷）"); items.size - 1
        } else {
            -1
        }
        val checkIndex = if (downloadGids.isNotEmpty()) {
            items.add("检查整组更新"); items.size - 1
        } else {
            -1
        }
        val deleteDownloadIndex = if (allPapers.any { it.isLocallyUsable }) {
            items.add("删除整组离线内容（保留学习记录）"); items.size - 1
        } else {
            -1
        }
        val renameIndex = if (set.id > 0) {
            items.add("重命名标题"); items.size - 1
        } else {
            -1
        }
        val archiveIndex = if (set.id > 0 && !set.archived) {
            val suffix = if (childCount > 0) "及 $childCount 个子套卷" else ""
            items.add("仅在本机归档这一组${suffix}（共 $fullCount 份试卷）"); items.size - 1
        } else {
            -1
        }
        items.add(
            if (set.id > 0) {
                val suffix = if (childCount > 0) "及 $childCount 个子套卷" else ""
                "删除这一组${suffix}（两栏共 $fullCount 份试卷）"
            } else {
                "删除这些试卷（${set.paperCount} 份）"
            }
        )
        FbDialog.list(
            context = requireContext(),
            title = set.title,
            items = items.toTypedArray(),
            onPick = { which ->
                when (which) {
                    downloadIndex -> enqueueSet(set)
                    checkIndex -> checkUpdates(downloadGids, "「${set.title}」")
                    deleteDownloadIndex -> confirmDeleteSetDownloads(set)
                    renameIndex -> FbDialog.input(
                        context = requireContext(),
                        title = "重命名标题",
                        initial = set.title,
                        hint = "导入标题",
                        multiline = false,
                        okText = getString(R.string.action_confirm),
                        onOk = { text ->
                            val name = text.trim()
                            if (name.isNotEmpty()) {
                                if (name != set.title && db.findPaperSetByTitle(name, set.parentId) != null) {
                                    FbDialog.alert(requireContext(), "同一层级下已经有同名标题「$name」，换一个吧。")
                                } else {
                                    db.renamePaperSet(set.id, name)
                                    refresh()
                                }
                            }
                        }
                    )
                    archiveIndex -> archiveSet(set)
                    else -> confirmDeleteSet(full)
                }
            }
        )
    }

    /** 归档一整组：数据一点不动，只是首页默认不显示，顶栏「归档」里随时能恢复 */
    private fun archiveSet(set: PaperSet) {
        db.setPaperSetArchived(set.id, true)
        collapsed.remove(adapter.keyOf(set))
        saveCollapsed()
        refresh()
    }

    private fun confirmDeleteSetDownloads(set: PaperSet) {
        val targets = subtreePapers(set).filter { it.isLocallyUsable && it.gid.isNotBlank() }
        if (targets.isEmpty()) {
            toast("这一组没有已下载的离线内容")
            return
        }
        FbDialog.confirm(
            requireContext(),
            message = buildString {
                append("删除「").append(set.title).append("」整组已下载的正文与配图？\n\n")
                append("· ").append(targets.size).append(" 份卷的离线正文、配图与离线包；可重新下载\n")
                append("· 只删除离线内容；作答记录、草稿、收藏、笔记、已掌握与复习进度都会保留\n")
                append("· 不删除题库题目或服务端内容")
            },
            title = "删除整组离线内容？",
            okText = getString(R.string.action_delete),
            cancelText = getString(R.string.action_cancel),
            destructive = true,
            onOk = { deleteSetDownloads(set, targets.map { it.gid }) },
        )
    }

    private fun deleteSetDownloads(set: PaperSet, targetGids: List<String>) {
        if (paperOperationBusy) return
        val repo = repository() ?: return
        paperOperationBusy = true
        viewLifecycleOwner.lifecycleScope.launch {
            try {
                targetGids.forEach { repo.deleteDownload(it) }
                if (_binding == null) return@launch
                refresh()
                toast("已删除整组离线内容，学习记录已保留")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (_binding == null) return@launch
                FbDialog.confirm(
                    requireContext(),
                    "删除「${set.title}」整组离线内容失败；已处理的卷不会回滚。\n\n${e.message ?: "请重试。"}",
                    title = "删除失败",
                    okText = "重新检查并重试",
                    cancelText = "关闭",
                    onOk = { confirmDeleteSetDownloads(set) },
                )
            } finally {
                paperOperationBusy = false
            }
        }
    }

    /** 顶栏「归档」：列出已归档的组，选一组确认恢复 */
    private fun showArchivedSets() {
        if (archivedSets.isEmpty()) {
            FbDialog.alert(
                requireContext(),
                "还没有归档的组。长按组标题选「归档这一组」，就会收进这里；题目和作答记录都保留。"
            )
            return
        }
        val items = archivedSets
            .map { "${it.title}（${it.paperCount} 份试卷 · ${it.questionCount} 题）" }
            .toTypedArray()
        FbDialog.list(
            context = requireContext(),
            title = "已归档的组",
            message = "本机归档只隐藏「本地试卷」中的内容，不影响服务端和学习记录。选一组即可恢复。",
            items = items,
            onPick = { which ->
                val set = archivedSets.getOrNull(which) ?: return@list
                if (set.serverArchived) {
                    FbDialog.alert(requireContext(), "该组已在服务端归档，请在服务端恢复后刷新目录。")
                    return@list
                }
                FbDialog.confirm(
                    requireContext(),
                    "恢复「${set.title}」？恢复后回到首页，题目、作答记录、错题都还在。",
                    okText = "恢复",
                    onOk = {
                        db.setPaperSetArchived(set.id, false)
                        refresh()
                    }
                )
            }
        )
    }

    private fun confirmDeleteSet(set: PaperSet) {
        val allPapers = subtreePapers(set)
        val childCount = set.children.size
        FbDialog.confirm(
            requireContext(),
            message = buildString {
                append("删除「").append(set.title).append("」这一组？\n\n")
                if (childCount > 0) {
                    append("· 连同 ").append(childCount).append(" 个子套卷一起删除\n")
                }
                append("· ").append(allPapers.size).append(" 份卷；")
                append(allPapers.sumOf { it.questionCount }).append(" 道题\n")
                append("· 从目录移除这些试卷，保留练习记录、草稿、笔迹、收藏与笔记。\n")
                append("· 已下载的离线内容需单独清理。")
            },
            title = "删除整组？",
            okText = getString(R.string.action_delete),
            cancelText = getString(R.string.action_cancel),
            destructive = true,
            onOk = { deleteSet(set) },
        )
    }

    private fun deleteSet(set: PaperSet) {
        if (paperOperationBusy) return
        paperOperationBusy = true
        viewLifecycleOwner.lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) {
                    if (set.id > 0) {
                        db.deletePaperSet(set.id)
                    } else {
                        set.papers.forEach { db.deletePaper(it.id) }
                    }
                }
                if (_binding == null) return@launch
                collapsed.remove(adapter.keyOf(set))
                saveCollapsed()
                refresh()
                toast("已移除「${set.title}」，练习记录已保留。")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (_binding == null) return@launch
                FbDialog.confirm(
                    requireContext(),
                    "删除「${set.title}」失败。\n\n${e.message ?: "请重试。"}\n\n可能已有部分卷删除；请刷新查看，必要时用安全备份恢复。",
                    title = "删除失败",
                    okText = "重试",
                    cancelText = "关闭",
                    onOk = { confirmDeleteSet(set) },
                )
            } finally {
                paperOperationBusy = false
            }
        }
    }

    // ---------------------------------------------------------------- 数据

    override fun refresh() {
        // 读列表放后台：首页每次 onResume 都要刷，主线程不再等这次多表查询。
        // 连续刷新时取消上一次，避免旧结果后到把新结果覆盖掉。
        if (_binding == null) return
        refreshJob?.cancel()
        refreshJob = viewLifecycleOwner.lifecycleScope.launch {
            val (loaded, progress) = withContext(Dispatchers.IO) {
                val sets = db.listPaperSets(includeArchived = true, includeDisabledPapers = true)
                val records = db.listRecords().asSequence()
                    .filter { it.paperId > 0 && (it.isDone || it.isOngoing) &&
                        it.preset in listOf("", SessionPreset.PAPER_EXAM.code, SessionPreset.PAPER_PRACTICE.code) }
                    .groupBy { it.paperId to it.scope }
                    .mapValues { (_, rows) -> rows.firstOrNull { it.isOngoing } ?: rows.first() }
                sets to records
            }
            if (_binding == null) return@launch
            adapter.progress = progress
            archivedSets = loaded.filter { it.archived }
            // 保留归档父组，分栏时再决定隐藏整棵子树还是标记本机归档。
            val allRoots = PaperSetTree.roots(loaded, includeArchived = true)
            fullSets = buildMap {
                fun index(set: PaperSet) {
                    put(set.id, set)
                    set.children.forEach(::index)
                }
                allRoots.forEach(::index)
            }
            localRoots = PaperSetTree.forSource(allRoots, local = true)
            remoteRoots = PaperSetTree.forSource(allRoots, local = false, catalogGids = catalogGids.orEmpty())
            // 卷被删 / 重组后，缓存里的结构与展开状态跟着失效，别在树上留下点不开的行
            val ids = (localRoots + remoteRoots).flatMap(::subtreePapers)
                .filter { it.isLocallyUsable }.map { it.id }.toHashSet()
            structures.keys.retainAll(ids)
            expandedPapers.retainAll(ids)
            // 已选择但被归档 / 删除的卷不再参与下载
            val gids = visiblePapers().map { it.gid }.toHashSet()
            selectedPapers.retainAll(gids)
            if (roots.isEmpty()) selecting = false
            updateSource()
            // 上次退出时展开着的卷，回来要把结构补齐再排节点（结构是懒加载的缓存）
            val missing = expandedPapers.filter { it !in structures }
            if (missing.isNotEmpty()) {
                val loadedStructures = withContext(Dispatchers.IO) {
                    missing.mapNotNull { id -> db.getPaper(id)?.let { id to PaperStructure(it.questions) } }
                }
                if (_binding == null) return@launch
                loadedStructures.forEach { (id, structure) -> structures[id] = structure }
            }
            render()
            if(roots.isNotEmpty())restoredList?.let{binding.list.layoutManager?.onRestoreInstanceState(it);restoredList=null}
        }
    }

    private fun switchSource(showLocal: Boolean) {
        if (!showLocal) refreshCatalog()
        if (local == showLocal) return
        local = showLocal
        selecting = false
        selectedPapers.clear()
        updateSource()
        render()
        binding.list.scrollToPosition(0)
    }

    private fun updateSource() {
        fun style(tab: TextView, active: Boolean) {
            tab.isSelected = active
            tab.setBackgroundResource(if (active) R.drawable.bg_bank_tab_active else android.R.color.transparent)
            val color = if (active) R.color.fb_text_title else R.color.fb_text_secondary
            tab.setTextColor(ContextCompat.getColor(requireContext(), color))
            tab.setTypeface(null, if (active) Typeface.BOLD else Typeface.NORMAL)
        }
        style(binding.localPapers, local)
        style(binding.remotePapers, !local)
        updateTitleActions()
        binding.emptyBox.visibility = if (roots.isEmpty()) View.VISIBLE else View.GONE
        val archivedOnly = local && localRoots.isEmpty() && remoteRoots.isEmpty() && archivedSets.isNotEmpty()
        val loading = !local && catalogLoading && catalogGids == null
        binding.empty.text = when {
            archivedOnly -> getString(R.string.empty_papers_archived)
            local -> "暂无本地试卷，下载后即可离线练习。"
            loading -> "正在加载服务端试卷…"
            catalogGids == null -> "未获取到服务端目录，请检查登录状态和网络连接。"
            else -> "服务端暂无可用试卷。"
        }
        val showAction = !archivedOnly && !loading && (local || catalogGids == null || localRoots.isEmpty())
        binding.emptyAction.visibility = if (showAction) View.VISIBLE else View.GONE
        binding.emptyAction.text = if (local) "查看服务端试卷" else getString(R.string.action_server_settings)
    }

    /** 按当前展开状态重排这棵树（不查库） */
    private fun render() {
        if (_binding == null) return
        val filter = binding.studyFilter.checkedRadioButtonId
        val query = binding.catalogSearch.text.toString().trim()
        val filtering = selectedType != CatalogType.ALL || (filter != R.id.filterAll && filter != View.NO_ID)
        val shown = if (!filtering && query.isEmpty()) roots else
            filterPaperCatalog(roots, query) { paper ->
                if (selectedType != CatalogType.ALL && adapter.typeOf(paper) != selectedType) return@filterPaperCatalog false
                val record = adapter.progress[paper.id to ""]
                when (filter) {
                    R.id.filterActive -> record?.isOngoing == true
                    R.id.filterDone -> record?.isDone == true
                    R.id.filterLocal -> paper.isLocallyUsable
                    else -> true
                }
            }
        val keys = mutableSetOf<Long>()
        fun collect(set: PaperSet) {
            keys.add(adapter.keyOf(set))
            set.children.forEach(::collect)
        }
        shown.forEach(::collect)
        val expand = keys.any { it in activeFolds }
        binding.catalogToggle.visibility = if (keys.isEmpty()) View.GONE else View.VISIBLE
        binding.catalogToggle.text = if (expand) "全部展开" else "全部收起"
        binding.catalogToggle.setOnClickListener {
            if (expand) activeFolds.removeAll(keys) else activeFolds.addAll(keys)
            if (activeFolds === collapsed) saveCollapsed()
            render()
        }
        binding.emptyBox.visibility = if (shown.isEmpty()) View.VISIBLE else View.GONE
        if (roots.isNotEmpty() && shown.isEmpty()) {
            binding.empty.text = "当前筛选下暂无试卷"
            binding.emptyAction.visibility = View.GONE
        }
        adapter.submit(
            sets = shown,
            fullSets = if (local) fullSets else emptyMap(),
            collapsed = activeFolds,
            expandedPapers = expandedPapers,
            expandedSections = expandedSections,
            structures = structures,
            downloads = downloadTasks,
            selecting = selecting,
            selected = selectedPapers,
        )
    }

    override fun onResume() {
        super.onResume()
        refresh()
    }

    private fun prefs() = requireContext().getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE)

    private fun loadCollapsed() {
        collapsed.clear()
        prefs().getString(KEY_COLLAPSED, "").orEmpty()
            .split(',')
            .forEach { it.trim().toLongOrNull()?.let(collapsed::add) }
        expandedPapers.clear()
        prefs().getString(KEY_EXPANDED, "").orEmpty()
            .split(',')
            .forEach { it.trim().toLongOrNull()?.let(expandedPapers::add) }
        expandedSections.clear()
        prefs().getString(KEY_SECTIONS, "").orEmpty()
            .split(',')
            .forEach { it.trim().takeIf(String::isNotEmpty)?.let(expandedSections::add) }
    }

    private fun saveCollapsed() {
        prefs().edit().putString(KEY_COLLAPSED, collapsed.joinToString(",")).apply()
    }

    private fun saveExpanded() {
        prefs().edit()
            .putString(KEY_EXPANDED, expandedPapers.joinToString(","))
            .putString(KEY_SECTIONS, expandedSections.joinToString(","))
            .apply()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        loadCollapsed()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean("v4_local",local)
        outState.putString("catalog_type", selectedType.name)
        _binding?.let { b -> outState.putInt("v4_filter",b.studyFilter.checkedRadioButtonId); outState.putParcelable("v4_list",b.list.layoutManager?.onSaveInstanceState()) }
    }

    override fun onDestroyView() {
        quickPanel?.dismiss()
        quickPanel = null
        super.onDestroyView()
        catalogLoading = false
        remoteTypes = null
        remoteRoots = emptyList()
        selecting = false
        selectedPapers.clear()
        _binding = null
    }

    companion object {
        private const val PREFS = "paper_tree"
        private const val KEY_COLLAPSED = "collapsed"

        /** 展开了层级的试卷 id */
        private const val KEY_EXPANDED = "expanded_papers"

        /** 展开了材料的大类键（`paperId:startIndex`） */
        private const val KEY_SECTIONS = "expanded_sections"
    }
}
