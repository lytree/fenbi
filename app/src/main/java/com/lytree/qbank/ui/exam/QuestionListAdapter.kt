package com.lytree.qbank.ui.exam

import com.lytree.qbank.ui.*
import com.lytree.qbank.ui.layout.ModuleHeaders

import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.recyclerview.widget.RecyclerView
import com.lytree.qbank.R
import com.lytree.qbank.data.model.PaperStructure
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.databinding.ItemQuestionPageBinding
import com.lytree.qbank.engine.Policy

/**
 * 题目列表适配器（多题浏览）。
 *
 * 题目块结构：题目行（题号 `N.` + 题型标签 + 标记/笔记/收藏三图标）→ 题干 → 选项 → 解析。
 * 渲染细节全部委托给 [QuestionCardBinder]，与单题浏览的 [QuestionPagerAdapter] 共用一套逻辑。
 *
 * 与 [QuestionPagerAdapter] 的差异只在承载容器与定位方式：这里是连续滚动，
 * 题号在题块内部；那边是一屏一题，靠左右滑动切题。
 *
 * 「材料要不要重复渲染」「大类说明卡挂在哪一题前」都从 [PaperStructure] 取数：
 * 材料组只在组首渲染一次，大类说明只在大类首题出现一次。
 */
class QuestionListAdapter(
    private val questions: List<Question>,
    /** 试卷三级结构；题目集合变化时用 [updateStructure] 换一份 */
    private var structure: PaperStructure = PaperStructure(questions),
    private val answers: MutableMap<Long, String>,
    private val marked: MutableSet<Long>,
    private val favorites: MutableSet<Long>,
    var revealAnswers: Boolean = false,
    private val policyProvider: () -> Policy,
    var fontScale: Float = 1f,
    /** 紧凑模式：收紧行距与选项留白，透传给 [QuestionCardBinder] */
    var compact: Boolean = false,
    /** 夜间模式：透传给 [QuestionCardBinder]，切换后靠 notifyDataSetChanged 重绑生效 */
    var night: Boolean = false,
    /** 分屏右栏：材料在左栏展示，所有卡片都不再重复渲染材料 */
    var hideAllMaterials: Boolean = false,
    /** 分屏右栏：材料模块说明已经在左栏/卷面上出现过，右栏不再重复 */
    var hideModuleHeaders: Boolean = false,
    /** 题号偏移：分屏右栏只装一组题，但题号仍按整卷序号显示 */
    var indexOffset: Int = 0,
    /**
     * 逐题题号（列表下标 → 原卷题号，0 起）。错题解析只翻错题时题号不能连号，
     * 单靠 [indexOffset] 顶不住；不传就退回 `position + indexOffset`。
     */
    private val numberAt: ((Int) -> Int)? = null,
    /**
     * 只读复习（解析页）：选项点不动、也不挂打叉，判色与版式照旧。
     * 解析页在这一项之外还会传 [stats] / [notes]，把作答小结下的统计条与笔记卡画出来。
     */
    var readOnly: Boolean = false,
    /** 右上角「标记 / 收藏」是否显示；解析页显式传 true（看解析时照样能标 / 收） */
    var showMarkFavorite: Boolean = !readOnly,
    /** 右上角「笔」是否显示；解析页接了同一套遮盖层，笔迹要能接着画 */
    var showInk: Boolean = !readOnly,
    /** 解析页统计两项（题目 id → 统计）；不传就没有统计行 */
    private val stats: Map<Long, QuestionStats>? = null,
    /** 解析页笔记（题目 id → 正文）；传了（哪怕全空）才画笔记卡 */
    private val notes: Map<Long, String>? = null,
    onMarkToggle: (Question) -> Unit,
    onFavoriteToggle: (Question) -> Unit,
    onNoteClicked: (Question) -> Unit,
    /** 点卡片上的「笔」→ 进手写标注；不传时退回旧行为（打开笔记） */
    onInkClicked: (Question) -> Unit = onNoteClicked,
    onAnswerChanged: (Question) -> Unit,
    bindExamEnd: ((ItemQuestionPageBinding, Int) -> Unit)? = null,
    onTextAnswerChanged: ((Question) -> Unit)? = null,
    onStructuredAnswerChanged: ((Question, Any, String) -> Unit)? = null,
    structuredLocked:(()->Boolean)?=null,
    gapScratchProvider:((Question)->com.lytree.qbank.engine.SevenGapScratch?)?=null,
    onGapScratch:((Question,com.lytree.qbank.engine.SevenGapScratch)->Unit)?=null,
    /** 材料卡右上角「弹出材料」 */
    onMaterialExpand: ((Question) -> Unit)? = null,
    /** 当前题的结构化草稿；未传时从 answers 旧摘要恢复。 */
    private val answerStateProvider: ((Question) -> com.lytree.qbank.data.model.AnswerState?)? = null,
    private val resultProvider: ((Question) -> com.lytree.qbank.data.model.AnswerResult?)? = null,
    private val snapshotCompatible: Boolean = true,
    private val onFullScreenWrite: ((Question, String) -> Unit)? = null,
    private val practiceLayout: Boolean = false,
    private val paperTextConfig: PaperTextConfig = PaperTextConfig()
) : RecyclerView.Adapter<QuestionListAdapter.VH>() {

    private val cb = QuestionCardBinder.Callbacks(
        onMarkToggle = onMarkToggle,
        onFavoriteToggle = onFavoriteToggle,
        onInkClicked = onInkClicked,
        onNoteClicked = onNoteClicked,
        onAnswerChanged = onAnswerChanged,
        bindExamEnd = bindExamEnd,
        onTextAnswerChanged = onTextAnswerChanged,
        onStructuredAnswerChanged = onStructuredAnswerChanged,
        structuredLocked=structuredLocked,gapScratchProvider=gapScratchProvider,onGapScratch=onGapScratch,
        onFullScreenWrite = onFullScreenWrite,
        paperTextConfig = paperTextConfig,
        onMaterialExpand = onMaterialExpand,
        // 长材料收起来先看题，再展开对数据——树上那个 disclosure 箭头点下去就是这件事
        onMaterialToggle = { q -> toggleMaterial(q) }
    )

    /**
     * 已收起的材料组（元素是**组首题在整卷里的下标**）。
     *
     * 只放在适配器里、不落库：折叠是「这一次翻卷子的临时状态」，
     * 下次进来还是一屏材料全长展开——不然用户会以为材料丢了。
     */
    private val collapsedGroups = HashSet<Int>()

    class VH(val binding: ItemQuestionPageBinding) : RecyclerView.ViewHolder(binding.root)

    /** 换一份结构（补答案后重读整卷时用）；分组变了要整表重绑 */
    fun updateStructure(structure: PaperStructure) {
        this.structure = structure
        notifyDataSetChanged()
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH =
        // 列宽（手机撑满 / 平板 820dp 居中）由 activity_exam.xml 的约束负责，
        // 这里不再按 displayMetrics 反算左右 margin——多窗口、分屏、旋转时那套算法都不准。
        VH(ItemQuestionPageBinding.inflate(LayoutInflater.from(parent.context), parent, false))

    override fun getItemCount() = questions.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val ctx = holder.binding.root.context
        val q = questions[position]
        // 本题在卷面树上的位置：「材料组」内才有脊线，组首还多一个材料节点
        val group = structure.groupAt(position)
        val inTree = group?.isMaterialGroup == true && !hideAllMaterials
        val rail = if (inTree) {
            QuestionCardBinder.RailMark(
                above = position > group.startIndex,
                below = position < group.endIndex - 1,
                materialNode = position == group.startIndex
            )
        } else {
            null
        }
        QuestionCardBinder.bind(
            b = holder.binding,
            // 错题解析的题号不连号：调用方给映射就按原卷题号写，否则按列表下标 + 偏移
            position = numberAt?.invoke(position) ?: (position + indexOffset),
            q = q,
            answers = answers,
            marked = marked,
            favorites = favorites,
            revealAnswers = revealAnswers,
            policy = policyProvider(),
            fontScale = fontScale,
            compact = compact,
            cb = cb,
            night = night,
            // 资料分析常是一则材料带多题：材料只在材料组的第一题渲染一次，
            // 后面的题接着往下排（对齐参考应用的连续卷面）
            hideMaterial = hideAllMaterials || !structure.isGroupStart(position),
            // 「弹出材料」只给一材料多题的组留入口（组内只有一题时材料在卡上已完整显示）
            materialGroupSize = group?.count ?: 1,
            // 大类说明卡：同一个大类只在首题出现一次（对齐参考应用的「资料分析 (20题)」）
            moduleHeader = if (hideModuleHeaders) {
                null
            } else {
                structure.sectionAt(position)
                    ?.takeIf { structure.isSectionStart(position) }
                    ?.let { ModuleHeaders.headerOf(ctx, it) }
            },
            rail = rail,
            materialLabel = if (inTree) {
                ctx.getString(R.string.tree_material_label, structure.materialOrdinal(group))
            } else {
                null
            },
            materialCollapsed = inTree &&
                position == group.startIndex && group.startIndex in collapsedGroups,
            // 解析页：选项只读，但笔 / 标记 / 收藏照旧；统计与笔记卡只在传了才画
            readOnly = readOnly,
            showMarkFavorite = showMarkFavorite,
            showInk = showInk,
            showQuestionPen = practiceLayout,
            practiceList = practiceLayout,
            stats = stats,
            notes = notes,
            answerState = answerStateProvider?.invoke(q),
            savedResult = resultProvider?.invoke(q),
            snapshotCompatible = snapshotCompatible,
        )
    }

    /** 题目 id → 列表下标（解析页点了星标 / 记完笔记只重绑这一张卡）；找不到返回 -1 */
    fun indexOfQuestion(questionId: Long): Int =
        questions.indexOfFirst { it.id == questionId }

    /** 收起 / 展开一则材料：只有组首那张卡上有材料正文，重绑它一个就够 */
    private fun toggleMaterial(q: Question) {
        val group = structure.groupOf(q) ?: return
        if (!group.isMaterialGroup) return
        if (!collapsedGroups.remove(group.startIndex)) collapsedGroups.add(group.startIndex)
        notifyItemChanged(group.startIndex)
    }

    companion object {
        /** 兼容旧调用点（资料分析分屏页还在用）：选项徽标两态 */
        fun applyCircleState(item: com.lytree.qbank.databinding.ItemOptionBinding, selected: Boolean) =
            QuestionCardBinder.applyCircleState(item, selected)

        fun fmtScore(v: Double): String = QuestionCardBinder.fmtScore(v)
    }
}
