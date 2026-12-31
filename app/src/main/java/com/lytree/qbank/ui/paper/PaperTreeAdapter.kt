package com.lytree.qbank.ui.paper

import com.lytree.qbank.data.model.ExamRecord
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.RecyclerView
import com.lytree.qbank.R
import com.lytree.qbank.data.db.PaperSet
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.ExamScope
import com.lytree.qbank.data.model.Paper
import com.lytree.qbank.data.model.PaperStructure
import com.lytree.qbank.data.offline.DownloadTask
import com.lytree.qbank.databinding.ItemPaperBinding
import com.lytree.qbank.databinding.ItemPaperLevelBinding
import com.lytree.qbank.databinding.ItemPaperSetBinding
import java.util.Locale

/**
 * 首页试卷树：**导入组 → 试卷 → 大类 → 材料** 四级，一层层摊开。
 *
 * 试卷、大类和材料都能直接作答（[ExamScope] 负责把范围带进答题页）：
 *
 * ```
 * 2024国考行测           6 份 · 240 题
 *   资料分析             30 题  ›                     ← 整卷作答
 *     资料分析           20 题  ›                     ← 只做这个大类
 *       材料1             5 题                        ← 只做这一则材料
 * ```
 *
 * 层级是**懒加载**的：试卷行展开时才读题、建 [PaperStructure]，首页不用一次性把几十份卷的
 * 题目全读进内存。展开状态由 Fragment 持有（跨刷新 / 切 Tab 保持）。
 */
class PaperTreeAdapter(val columns: Int = 1) : RecyclerView.Adapter<RecyclerView.ViewHolder>() {

    private sealed interface Node {
        data class Header(val set: PaperSet, val collapsed: Boolean, val depth: Int) : Node {
            val tile get() = depth == 0 && collapsed
        }

        /** 一份卷：点整行 = 整卷作答；点左侧箭头 = 展开层级 */
        data class Row(
            val paper: Paper,
            val archived: Boolean,
            val expanded: Boolean,
            val moduleCount: Int,
            val depth: Int,
        ) : Node

        /** 一个大类：点整行 = 只做这个大类；有材料时箭头可展开 */
        data class SectionRow(
            val paperId: Long,
            val title: String,
            val count: Int,
            val scopeKey: String,
            val sectionKey: String,
            val expanded: Boolean,
            val expandable: Boolean,
            val depth: Int,
        ) : Node

        /** 一则材料：点整行 = 只做这一则材料 */
        data class MaterialRow(
            val paperId: Long,
            val title: String,
            val count: Int,
            val scopeKey: String,
            val depth: Int,
        ) : Node
    }

    private val nodes = ArrayList<Node>()
    var progress: Map<Pair<Long, String>, ExamRecord> = emptyMap()
    internal var typeOf: (Paper) -> CatalogType? = { catalogType(it.questionCount, it.subjectiveCount) }
    var onRecord: ((ExamRecord) -> Unit)? = null

    var onPaperClick: ((Paper) -> Unit)? = null
    var onPaperLongClick: ((Paper) -> Unit)? = null
    var onProfileClick: ((Paper) -> Unit)? = null

    /** 点了组标题：参数是这一组和「点完之后是否收起」 */
    var onToggleSet: ((PaperSet, Boolean) -> Unit)? = null
    var onSetLongClick: ((PaperSet) -> Unit)? = null

    /** 点了试卷左侧的箭头：展开 / 收起这份卷的大类 */
    var onTogglePaper: ((Paper, Boolean) -> Unit)? = null

    /** 点了某个大类左侧的箭头：展开 / 收起这一类的材料（参数是 sectionKey） */
    var onToggleSection: ((String) -> Unit)? = null

    /** 点了大类 / 材料行：按范围开练（题目页自己算标题） */
    var onAnswerScope: ((paperId: Long, scopeKey: String) -> Unit)? = null

    /** 多选下载：点行只切换勾选，不进入答题 */
    var onTogglePaperSelect: ((Paper) -> Unit)? = null
    var onToggleSetSelect: ((PaperSet) -> Unit)? = null

    /** 点下载状态胶囊：查看失败原因 / 重试 / 更新入口 */
    var onDownloadStateClick: ((Paper) -> Unit)? = null

    private var downloads: Map<String, DownloadTask> = emptyMap()
    private var selecting = false
    private var selected: Set<String> = emptySet()
    private var fullSets: Map<Long, PaperSet> = emptyMap()

    /**
     * @param collapsed 已收起的组 id；组 id 为 0（未分组）时用 [UNGROUPED_KEY] 表示
     * @param expandedPapers 已展开大类的试卷 id
     * @param expandedSections 已展开材料的 sectionKey 集合（见 [sectionKey]）
     * @param structures 已加载的试卷结构（只有展开过的卷才在里面）
     * @param downloads 进行中的下载任务，按 paper gid 索引
     */
    fun submit(
        sets: List<PaperSet>,
        collapsed: Set<Long>,
        expandedPapers: Set<Long>,
        expandedSections: Set<String>,
        structures: Map<Long, PaperStructure>,
        downloads: Map<String, DownloadTask> = emptyMap(),
        selecting: Boolean = false,
        selected: Set<String> = emptySet(),
        fullSets: Map<Long, PaperSet> = emptyMap(),
    ) {
        this.fullSets = fullSets
        this.downloads = downloads
        this.selecting = selecting
        this.selected = selected
        nodes.clear()
        sets.forEach { set ->
            addSet(set, depth = 0, collapsed, expandedPapers, expandedSections, structures)
        }
        notifyDataSetChanged()
    }

    /**
     * 套卷树按 DFS 摊平：**父套卷 → 自己直接挂的卷 → 子套卷（再往里缩一格）**。
     * 深度不限；子套卷的卷、大类、材料依次多缩一层。
     */
    private fun addSet(
        set: PaperSet,
        depth: Int,
        collapsed: Set<Long>,
        expandedPapers: Set<Long>,
        expandedSections: Set<String>,
        structures: Map<Long, PaperStructure>,
    ) {
        val folded = keyOf(set) in collapsed
        nodes.add(Node.Header(set, folded, depth))
        if (folded) return
        set.papers.forEach { paper ->
            addPaper(paper, set.archived, depth, expandedPapers, expandedSections, structures)
        }
        set.children.forEach { child ->
            addSet(child, depth + 1, collapsed, expandedPapers, expandedSections, structures)
        }
    }

    private fun addPaper(
        paper: Paper,
        archived: Boolean,
        depth: Int,
        expandedPapers: Set<Long>,
        expandedSections: Set<String>,
        structures: Map<Long, PaperStructure>,
    ) {
        val structure = structures[paper.id]
        val expanded = paper.id in expandedPapers && structure != null
        nodes.add(
            Node.Row(
                paper = paper,
                archived = archived,
                expanded = expanded,
                moduleCount = structure?.sections?.size ?: 0,
                depth = depth,
            )
        )
        if (!expanded) return
        structure!!.sections.forEach { section ->
            val key = sectionKey(paper.id, section.startIndex)
            val expandable = section.groups.any { it.isMaterialGroup }
            val sectionExpanded = expandable && key in expandedSections
            nodes.add(
                Node.SectionRow(
                    paperId = paper.id,
                    title = section.name ?: UNCATEGORIZED,
                    count = section.count,
                    scopeKey = ExamScope.ofSection(section).key,
                    sectionKey = key,
                    expanded = sectionExpanded,
                    expandable = expandable,
                    depth = depth,
                )
            )
            if (!sectionExpanded) return@forEach
            // 材料序号在同一大类内从 1 数，与 ExamScope.label() 的「材料N」一致
            section.groups.filter { it.isMaterialGroup }.forEachIndexed { index, group ->
                nodes.add(
                    Node.MaterialRow(
                        paperId = paper.id,
                        title = MATERIAL_FMT.format(index + 1),
                        count = group.count,
                        scopeKey = ExamScope.ofMaterial(group).key,
                        depth = depth,
                    )
                )
            }
        }
    }

    /** 组自己直接挂的卷 + 所有子孙套卷里的卷 */
    private fun subtreePapers(set: PaperSet, skipArchived: Boolean = false): List<Paper> =
        if (skipArchived && set.archived) emptyList()
        else set.papers + set.children.flatMap { subtreePapers(it, skipArchived) }

    /** 折叠状态用的键：未分组（id = 0）用 -1，避免和真实 id 撞上 */
    fun keyOf(set: PaperSet): Long = if (set.id > 0) set.id else UNGROUPED_KEY

    /** 大类展开状态的键：一份卷里同一个大类只会有一段（连续相同 subject 才成段），起题号足够区分 */
    fun sectionKey(paperId: Long, startIndex: Int): String = "$paperId:$startIndex"

    override fun getItemViewType(position: Int): Int = when (nodes[position]) {
        is Node.Header -> TYPE_SET
        is Node.Row -> TYPE_PAPER
        else -> TYPE_LEVEL
    }

    class SetVH(val binding: ItemPaperSetBinding) : RecyclerView.ViewHolder(binding.root)
    class PaperVH(val binding: ItemPaperBinding) : RecyclerView.ViewHolder(binding.root)
    class LevelVH(val binding: ItemPaperLevelBinding) : RecyclerView.ViewHolder(binding.root)

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RecyclerView.ViewHolder {
        val inflater = LayoutInflater.from(parent.context)
        return when (viewType) {
            TYPE_SET -> SetVH(ItemPaperSetBinding.inflate(inflater, parent, false))
            TYPE_PAPER -> PaperVH(ItemPaperBinding.inflate(inflater, parent, false))
            else -> LevelVH(ItemPaperLevelBinding.inflate(inflater, parent, false))
        }
    }

    override fun getItemCount() = nodes.size

    // 只有收起的顶层套卷并排，展开后整棵子树独占行，避免相邻套卷的内容混排。
    fun spanSize(position: Int): Int {
        val node = nodes[position]
        return if (node is Node.Row && !node.expanded) 1 else columns
    }

    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
        when (val node = nodes[position]) {
            is Node.Header -> bindHeader(holder as SetVH, node)
            is Node.Row -> bindPaper(holder as PaperVH, node)
            is Node.SectionRow -> bindSection(holder as LevelVH, node)
            is Node.MaterialRow -> bindMaterial(holder as LevelVH, node)
        }
    }

    private fun bindHeader(holder: SetVH, node: Node.Header) {
        val set = node.set
        holder.binding.arrow.rotation = if (node.collapsed) 0f else 180f
        holder.binding.arrow.setBackgroundResource(if (node.depth == 0) R.drawable.bg_catalog_expand_root else R.drawable.bg_catalog_expand_child)
        holder.binding.arrow.setColorFilter(ContextCompat.getColor(holder.itemView.context,
            if (node.depth == 0) R.color.fb_circle_on else R.color.fb_card_bg))
        holder.binding.arrow.contentDescription = if (node.collapsed) "展开套卷" else "收起套卷"
        // 多选 / 下载按整棵子树算
        val groupPapers = subtreePapers(set)
        val groupGids = groupPapers.map { it.gid }.filter { it.isNotBlank() }
        val selectedCount = groupGids.count { it in selected }
        holder.binding.title.text = buildString {
            if (selecting && selectedCount > 0) append("✓ ")
            if (set.archived) append("已归档 · ")
            append(set.title)
        }
        indent(holder.binding.root, node.depth)
        // 本地栏补齐未下载的卷，服务端栏只统计目录中可见的卷。
        val online = (fullSets[set.id]?.let { subtreePapers(it, skipArchived = true) } ?: groupPapers)
            .filter { it.gid.isNotBlank() && (fullSets.isEmpty() || !it.disabled) }
        val ready = online.count { it.isLocallyUsable }
        // 目录未下载的卷没有本地题量，不能把部分下载的题数标作全组总数。
        val missing = groupPapers.sumOf { it.missingAnswers }
        val count = groupPapers.sumOf { it.questionCount }
        val answered = groupPapers.filter { it.isLocallyUsable }.sumOf {
            (progress[it.id to ""]?.answeredCount ?: 0).coerceIn(0, it.questionCount.coerceAtLeast(0))
        }
        holder.binding.subtitle.text = buildList {
            if (count > 0) add("已练 $answered/$count")
            if (set.children.isNotEmpty()) add(set.children.size.toString() + " 个子套卷")
            if (groupPapers.isEmpty()) add("暂无试卷") else add("${groupPapers.size} 份试卷")
            if (count > 0) add(if (ready < online.size) "本地 $count 题" else "$count 题")
        }.joinToString(" · ")
        holder.binding.progress.apply {
            visibility = if (count > 0) View.VISIBLE else View.GONE
            max = count.coerceAtLeast(1)
            progress = answered.coerceIn(0, max)
        }
        holder.binding.missing.text = "缺 $missing"
        holder.binding.missing.contentDescription = "缺 $missing 个答案"
        holder.binding.missing.visibility = if (missing > 0) View.VISIBLE else View.GONE
        holder.binding.select.visibility = if (selecting) View.VISIBLE else View.GONE
        holder.binding.select.alpha = when {
            !selecting -> 0f
            selectedCount == groupGids.size && groupGids.isNotEmpty() -> 1f
            selectedCount > 0 -> 0.55f
            else -> 0.25f
        }
        holder.binding.root.setOnClickListener {
            if (selecting) onToggleSetSelect?.invoke(set) else onToggleSet?.invoke(set, !node.collapsed)
        }
        holder.binding.arrow.setOnClickListener {
            if (selecting) onToggleSetSelect?.invoke(set) else onToggleSet?.invoke(set, !node.collapsed)
        }
        holder.binding.root.setOnLongClickListener {
            if (!selecting) onSetLongClick?.invoke(set)
            true
        }
    }

    private fun bindPaper(holder: PaperVH, node: Node.Row) {
        val p = node.paper
        holder.binding.title.text = p.name
        val record = progress[p.id to ""]?.takeIf { p.isLocallyUsable && !node.archived }
        val ongoing = record?.isOngoing == true
        holder.binding.studyAction.apply {
            visibility = if (selecting || node.archived) View.GONE else View.VISIBLE
            text = when {
                !p.isLocallyUsable -> "下载试卷"
                record == null -> if (p.questionCount > 0) "开始 ${p.questionCount}题" else "开始作答"
                ongoing -> "继续 ${record.answeredCount}/${record.totalCount}"
                record.gradingStatus == "pending_review" -> "待评分"
                else -> "查看报告"
            }
            setOnClickListener { if (record != null) onRecord?.invoke(record) else onPaperClick?.invoke(p) }
        }
        val task = downloads[p.gid]
        val count = if (p.questionCount > 0) p.questionCount else p.questions.size
        val answered = (record?.answeredCount ?: 0).coerceIn(0, count.coerceAtLeast(0))
        holder.binding.subtitle.visibility = View.VISIBLE
        holder.binding.subtitle.text = buildList {
            if (p.isLocallyUsable && !node.archived && count > 0) add("已练 $answered/$count")
            add(p.sourceKind.label)
            typeOf(p)?.let { add(it.label) }
            if (count > 0 || p.isLocallyUsable) add("$count 题")
            if (p.examYear.isNotBlank()) add(p.examYear)
            if (p.examRegion.isNotBlank()) add(p.examRegion)

            if (p.durationMin > 0) add("限时 ${p.durationMin} 分钟")
            if (node.moduleCount > 1) add("${node.moduleCount} 个模块")
            if (p.displayContentRev > 0) add("v${p.displayContentRev}")
        }.joinToString(" · ")
        holder.binding.progress.apply {
            visibility = if (p.isLocallyUsable && !node.archived && count > 0) View.VISIBLE else View.GONE
            max = count.coerceAtLeast(1)
            progress = answered
        }
        // 还缺标准答案的卷子标出来（长按试卷可以补答案）
        holder.binding.missing.text = "缺 ${p.missingAnswers} 答案"
        holder.binding.missing.visibility = if (p.missingAnswers > 0) View.VISIBLE else View.GONE
        val label = if (node.archived) "已归档" else downloadLabel(p, task)
        holder.binding.downloadState.text = label
        holder.binding.downloadState.visibility = if (label.isNullOrBlank()) View.GONE else View.VISIBLE
        holder.binding.downloadState.setOnClickListener { onDownloadStateClick?.invoke(p) }
        holder.binding.select.visibility = if (selecting) View.VISIBLE else View.GONE
        holder.binding.select.alpha = if (p.gid in selected) 1f else 0.25f
        indent(holder.binding.root, node.depth + LEVEL_PAPER)
        holder.binding.root.setOnClickListener {
            if (selecting) onTogglePaperSelect?.invoke(p) else onPaperClick?.invoke(p)
        }
        holder.binding.root.setOnLongClickListener {
            if (!selecting) onPaperLongClick?.invoke(p)
            true
        }
        holder.binding.profileAction.text = p.profile.label
        holder.binding.profileAction.contentDescription = "修改《${p.name}》卷型，当前${p.profile.label}"
        holder.binding.profileAction.visibility = if (selecting) View.GONE else View.VISIBLE
        holder.binding.profileAction.setOnClickListener { onProfileClick?.invoke(p) }
        // 左侧独立箭头只管展开，点整行仍按原逻辑开卷。
        holder.binding.expand.rotation = if (node.expanded) 180f else 0f
        holder.binding.expand.setBackgroundResource(R.drawable.bg_catalog_expand_child)
        holder.binding.expand.setColorFilter(ContextCompat.getColor(holder.itemView.context, R.color.fb_card_bg))
        holder.binding.expand.contentDescription = if (node.expanded) "收起试卷层级" else "展开试卷层级"
        holder.binding.expand.visibility = if (p.isLocallyUsable && !selecting) View.VISIBLE else View.GONE
        holder.binding.expand.setOnClickListener { onTogglePaper?.invoke(p, !node.expanded) }
    }

    /** 下载状态胶囊：状态 + 大小；失败时由 Fragment 弹重试，不在这里改状态。 */
    private fun downloadLabel(paper: Paper, task: DownloadTask?): String? {
        val state = task?.state ?: paper.downloadState
        val size = (task?.totalBytes ?: 0L).takeIf { it > 0 } ?: paper.downloadSizeBytes
        val sizeText = if (size > 0) " · ${formatSize(size)}" else ""
        return when (state) {
            DownloadTask.STATE_QUEUED -> "排队中"
            DownloadTask.STATE_DOWNLOADING -> "下载中 ${((task?.progress ?: 0f) * 100).toInt()}%"
            DownloadTask.STATE_VERIFYING -> "校验中"
            DownloadTask.STATE_INSTALLING -> "安装中"
            DownloadTask.STATE_FAILED -> if (paper.isLocallyUsable) "更新失败 · 重试" else "下载失败 · 重试"
            DownloadTask.STATE_CANCELLED -> "已取消 · 重试"
            DownloadTask.STATE_DOWNLOADED -> if (paper.updateAvailable) "待更新$sizeText" else null
            Paper.DOWNLOAD_LOCAL -> null
            Paper.DOWNLOAD_UPDATE_AVAILABLE -> "待更新$sizeText"
            Paper.DOWNLOAD_INCOMPLETE -> "下载不完整"
            else -> null
        }
    }

    private fun bindSection(holder: LevelVH, node: Node.SectionRow) {
        val b = holder.binding
        val ctx = holder.itemView.context
        b.title.text = node.title
        b.title.setTextSize(
            android.util.TypedValue.COMPLEX_UNIT_PX,
            ctx.resources.getDimension(R.dimen.fb_text_item_title)
        )
        b.title.setTypeface(null, android.graphics.Typeface.BOLD)
        b.title.setTextColor(ContextCompat.getColor(ctx, R.color.fb_text_title))
        b.count.text = ctx.getString(R.string.tree_count, node.count)
        b.chevron.visibility = if (node.expandable) View.VISIBLE else View.INVISIBLE
        b.chevron.rotation = if (node.expanded) 180f else 0f
        b.chevron.setBackgroundResource(R.drawable.bg_catalog_expand_child)
        b.chevron.setColorFilter(ContextCompat.getColor(ctx, R.color.fb_card_bg))
        b.chevron.contentDescription = if (node.expanded) "收起材料" else "展开材料"
        b.chevron.setOnClickListener { onToggleSection?.invoke(node.sectionKey) }
        bindScope(b, node.paperId, node.scopeKey)
        indent(b.root, node.depth + LEVEL_SECTION)
    }

    private fun bindMaterial(holder: LevelVH, node: Node.MaterialRow) {
        val b = holder.binding
        val ctx = holder.itemView.context
        b.title.text = node.title
        b.title.setTextSize(
            android.util.TypedValue.COMPLEX_UNIT_PX,
            ctx.resources.getDimension(R.dimen.fb_text_item_sub)
        )
        b.title.setTypeface(null, android.graphics.Typeface.NORMAL)
        b.title.setTextColor(ContextCompat.getColor(ctx, R.color.fb_text_secondary))
        b.count.text = ctx.getString(R.string.tree_count, node.count)
        b.chevron.visibility = View.INVISIBLE
        b.chevron.setOnClickListener(null)
        bindScope(b, node.paperId, node.scopeKey)
        indent(b.root, node.depth + LEVEL_MATERIAL)
    }

    private fun bindScope(b: ItemPaperLevelBinding, paperId: Long, key: String) {
        val record = progress[paperId to key]?.takeIf { it.totalCount > 0 }
        val draft = record?.takeIf { it.isOngoing }
        b.progress.visibility = if (record == null) View.GONE else View.VISIBLE
        if (record != null) {
            b.progress.max = record.totalCount
            b.progress.progress = record.answeredCount.coerceIn(0, record.totalCount)
            b.count.text = "已练 ${b.progress.progress}/${record.totalCount} 题"
        }
        b.root.setOnClickListener {
            if (draft != null) onRecord?.invoke(draft) else onAnswerScope?.invoke(paperId, key)
        }
    }

    /** 所有行共用页面边距，子套卷与父组下的试卷对齐。深层缩进封顶，给标题留足空间。 */
    private fun indent(view: View, level: Int) {
        val lp = view.layoutParams as? ViewGroup.MarginLayoutParams ?: return
        val base = view.resources.getDimensionPixelSize(
            if (columns > 1) R.dimen.fb_space_4 else R.dimen.fb_page_pad
        )
        lp.marginEnd = base
        val step = (view.resources.displayMetrics.density * INDENT_STEP_DP).toInt()
        lp.marginStart = base + step * level.coerceAtMost(5)
        view.layoutParams = lp
    }

    companion object {
        private const val TYPE_SET = 0
        private const val TYPE_PAPER = 1
        private const val TYPE_LEVEL = 2

        /** 折叠状态里「未分组」这一伪组用的键（不可能是真实 id） */
        const val UNGROUPED_KEY = -1L

        /** 层级：1 = 试卷，2 = 大类，3 = 材料（只影响缩进） */
        private const val LEVEL_PAPER = 1
        private const val LEVEL_SECTION = 2
        private const val LEVEL_MATERIAL = 3
        private const val INDENT_STEP_DP = 14f

        private const val UNCATEGORIZED = "未分类"
        private val MATERIAL_FMT = "材料%d"

        private fun formatScore(value: Double): String =
            if (value % 1.0 == 0.0) value.toInt().toString()
            else String.format(Locale.getDefault(), "%.1f", value)

        private fun formatSize(bytes: Long): String = when {
            bytes >= 1024L * 1024L -> String.format(Locale.CHINA, "%.1f MB", bytes / 1024.0 / 1024.0)
            bytes >= 1024L -> String.format(Locale.CHINA, "%.0f KB", bytes / 1024.0)
            else -> "$bytes B"
        }
    }
}
