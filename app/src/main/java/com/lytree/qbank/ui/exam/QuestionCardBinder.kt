package com.lytree.qbank.ui.exam

import com.lytree.qbank.ui.*
import com.lytree.qbank.ui.render.InlineMarkdown
import com.lytree.qbank.ui.render.MaterialRenderer
import com.lytree.qbank.ui.render.MathRenderer
import com.lytree.qbank.ui.widget.TreeRailView

import android.graphics.Paint
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.lytree.qbank.R
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.databinding.ItemOptionBinding
import com.lytree.qbank.databinding.ItemQuestionPageBinding
import com.lytree.qbank.databinding.ViewModuleHeaderBinding
import com.lytree.qbank.engine.Judge
import com.lytree.qbank.engine.Policy
import com.lytree.qbank.engine.ResponsePayloads
import java.util.Locale

/**
 * 题目卡渲染器。
 *
 * 「单题浏览」（[QuestionPagerAdapter] + ViewPager2）与「多题浏览」
 * （[QuestionListAdapter] + RecyclerView）承载的是同一张卡片 [ItemQuestionPageBinding]，
 * 所以绑定逻辑只能有一份——否则两份实现很快就会出现「单题模式没有字号缩放 / 收藏点了没反应 /
 * 交卷后不出解析」这类只在一侧发生的差异。
 *
 * 这里集中处理：
 * - 题号、题型标签、标记 / 手写 / 收藏 三图标状态与点击；
 * - 题干与选项的字号缩放、选项徽标两态、多选与单选的作答口径；
 * - 交卷后的解析区（正确答案 / 你的答案 / 结果 / 解析）。
 *
 * 选完选项只就地刷新徽标、不触发整卡重绑——单题模式下重绑会把页内滚动位置顶回去。
 */
object QuestionCardBinder {

    /**
     * 模块说明卡。对齐参考应用真机：一个模块（资料分析 / 常识判断…）在卷面上只出现一次，
     * 落在该模块首题的上方，「标题 = 模块名 (N题)」+ 该模块的官方作答说明。
     */
    data class ModuleHeader(val title: String, val desc: String)

    /**
     * 模块说明卡的统一渲染：卷面内嵌（多题浏览 / 分屏右栏）与单题浏览的「说明页」共用，
     * 保证两处的卡片样式、夜间配色一致。
     */
    fun bindModuleCard(b: ViewModuleHeaderBinding, header: ModuleHeader, night: Boolean) {
        val ctx = b.root.context
        b.root.setBackgroundResource(
            if (night) R.drawable.bg_fb_module_night else R.drawable.bg_fb_module
        )
        b.tvModuleTitle.setTextColor(
            ContextCompat.getColor(
                ctx, if (night) R.color.fb_night_text else R.color.fb_module_title
            )
        )
        b.tvModuleTitle.text = header.title
        b.tvModuleDesc.setTextColor(
            ContextCompat.getColor(
                ctx, if (night) R.color.fb_night_text_meta else R.color.fb_text_meta
            )
        )
        b.tvModuleDesc.text = header.desc
        b.tvModuleDesc.visibility = if (header.desc.isBlank()) View.GONE else View.VISIBLE
    }

    /** 卡片上的交互回调，由各适配器在构造时注入 */
    class Callbacks(
        val onMarkToggle: (Question) -> Unit,
        val onFavoriteToggle: (Question) -> Unit,
        /** 点卡片上的「笔」：进手写标注（遮盖层），直接在题目上圈画 */
        val onInkClicked: (Question) -> Unit,
        /** 长按「笔」：编辑本题文字笔记 */
        val onNoteClicked: (Question) -> Unit,
        val onAnswerChanged: (Question) -> Unit,
        /** 文字连续输入：只更新草稿，不触发选择题的自动翻页/首次作答即判色。 */
        val onTextAnswerChanged: ((Question) -> Unit)? = null,
        /** 配对/排序直接提交结构化 payload，避免再从字符串猜测。 */
        val onStructuredAnswerChanged: ((Question, Any, String) -> Unit)? = null,
        val structuredLocked:(()->Boolean)?=null,
        val gapScratchProvider:((Question)->com.lytree.qbank.engine.SevenGapScratch?)?=null,
        val onGapScratch:((Question,com.lytree.qbank.engine.SevenGapScratch)->Unit)?=null,
        /** 全屏写作；为空时题卡仍显示按钮，但只展开/收起题内编辑区。 */
        val onFullScreenWrite: ((Question, String) -> Unit)? = null,
        /** 卷级字数/硬上限配置；题目 response 中显式字段优先。 */
        val paperTextConfig: PaperTextConfig = PaperTextConfig(),
        /** 材料右上角「弹出材料」：把材料单独放大展示 */
        val onMaterialExpand: ((Question) -> Unit)? = null,
        /** 点材料标题栏：收起 / 展开材料正文（不传 = 不给折叠入口） */
        val onMaterialToggle: ((Question) -> Unit)? = null,
        val bindExamEnd: ((ItemQuestionPageBinding, Int) -> Unit)? = null
    )

    /**
     * 本题卡在「材料组」这条树枝上的位置（见 [TreeRailView]）。
     *
     * 三件事分开说，调用方（[QuestionListAdapter]）只按结构填，不用关心怎么画：
     * - [above]：顶边要不要把脊线接进来（组内非首题）；
     * - [below]：底边要不要继续往下连（组内非末题）；
     * - [materialNode]：本卡是不是组首、材料头算不算一个节点。
     */
    class RailMark(
        val above: Boolean,
        val below: Boolean,
        val materialNode: Boolean
    )

    fun bind(
        b: ItemQuestionPageBinding,
        position: Int,
        q: Question,
        answers: MutableMap<Long, String>,
        marked: Set<Long>,
        favorites: Set<Long>,
        revealAnswers: Boolean,
        policy: Policy,
        fontScale: Float,
        /** 紧凑模式：收紧题干行距与选项上下留白 */
        compact: Boolean = false,
        cb: Callbacks,
        /** 夜间模式：只换颜色与背景资源，版式、字号、间距一律不动 */
        night: Boolean = false,
        /** 分屏右栏：材料已在左栏整栏展示，卡片不再重复渲染材料 */
        hideMaterial: Boolean = false,
        /** 模块说明卡：只在该模块第一题传值，其余题传 null（卷面上一模块只出现一次） */
        moduleHeader: ModuleHeader? = null,
        /**
         * 本题所属材料组里的题量（默认 1 = 一道材料只带一道题）。
         *
         * 「弹出材料」只对**一材料多题**有意义：一道材料只带一道题时，材料在卡上本来
         * 就整段完整显示，再弹一层只是把同一段文字重看一遍，入口反而占地方。
         */
        materialGroupSize: Int = 1,
        /**
         * 题间分隔线。多题浏览是卷面通铺，靠这条线分题；
         * 单题浏览一屏一题、下面没有「下一题」，画了反而像被截断。
         */
        showDivider: Boolean = true,
        /**
         * 只读复习（错题解析 / 单题解析）：答案已经定了，选项不能再点选、也不能长按打叉。
         * 其余版式、字号、判分着色一律与答题页相同——复习页就是要跟答题页长得一模一样。
         *
         * 只读**只管作答**：标记 / 收藏是回看时照样想做的事，默认跟着只读一起收起，
         * 需要的话由调用方单独打开（见 [showMarkFavorite]）。
         */
        readOnly: Boolean = false,
        /**
         * 右上角「标记 / 收藏」两个按钮是否显示。默认与只读同步——答题页显示、复习页不显示；
         * 成绩报告打开的解析页把这里显式传 true：看解析时照样能标一下、收一题。
         */
        showMarkFavorite: Boolean = !readOnly,
        /** 手写功能也供主观题使用，题头的笔只在左右分屏显示。
         */
        showInk: Boolean = !readOnly,
        showQuestionPen: Boolean = false,
        showQuestionMark: Boolean = true,
        practiceList: Boolean = false,
        practice: Boolean = practiceList,
        /**
         * 树脊：本卡在「材料 → 小题」这条树枝上的位置。
         * null 表示不参与树形卷面（普通单题 / 分屏右栏 / 复习页），左侧那条线不画。
         */
        rail: RailMark? = null,
        /** 材料节点标题里的序号（「材料 2」）；null 时退回光秃秃的「材料」 */
        materialLabel: String? = null,
        /** 材料正文是否已收起：标题栏照留，正文不占地方（折叠状态由适配器持有） */
        materialCollapsed: Boolean = false,
        /**
         * 统计三项（解析页传：题目 id → [QuestionStats]）。
         * 传了才可能在解析块下出现统计行；答题页等不传（null）就没有统计。
         */
        stats: Map<Long, QuestionStats>? = null,
        /**
         * 笔记（解析页传：题目 id → 笔记正文）。
         * **传了（哪怕全空）才画笔记卡**——答题页不传（null），卡上不留笔记块；
         * 正文编辑走 [Callbacks.onNoteClicked]，保存后调用方更新这份映射并重绑。
         */
        notes: Map<Long, String>? = null,
        /** 当前题的结构化作答；旧记录/解析页可为 null，此时从 answers 摘要回退。 */
        answerState: com.lytree.qbank.data.model.AnswerState? = null,
        /** 只读复盘的已保存评分；答题页不传，仍按当前输入即时判分。 */
        savedResult: com.lytree.qbank.data.model.AnswerResult? = null,
        /** 旧记录没有冻结题干时显示兼容性提示。 */
        snapshotCompatible: Boolean = true,
        /** 左右分屏解析专用：答案、统计、考点和笔记扩宽至题号行的左右边界。 */
        wideSplitReview: Boolean = false,
    ) {
        val ctx = b.root.context
        val res = ctx.resources
        val density = res.displayMetrics.density
        val revealNow = revealAnswers
        val review = readOnly && revealNow && notes != null

        // ---- 卷面底色 ----
        val landscapeCard = practiceList && ctx.resources.configuration.orientation ==
            android.content.res.Configuration.ORIENTATION_LANDSCAPE
        if (practice) {
            // 旋转时 Activity 不重建，复用的题卡也要清除横屏留白。
            val lp = b.root.layoutParams as android.view.ViewGroup.MarginLayoutParams
            val metrics = ctx.resources.displayMetrics
            val side = if (landscapeCard) (metrics.widthPixels * 88f / 1920f).toInt() else 0
            val gap = if (landscapeCard) (12 * density).toInt() else 0
            lp.setMargins(side, gap, side, 0)
            b.root.layoutParams = lp
        }
        if (landscapeCard) {
            b.root.background = android.graphics.drawable.GradientDrawable().apply {
                cornerRadius = 12 * density
                setStroke(density.toInt(), ctx.getColor(if (night) R.color.fb_night_border_strong else R.color.fb_border))
                setColor(ctx.getColor(if (night) R.color.fb_night_sheet_bg else R.color.fb_sheet_bg))
            }
        } else {
            b.root.setBackgroundColor(
                ContextCompat.getColor(ctx, if (night) R.color.fb_night_sheet_bg else R.color.fb_sheet_bg)
            )
        }
        b.examEnd.visibility = View.GONE
        if (!readOnly) cb.bindExamEnd?.invoke(b, position)
        b.vDivider.setBackgroundColor(
            ContextCompat.getColor(
                ctx, if (night) R.color.fb_night_question_divider else R.color.fb_question_divider
            )
        )
        b.vDivider.visibility = if (showDivider && !landscapeCard) View.VISIBLE else View.GONE

        // ---- 模块说明卡（卷面内嵌版；单题浏览里它单独占一页，见 QuestionPagerAdapter）----
        if (moduleHeader == null) {
            b.moduleHeader.root.visibility = View.GONE
        } else {
            b.moduleHeader.root.visibility = View.VISIBLE
            bindModuleCard(b.moduleHeader, moduleHeader, night)
        }

        // ---- 题目行：题号 + 题型 + 三图标 ----
        if (practice) {
            val single = !showQuestionMark && !review
            b.tvIndex.visibility = if (single) View.GONE else View.VISIBLE
            val bar = b.questionActionBar
            bar.setPadding(0, ((if (single) 6 else 10) * density).toInt(), (4 * density).toInt(), 0)
            for (icon in listOf(b.btnMark, b.btnScratch, b.btnFavorite)) {
                val lp = icon.layoutParams as LinearLayout.LayoutParams
                lp.marginStart = 0
                icon.layoutParams = lp
                val inset = (9 * density).toInt()
                icon.setPadding(inset, inset, inset, inset)
            }
            b.btnMark.rotation = 35f
            b.tvStem.setPaddingRelative(res.getDimensionPixelSize(R.dimen.fb_tree_content_pad_start), b.tvStem.paddingTop, b.tvStem.paddingEnd, b.tvStem.paddingBottom)
            val stemParams = b.tvStem.layoutParams as LinearLayout.LayoutParams
            stemParams.topMargin = ((if (single) 2 else 10) * density).toInt()
            b.tvStem.layoutParams = stemParams
        }
        b.tvIndex.text = "${position + 1}."
        b.tvIndex.setTextColor(
            ContextCompat.getColor(ctx, if (night) R.color.fb_night_text else R.color.fb_text_title)
        )
        b.tvType.text = q.typeLabel
        b.tvType.textSize = 12f * fontScale
        if (practice) {
            b.tvType.background = android.graphics.drawable.GradientDrawable().apply {
                cornerRadius = 4 * density
                setColor(ctx.getColor(if (night) R.color.practice_night_tag_bg else R.color.practice_tag_bg))
            }
            b.tvType.setTextColor(ctx.getColor(if (night) R.color.practice_night_blue else R.color.fb_type_tag_text))
        } else {
            b.tvType.setBackgroundResource(if (night) R.drawable.bg_fb_tag_night else R.drawable.bg_fb_tag)
            b.tvType.setTextColor(ctx.getColor(if (night) R.color.fb_night_tag_text else R.color.fb_type_tag_text))
        }

        // Type remains a quiet lavender label in both modes; verdict lives on the answer row.
        b.tvType.backgroundTintList = null

        // 本题没有标准答案（试卷先导入、答案后补）→ 挂一个「待补答案」小标签
        val noStandard = !Judge.hasStandard(q)
        b.tvPending.visibility = if (noStandard) View.VISIBLE else View.GONE
        if (noStandard) {
            b.tvPending.setBackgroundResource(
                if (night) R.drawable.bg_fb_tag_night else R.drawable.bg_fb_tag
            )
            b.tvPending.setTextColor(
                ContextCompat.getColor(
                    ctx, if (night) R.color.fb_night_warning_text else R.color.partial
                )
            )
        }

        val iconColor = ContextCompat.getColor(
            ctx, if (night) R.color.fb_night_icon else R.color.fb_icon
        )
        val isMarked = q.id in marked
        b.btnMark.setImageResource(
            if (isMarked) R.drawable.ic_fb_pin_filled else R.drawable.ic_fb_pin
        )
        b.btnMark.contentDescription = ctx.getString(if (isMarked) R.string.action_marked else R.string.action_mark)
        b.btnMark.setColorFilter(
            if (isMarked) {
                ctx.getColor(if (practice) R.color.practice_current else if (night) R.color.fb_night_primary else R.color.fb_primary)
            } else {
                iconColor
            }
        )
        val isFavorite = q.id in favorites
        b.btnFavorite.setImageResource(
            if (isFavorite) R.drawable.ic_fb_star_filled else R.drawable.ic_fb_star
        )
        b.btnFavorite.setColorFilter(
            if (isFavorite) {
                ContextCompat.getColor(
                    ctx,
                    if (night) R.color.fb_night_card_num_favorite else R.color.fb_card_num_favorite
                )
            } else {
                iconColor
            }
        )
        b.btnScratch.setColorFilter(iconColor)

        b.btnMark.setOnClickListener { cb.onMarkToggle(q) }
        b.btnFavorite.setOnClickListener { cb.onFavoriteToggle(q) }
        // 「笔」= 手写标注入口：点了就盖一层可写薄纸，圈画当前题；
        // 文字笔记改成**长按**这支笔（以前点一下弹输入框，跟画布完全没关系，等于点了没反应）
        b.btnScratch.setOnClickListener { cb.onInkClicked(q) }
        b.btnScratch.setOnLongClickListener {
            cb.onNoteClicked(q)
            true
        }
        // 复习页只读：选项不能改答案；笔 / 标记 / 收藏各自还有承接方，由调用方开关
        b.btnMark.visibility = if (if (review) isMarked else showMarkFavorite && showQuestionMark) View.VISIBLE else View.GONE
        b.btnMark.isClickable = !review
        b.btnFavorite.visibility = if (showMarkFavorite && (!practice || showQuestionMark || review)) View.VISIBLE else View.GONE
        b.btnScratch.visibility = if ((review || showQuestionPen) && showInk) View.VISIBLE else View.GONE

        // ---- 题干（字号随「更多」面板缩放；基准 16sp / 额外行距 7dp）----
        // 三种情况：
        // 1. 带表格（资料分析的续表、判断推理的对照表被写进了题干）：整块走材料渲染器，
        //    `|` 才会变成真表格；此时 tvStem 让位给 stemRich（stemHasTable 只是预判，很便宜）
        // 2. 只有文字 + 夹图：图片摘到 stemMedia 里渲染，文字留在 TextView 上
        // 3. 纯文字：照旧
        // 文字走 TextView 时字号缩放、行距、笔迹锚点（取题干顶边）全都还是原来那套。
        if (MaterialRenderer.stemHasTable(q.stem)) {
            b.tvStem.visibility = View.GONE
            b.tvStem.text = ""
            b.stemMedia.visibility = View.GONE
            b.stemMedia.removeAllViews()
            b.stemRich.visibility = View.VISIBLE
            MaterialRenderer.renderStemRich(
                ctx, b.stemRich, q.stem, night, fontScale,
                maxImageHeightDp = STEM_IMAGE_MAX_HEIGHT_DP
            )
        } else {
            b.stemRich.visibility = View.GONE
            b.stemRich.removeAllViews()
            val stem = MaterialRenderer.splitInline(q.stem)
            b.tvStem.text = InlineMarkdown.render(ctx, stem.text)
            b.tvStem.visibility = if (stem.text.isBlank()) View.GONE else View.VISIBLE
            b.tvStem.setTextColor(
                ContextCompat.getColor(
                    ctx, if (night) R.color.fb_night_text else R.color.fb_text_body
                )
            )
            b.tvStem.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f * fontScale)
            b.tvStem.setLineSpacing((if (compact) 4f else 7f) * density * fontScale, 1f)
            if (stem.hasImages) {
                b.stemMedia.visibility = View.VISIBLE
                MaterialRenderer.renderOptionImages(
                    ctx, b.stemMedia, stem.images, night, maxHeightDp = STEM_IMAGE_MAX_HEIGHT_DP
                )
            } else {
                b.stemMedia.visibility = View.GONE
                b.stemMedia.removeAllViews()
            }
        }

        // ---- 材料 ----
        // 树形卷面里「材料」是父节点：标签栏（材料 N · 几题 · 折叠箭头）+ 浅灰面板正文。
        // 同一则材料的后续题不再重复渲染（由适配器算好 hideMaterial 传进来）
        val showMaterial = q.material.isNotBlank() && !hideMaterial
        if (showMaterial) {
            b.materialBox.visibility = View.VISIBLE
            bindMaterialHead(b, q, materialLabel, materialGroupSize, materialCollapsed, night, cb)
            // 「弹出材料」：窄屏里材料被卡宽压着，表格 / 图表都看不清，单独弹出来看。
            // 但只有**一则材料带多道小题**才留这个入口——单题材料在卡上已完整展开，
            // 弹出等于把同一段材料再看一遍；分屏右栏（onMaterialExpand = null）同理不留。
            val canExpandMaterial = cb.onMaterialExpand != null && materialGroupSize > 1
            b.btnMaterialExpand.visibility = if (canExpandMaterial) View.VISIBLE else View.GONE
            if (canExpandMaterial) {
                val metaColor = ContextCompat.getColor(
                    ctx, if (night) R.color.fb_night_text_meta else R.color.fb_text_meta
                )
                b.tvMaterialExpand.setTextColor(metaColor)
                b.icMaterialExpand.setColorFilter(metaColor)
                b.btnMaterialExpand.setOnClickListener { cb.onMaterialExpand?.invoke(q) }
            }
            if (materialCollapsed) {
                // 收起时不留正文（连渲染都不做：长材料里的图表、配图很吃内存）
                b.materialContent.removeAllViews()
            } else {
                MaterialRenderer.render(ctx, b.materialContent, q.material, night, fontScale)
            }
        } else {
            b.materialBox.visibility = View.GONE
            b.materialContent.removeAllViews()
        }

        // ---- 树脊 ----
        // 只有「材料组」里的题才画：材料头一个实心节点，题号行一个空心节点，
        // 组内几道题共用一条竖线（组首 / 组中 / 组尾的接线方式见 RailMark）。
        bindRail(b, showMaterial, rail, night)

        // ---- 选项 / 文字作答 ----
        b.optionsBox.removeAllViews()
        if (q.isLongTextAnswer()) {
            buildLongTextAnswer(b, q, answers, answerState, fontScale, cb, night, revealNow, readOnly, showInk, position + 1)
        } else if (q.type == QuestionType.FILL) {
            buildFillAnswerInputs(b, q, answers, answerState, fontScale, cb, night, revealNow, readOnly)
        } else if (q.type == QuestionType.MATCH || q.type == QuestionType.ORDER) {
            val structured = StructuredAnswerView(ctx, night, fontScale).apply {
                onCommit = commit@{ payload, summary ->
                    if(readOnly||cb.structuredLocked?.invoke()==true)return@commit
                    answers[q.id] = summary
                    if (cb.onStructuredAnswerChanged != null) {
                        cb.onStructuredAnswerChanged.invoke(q, payload, summary)
                    } else {
                        cb.onTextAnswerChanged?.invoke(q) ?: cb.onAnswerChanged(q)
                    }
                }
                val locked=readOnly||cb.structuredLocked?.invoke()==true
                onGapScratch={scratch->if(!locked)cb.onGapScratch?.invoke(q,scratch)}
                bind(q, answerState, answers[q.id].orEmpty(), locked,if(locked)null else cb.gapScratchProvider?.invoke(q))
            }
            b.optionsBox.addView(structured)
        } else {
            buildOptions(b, q, answers, fontScale, cb, night, revealNow, readOnly, compact, practice)
        }

        // 左右分屏已经有独立的外侧留白；解析块再套一层整屏平板 40dp
        // 会浪费右栏宽度。复用题卡时显式还原常规边距，避免污染答题/单题页。
        val wide = wideSplitReview && readOnly && revealNow
        val resultStart = if (wide) 0 else res.getDimensionPixelSize(R.dimen.fb_tree_content_pad_start)
        val resultEnd = res.getDimensionPixelSize(if (wide) R.dimen.fb_tree_rail_w else R.dimen.fb_content_padding_h)
        for (section in listOf(b.answerBlock.root, b.metaBox, b.noteCard)) {
            val lp = section.layoutParams as android.view.ViewGroup.MarginLayoutParams
            if (lp.marginStart != resultStart || lp.marginEnd != resultEnd) {
                lp.marginStart = resultStart
                lp.marginEnd = resultEnd
                section.layoutParams = lp
            }
        }

        // 交卷后或只读复习时展示解析。
        // 版式与配色集中在 AnswerBlock，分屏右栏、解析页用的是同一份
        if (revealNow) {
            val rawAnswer = answers[q.id].orEmpty()
            AnswerBlock.bind(
                b.answerBlock, q, rawAnswer, policy, night,
                stats?.get(q.id),
                displayCorrectAnswer = structuredCorrectDisplay(q),
                displayUserAnswer = structuredUserDisplay(q, rawAnswer, answerState),
                savedResult = savedResult,
                snapshotCompatible = snapshotCompatible,
                fontScale = fontScale,
            )
            MaterialEvidenceReview.bind(b.answerBlock.btnMaterialEvidence, q, readOnly && notes != null && snapshotCompatible && savedResult != null, night)
            bindSolutionMeta(b, q, night, showSource = true)
            // 已有完整解析、即时判分与分屏统一使用 AnswerBlock；背景与间距在该处重绑时重置。
            // 笔记卡只在解析页出现（调用方传 notes 才有；答题页等传 null = 整卡不画）
            if (notes != null) {
                bindNoteCard(b, q, notes[q.id].orEmpty(), cb, night)
            } else {
                b.noteCard.visibility = View.GONE
            }
        } else {
            MaterialEvidenceReview.bind(b.answerBlock.btnMaterialEvidence, q, false, night)
            AnswerBlock.hide(b.answerBlock)
            b.metaBox.visibility = View.GONE
            b.noteCard.visibility = View.GONE
        }

        // ---- 顶部预留写画工具条（放在最后：块的可视性都定下来了才算得准首块是谁）----
        bindInkBarReserve(b)
    }

    /**
     * 题卡顶部不再为写画工具条预留高度。
     *
     * 工具条已经移到全屏最顶部、直接盖住标题栏（见 activity_exam.xml / activity_question_review.xml），
     * 内容区从标题栏下方开始，题卡和工具条不再重叠；进写画把题卡滚到内容区顶部时不会被压住。
     * 布局里的 `inkBarReserve` 保留但高度归零。
     */
    private fun bindInkBarReserve(b: ItemQuestionPageBinding) {
        val lp = b.inkBarReserve.layoutParams
        if (lp.height != 0) {
            lp.height = 0
            b.inkBarReserve.layoutParams = lp
        }
    }

    /** 配对/排序正确答案显示为正文；无法映射时保留原答案，不影响判分。 */
    private fun structuredCorrectDisplay(q: Question): String? {
        if (q.type == QuestionType.FILL) return fillSummary(q, q.answer, null)
        if (q.type == QuestionType.TRUE_FALSE) return judgeDisplay(q, q.answer)
        if (q.type != QuestionType.MATCH && q.type != QuestionType.ORDER) return null
        val spec = ResponseSpec.fromJson(q.responseJson)
        return if (q.type == QuestionType.MATCH) {
            val pairs = ResponsePayloads.matchFromSummary(q.answer)
            if (pairs.isEmpty()) return null
            val lefts = spec?.lefts?.associate { it.id to it.text }.orEmpty()
            val rights = spec?.rights?.associate { it.id to it.text }.orEmpty()
            pairs.entries.joinToString("\n") { (l, r) -> "${lefts[l] ?: l} → ${rights[r] ?: r}" }
        } else {
            val ids = ResponsePayloads.orderFromSummary(q.answer)
            val texts = spec?.fragments?.associate { it.id to it.text }.orEmpty()
            if (ids.isEmpty()) null else ids.mapIndexed { i, id -> "${i + 1}. ${texts[id] ?: id}" }.joinToString("\n")
        }
    }

    private fun structuredUserDisplay(q: Question, raw: String, state: AnswerState?): String? {
        if (q.type == QuestionType.FILL) return fillSummary(q, raw, state)
        if (q.type == QuestionType.TRUE_FALSE) return judgeDisplay(q, raw)
        if (q.type != QuestionType.MATCH && q.type != QuestionType.ORDER) return null
        val spec = ResponseSpec.fromJson(q.responseJson)
        return if (q.type == QuestionType.MATCH) {
            val pairs = ResponsePayloads.match(state) ?: ResponsePayloads.matchFromSummary(raw)
            if (pairs.isEmpty()) return ""
            val lefts = spec?.lefts?.associate { it.id to it.text }.orEmpty()
            val rights = spec?.rights?.associate { it.id to it.text }.orEmpty()
            pairs.entries.sortedBy { it.key }.joinToString("\n") { (l, r) ->
                "${lefts[l] ?: l} → ${rights[r] ?: r}"
            }
        } else {
            val ids = ResponsePayloads.order(state) ?: ResponsePayloads.orderFromSummary(raw)
            val texts = spec?.fragments?.associate { it.id to it.text }.orEmpty()
            if (ids.isEmpty()) "" else ids.mapIndexed { i, id -> "${i + 1}. ${texts[id] ?: id}" }.joinToString("\n")
        }
    }

    /** 只格式化显示，不改变存储分隔符或 Judge 输入。 */
    private fun fillSummary(q: Question, raw: String, state: AnswerState?): String? {
        if (q.isLongTextAnswer()) return null
        val count = ResponseSpec.fromJson(q.responseJson)?.expectedCount?.takeIf { it > 0 }
            ?: q.answer.split("||").size
        if (count <= 1 || raw.isBlank()) return null
        val structured = (state?.payload as? List<*>)?.map { it?.toString().orEmpty() }
        val values = when {
            structured != null && structured.size == count -> structured
            raw.contains("||") -> raw.split("||")
            else -> raw.split('|', '；', ';', '\n')
        }
        if (values.size != count) return null
        return values.mapIndexed { i, value -> "${i + 1}. ${value.trim().ifBlank { "未答" }}" }.joinToString("　")
    }

    // ---------------- 解析态附加块：考点 / 来源 / 笔记 ----------------

    /**
     * 考点 / 来源行（对齐参考应用解析页：解析正文下的考点胶囊与题目来源块）。
     * 只在解析态出现，两行各自有数据才显示——没标考点的卷子不留一排空标签。
     */
    private fun bindSolutionMeta(b: ItemQuestionPageBinding, q: Question, night: Boolean, showSource: Boolean) {
        val ctx = b.root.context
        val metaColor = ContextCompat.getColor(
            ctx, if (night) R.color.fb_night_text_meta else R.color.fb_text_meta
        )
        val tertiaryColor = ContextCompat.getColor(
            ctx, if (night) R.color.fb_night_text_body else R.color.fb_text_tertiary
        )

        // 考点胶囊：按常见分隔符拆开（一格一个考点），套题型标签同款浅底胶囊
        val points = q.knowledge.split(',', '，', '、', ';', '；', '/', '|')
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()
        b.knowledgeRow.visibility = if (points.isEmpty()) View.GONE else View.VISIBLE
        if (points.isNotEmpty()) {
            b.chipsBox.removeAllViews()
            val density = ctx.resources.displayMetrics.density
            points.forEach { point ->
                val chip = TextView(ctx).apply {
                    text = point
                    setBackgroundResource(
                        if (night) R.drawable.bg_fb_tag_night else R.drawable.bg_fb_tag
                    )
                    setTextColor(metaColor)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
                    includeFontPadding = false
                    setPadding(
                        (8 * density).toInt(), (4 * density).toInt(),
                        (8 * density).toInt(), (4 * density).toInt()
                    )
                }
                b.chipsBox.addView(chip)

            }
        }

        // 来源块：来源 · 年份 · 地区 拼一行，全空就不出现
        val sourceParts = if (showSource) listOf(q.source, q.year, q.region).filter { it.isNotBlank() } else emptyList()
        if (sourceParts.isEmpty()) {
            b.tvSource.visibility = View.GONE
        } else {
            b.tvSource.text = ctx.getString(
                R.string.solution_meta_source, sourceParts.joinToString(" · ")
            )
            b.tvSource.setTextColor(tertiaryColor)
            b.tvSource.setBackgroundResource(
                if (night) R.drawable.bg_fb_note_night else R.drawable.bg_fb_note
            )
            b.tvSource.visibility = View.VISIBLE
        }
        b.metaBox.visibility =
            if (points.isEmpty() && sourceParts.isEmpty()) View.GONE else View.VISIBLE
    }

    /**
     * 笔记卡：竖条 + 「笔记」 + 正文（没写过时给引导文案），整卡可点 = 编辑笔记。
     * 正文编辑走 [Callbacks.onNoteClicked]——答题页长按笔是同一个回调，保存后重绑即可回显。
     */
    private fun bindNoteCard(
        b: ItemQuestionPageBinding,
        q: Question,
        note: String,
        cb: Callbacks,
        night: Boolean
    ) {
        val ctx = b.root.context
        b.tvNoteLabel.setTextColor(ctx.getColor(if (night) R.color.fb_night_text_body else R.color.fb_text_secondary))
        b.noteAccent.setBackgroundColor(ctx.getColor(if (night) R.color.fb_night_primary_border else R.color.fb_primary))
        val hasNote = note.isNotBlank()
        b.tvNoteText.text = if (hasNote) {
            note
        } else {
            ctx.getString(R.string.note_hint)
        }
        b.tvNoteText.setTextColor(
            ContextCompat.getColor(
                ctx,
                if (hasNote) {
                    if (night) R.color.fb_night_text_body else R.color.fb_text_secondary
                } else {
                    if (night) R.color.fb_night_text_meta else R.color.fb_text_hint
                }
            )
        )
        b.noteCard.setBackgroundResource(
            if (night) R.drawable.bg_fb_note_night else R.drawable.bg_fb_note
        )
        b.icNoteEdit.setColorFilter(
            ContextCompat.getColor(
                ctx, if (night) R.color.fb_night_text_meta else R.color.fb_text_hint
            )
        )
        b.noteCard.setOnClickListener { cb.onNoteClicked(q) }
        b.noteCard.visibility = View.VISIBLE
    }

    // ---------------- 材料节点 / 树脊 ----------------

    /** 题干配图的最高高度：比选项图（240dp）高一档，比材料图（420dp）矮一档 */
    private const val STEM_IMAGE_MAX_HEIGHT_DP = 360f

    /**
     * 材料节点标题栏：`● 材料 2 · 3 题 … ⤢ 弹出材料 ⌄`。
     *
     * 整行可点 = 收起 / 展开材料正文（[Callbacks.onMaterialToggle] 非空时才有这个入口）。
     * 箭头朝下表示「正文在下、已展开」，朝右表示「已收起」——树上的 disclosure 三角，
     * 用 chevron 是这套设计系统里唯一的折叠语言（首页试卷树也是它）。
     */
    private fun bindMaterialHead(
        b: ItemQuestionPageBinding,
        q: Question,
        label: String?,
        groupSize: Int,
        collapsed: Boolean,
        night: Boolean,
        cb: Callbacks
    ) {
        val ctx = b.root.context
        b.tvMaterialTag.text = label ?: ctx.getString(R.string.tag_material)
        b.tvMaterialTag.setBackgroundResource(
            if (night) R.drawable.bg_fb_material_tag_night else R.drawable.bg_fb_material_tag
        )
        b.tvMaterialTag.setTextColor(
            ContextCompat.getColor(
                ctx, if (night) R.color.fb_night_tag_text else R.color.fb_type_tag_text
            )
        )

        // 题量只在「一则材料带多道小题」时写出来；一材料一题重复「1 题」纯属噪音
        b.tvMaterialCount.text = ctx.getString(R.string.tree_material_count, groupSize)
        b.tvMaterialCount.visibility = if (groupSize > 1) View.VISIBLE else View.GONE
        b.tvMaterialCount.setTextColor(
            ContextCompat.getColor(
                ctx, if (night) R.color.fb_night_text_meta else R.color.fb_text_meta
            )
        )

        b.materialPanel.setBackgroundResource(
            if (night) R.drawable.bg_fb_material_panel_night else R.drawable.bg_fb_material_panel
        )
        b.materialPanel.visibility = if (collapsed) View.GONE else View.VISIBLE

        val canToggle = cb.onMaterialToggle != null
        b.btnMaterialToggle.visibility = if (canToggle) View.VISIBLE else View.GONE
        if (canToggle) {
            // 不用动画：重绑时直接落到目标角度，免得每次滑回来都「转一下」
            b.btnMaterialToggle.rotation = if (collapsed) -90f else 0f
            b.btnMaterialToggle.contentDescription = ctx.getString(
                if (collapsed) R.string.tree_material_expand else R.string.material_collapse
            )
            b.materialHead.setOnClickListener { cb.onMaterialToggle?.invoke(q) }
            b.materialHead.isClickable = true
        } else {
            b.materialHead.setOnClickListener(null)
            b.materialHead.isClickable = false
        }
    }

    /**
     * 把树脊交给 [TreeRailView] 画。
     *
     * 节点顺序就是纵向顺序：材料头在上、题号行在下；两者之间的线由组件自己连。
     * 不属于材料组（[rail] 为 null）时传空列表——组件什么都不画，但**栏位留着**，
     * 卷面里普通题与材料组题的正文左边界才不会跳来跳去。
     */
    private fun bindRail(
        b: ItemQuestionPageBinding,
        showMaterial: Boolean,
        rail: RailMark?,
        night: Boolean
    ) {
        if (rail == null) {
            b.treeRail.bind(emptyList(), false, false, night)
            return
        }
        val nodes = ArrayList<TreeRailView.Node>(2)
        if (rail.materialNode && showMaterial) nodes += TreeRailView.Node(b.materialHead, true)
        nodes += TreeRailView.Node(b.questionActionBar, false)
        b.treeRail.bind(nodes, rail.above, rail.below, night)
    }

    // ---------------- 填空 / 数值作答 ----------------

    private fun buildFillAnswerInputs(
        b: ItemQuestionPageBinding,
        q: Question,
        answers: MutableMap<Long, String>,
        answerState: com.lytree.qbank.data.model.AnswerState?,
        fontScale: Float,
        cb: Callbacks,
        night: Boolean,
        revealNow: Boolean,
        readOnly: Boolean
    ) {
        val ctx = b.root.context
        val density = ctx.resources.displayMetrics.density
        val response = com.lytree.qbank.data.model.ResponseSpec.fromJson(q.responseJson)
        val number = response?.kind == "number" || response?.number != null
        val english = !number && EnglishInput.isEnglishQuestion(q, cb.paperTextConfig.paperProfile)
        val declared = response?.expectedCount?.takeIf { it > 0 }
        val standardCount = q.answer.split("||").takeIf { it.size > 1 }?.size ?: 1
        val count = (declared ?: standardCount).coerceAtLeast(1)
        val raw = answers[q.id].orEmpty()
        val structured = (answerState?.payload as? List<*>)?.map { it?.toString().orEmpty() }
        val values = when {
            structured != null && structured.size == count -> structured
            count == 1 -> listOf(raw)
            raw.contains("||") -> raw.split("||").map { it.trim() }
            raw.isBlank() -> List(count) { "" }
            else -> raw.split('|', '；', ';', '\n').map { it.trim() }
        }.let { it + List((count - it.size).coerceAtLeast(0)) { "" } }.take(count)
        val poem=com.lytree.qbank.data.model.PoemInlineSpec.project(q)
        if(!revealNow&&!readOnly&&poem!=null){
            b.tvStem.visibility=View.GONE
            b.stemMedia.visibility=View.GONE
            b.stemRich.visibility=View.GONE
            val view=PoemInlineView(ctx,poem,values,night,fontScale,{readOnly||cb.structuredLocked?.invoke()==true}){parts->
                if(!readOnly&&cb.structuredLocked?.invoke()!=true){answers[q.id]=if(parts.all{it.isBlank()})"" else parts.joinToString("||"){it.trim()};(cb.onTextAnswerChanged?:cb.onAnswerChanged)(q)}
            }
            val pad=ctx.resources.getDimensionPixelSize(R.dimen.fb_tree_content_pad_start);view.setPadding(pad,0,pad,0);b.optionsBox.addView(view);return
        }
        val projection=ClozePassage.project(q)
        if(!revealNow&&!readOnly&&projection!=null&&ClozePassage.compatible(projection,values)){
            val view=ClozeChoiceView(ctx,projection,values,night,fontScale,{readOnly||cb.structuredLocked?.invoke()==true}){parts->
                if(!readOnly&&cb.structuredLocked?.invoke()!=true){answers[q.id]=if(parts.all{it.isBlank()})"" else parts.joinToString("||");(cb.onTextAnswerChanged?:cb.onAnswerChanged)(q)}
            }
            val pad=ctx.resources.getDimensionPixelSize(R.dimen.fb_tree_content_pad_start);view.setPadding(pad,0,pad,0);b.optionsBox.addView(view);return
        }
        val correctness = if (revealNow) Judge.fillBlankCorrectness(q, raw, answerState) else emptyList()
        val inputColor = ContextCompat.getColor(ctx, if (night) R.color.fb_night_text else R.color.fb_text_body)
        val hintColor = ContextCompat.getColor(ctx, if (night) R.color.fb_night_text_meta else R.color.fb_text_hint)
        val errorColor = ContextCompat.getColor(ctx, if (night) R.color.fb_night_danger else R.color.wrong)
        val okColor = ContextCompat.getColor(ctx, if (night) R.color.fb_night_success else R.color.right)
        val borderNormal = ContextCompat.getColor(ctx, if (night) R.color.fb_night_question_divider else R.color.fb_question_divider)
        val bgNormal = ContextCompat.getColor(ctx, if (night) R.color.fb_night_note_bg else R.color.fb_note_bg)
        val inputs = ArrayList<android.widget.EditText>()
        val unitInputs = ArrayList<android.widget.EditText?>()
        fun clozeMessage(filled: Int): String {
            val label = when { filled == 0 -> "未答"; filled >= count -> "全部完成"; else -> "部分完成" }
            return "完形填空：${label}（${filled}/${count} 空）· 整卷交卷后统一判分"
        }
        val clozeProgress = if (response?.cloze == true && !revealNow && !readOnly) {
            TextView(ctx).apply {
                text = clozeMessage(values.count { it.isNotBlank() })
                textSize = 12f * fontScale
                setTextColor(hintColor)
                setPadding((16 * density).toInt(), (6 * density).toInt(), (16 * density).toInt(), (4 * density).toInt())
                accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
                b.optionsBox.addView(this)
            }
        } else null
        // Match the actual pane; first-layout and split pane widths are not available at bind time.

        fun centeredWidthParams(): LinearLayout.LayoutParams {
            return LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                gravity = Gravity.CENTER_HORIZONTAL
            }
        }

        fun commit() {
            val parts = inputs.indices.map { i ->
                val numberText = inputs[i].text?.toString().orEmpty().trim()
                val unitText = unitInputs.getOrNull(i)?.text?.toString().orEmpty().trim()
                if (numberText.isEmpty()) "" else "$numberText $unitText".trim()
            }
            answers[q.id] = if (parts.all { it.isBlank() }) "" else parts.joinToString("||")
            clozeProgress?.text = clozeMessage(parts.count { it.isNotBlank() })
            (cb.onTextAnswerChanged ?: cb.onAnswerChanged)(q)
        }

        count.let { n ->
            for (index in 0 until n) {
                val row = LinearLayout(ctx).apply {
                    orientation = LinearLayout.VERTICAL
                    layoutParams = centeredWidthParams()
                    setPadding(
                        ctx.resources.getDimensionPixelSize(R.dimen.fb_tree_content_pad_start),
                        (6 * density).toInt(),
                        ctx.resources.getDimensionPixelSize(R.dimen.fb_content_padding_h),
                        (6 * density).toInt()
                    )
                }
                val line = LinearLayout(ctx).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                }
                val numberLabel = TextView(ctx).apply {
                    text = if (n > 1) "${index + 1}" else "答"
                    minWidth = (32 * density).toInt()
                    gravity = Gravity.CENTER
                    textSize = 13f * fontScale
                    setTextColor(hintColor)
                    contentDescription = if (n > 1) "第 ${index + 1} 空" else "答案"
                }
                val initial = values[index]
                val parsedInitial = if (number) {
                    com.lytree.qbank.engine.NumberAnswerParser.parse(initial)
                } else {
                    null
                }
                val initialNumber = if (number && parsedInitial != null && parsedInitial.unit.isNotBlank()) {
                    initial.trim().removeSuffix(parsedInitial.unit).trim()
                } else {
                    initial
                }
                val initialUnit = parsedInitial?.unit.orEmpty()
                val edit = android.widget.EditText(ctx).apply {
                    setText(if (number) initialNumber else initial)
                    setTextColor(inputColor)
                    setHintTextColor(hintColor)
                    textSize = 16f * fontScale
                    minHeight = (48 * density).toInt()
                    gravity = Gravity.CENTER_VERTICAL
                    background = null
                    hint = when {
                        number -> "数值"
                        english -> EnglishInput.blankPlaceholder(false)
                        n > 1 -> "第 ${index + 1} 空"
                        else -> "输入答案"
                    }
                    inputType = if (number) {
                        android.text.InputType.TYPE_CLASS_NUMBER or
                            android.text.InputType.TYPE_NUMBER_FLAG_DECIMAL or
                            android.text.InputType.TYPE_NUMBER_FLAG_SIGNED
                    } else if (english) {
                        android.text.InputType.TYPE_CLASS_TEXT or
                            android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                    } else {
                        android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE
                    }
                    imeOptions = (if (n > 1) {
                        android.view.inputmethod.EditorInfo.IME_ACTION_NEXT
                    } else {
                        android.view.inputmethod.EditorInfo.IME_ACTION_DONE
                    }) or if (english) {
                        android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
                    } else 0
                    isFocusable = !readOnly
                    isFocusableInTouchMode = !readOnly
                    isCursorVisible = !readOnly
                    if (readOnly) keyListener = null
                }
                edit.tag = index
                inputs.add(edit)
                val unitEdit = if (number) {
                    android.widget.EditText(ctx).apply {
                        // 不代填单位：即使题干给了标准单位也只作提示，作答留空，避免可选单位题被悄悄带上单位提交。
                        setText(initialUnit)
                        hint = if (response?.number?.unitRequired == true) "单位（必填）" else "单位（可省略）"
                        minHeight = (48 * density).toInt()
                        minWidth = (44 * density).toInt()
                        maxWidth = (84 * density).toInt()
                        gravity = Gravity.CENTER
                        textSize = 14f * fontScale
                        setTextColor(inputColor)
                        setHintTextColor(hintColor)
                        background = null
                        inputType = android.text.InputType.TYPE_CLASS_TEXT
                        imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_DONE
                        isFocusable = !readOnly
                        isFocusableInTouchMode = !readOnly
                        isCursorVisible = !readOnly
                        if (readOnly) keyListener = null
                        addTextChangedListener(object : android.text.TextWatcher {
                            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                            override fun afterTextChanged(s: android.text.Editable?) = commit()
                        })
                    }
                } else {
                    null
                }
                unitInputs.add(unitEdit)
                val clear = TextView(ctx).apply {
                    text = "清除"
                    minWidth = (48 * density).toInt()
                    minHeight = (48 * density).toInt()
                    gravity = Gravity.CENTER
                    textSize = 13f * fontScale
                    setTextColor(hintColor)
                    contentDescription = "清除第 ${index + 1} 空"
                    visibility = if (readOnly || values[index].isEmpty()) View.GONE else View.VISIBLE
                    setOnClickListener {
                        edit.setText("")
                        commit()
                    }
                }
                val field = android.widget.FrameLayout(ctx).apply {
                    background = android.graphics.drawable.GradientDrawable().apply {
                        cornerRadius = 8 * density
                        setColor(bgNormal)
                        setStroke((1 * density).toInt(), borderNormal)
                    }
                    layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
                }
                field.addView(edit, android.widget.FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply {
                    marginStart = (10 * density).toInt()
                    marginEnd = (4 * density).toInt()
                })
                line.addView(numberLabel)
                line.addView(field, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginStart = (6 * density).toInt()
                })
                if (unitEdit != null) {
                    line.addView(unitEdit, LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { marginStart = (6 * density).toInt() })
                }
                line.addView(clear)
                row.addView(line)

                val status = TextView(ctx).apply {
                    textSize = 12f * fontScale
                    setTextColor(hintColor)
                    visibility = View.GONE
                }
                if (revealNow && index < correctness.size) {
                    status.visibility = View.VISIBLE
                    status.text = when {
                        correctness[index] -> "第 ${index + 1} 空正确"
                        values[index].isBlank() -> "第 ${index + 1} 空未作答"
                        else -> "第 ${index + 1} 空错误"
                    }
                    status.setTextColor(if (correctness[index]) okColor else errorColor)
                    (field.background as? android.graphics.drawable.GradientDrawable)?.setStroke(
                        (1.5f * density).toInt(), if (correctness[index]) okColor else errorColor
                    )
                }
                row.addView(status)

                fun refreshNumberFormat() {
                    if (!number || revealNow) return
                    val raw = edit.text?.toString().orEmpty().trim()
                    if (raw.isNotEmpty() && com.lytree.qbank.engine.NumberAnswerParser.parse(raw) == null) {
                        status.visibility = View.VISIBLE
                        status.text = "数值格式不正确，可修改后再提交"
                        status.setTextColor(errorColor)
                    } else {
                        status.visibility = View.GONE
                    }
                }
                refreshNumberFormat()

                if (!readOnly) {
                    edit.addTextChangedListener(object : android.text.TextWatcher {
                        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                        override fun afterTextChanged(s: android.text.Editable?) {
                            clear.visibility = if (s.isNullOrBlank()) View.GONE else View.VISIBLE
                            commit()
                            refreshNumberFormat()
                        }
                    })
                    edit.setOnEditorActionListener { _, actionId, _ ->
                        if (actionId == android.view.inputmethod.EditorInfo.IME_ACTION_NEXT && index + 1 < inputs.size) {
                            inputs[index + 1].requestFocus()
                            true
                        } else {
                            val imm = ctx.getSystemService(android.content.Context.INPUT_METHOD_SERVICE)
                                as? android.view.inputmethod.InputMethodManager
                            imm?.hideSoftInputFromWindow(edit.windowToken, 0)
                            edit.clearFocus()
                            true
                        }
                    }
                }
                b.optionsBox.addView(row)
            }
        }

        if (english) {
            val judge = TextView(ctx).apply {
                text = EnglishInput.judgeHint(response)
                textSize = 12f * fontScale
                setTextColor(hintColor)
                setPadding(
                    ctx.resources.getDimensionPixelSize(R.dimen.fb_tree_content_pad_start),
                    0,
                    ctx.resources.getDimensionPixelSize(R.dimen.fb_content_padding_h),
                    (4 * density).toInt()
                )
                contentDescription = text
            }
            b.optionsBox.addView(judge)
        }

        if (count > 1 && !readOnly) {
            val nav = LinearLayout(ctx).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.END
                layoutParams = centeredWidthParams()
                setPadding(
                    ctx.resources.getDimensionPixelSize(R.dimen.fb_tree_content_pad_start),
                    0,
                    ctx.resources.getDimensionPixelSize(R.dimen.fb_content_padding_h),
                    (8 * density).toInt()
                )
            }
            val navColor = ContextCompat.getColor(ctx, if (night) R.color.fb_night_text_body else R.color.fb_text_body)
            val prev = touchedButton(ctx, "上一空", navColor, density, fontScale)
            val next = touchedButton(ctx, "下一空", navColor, density, fontScale)
            prev.setOnClickListener {
                val current = inputs.indexOfFirst { it.hasFocus() }.takeIf { it >= 0 } ?: 0
                inputs[(current - 1).coerceAtLeast(0)].requestFocus()
            }
            next.setOnClickListener {
                val current = inputs.indexOfFirst { it.hasFocus() }.takeIf { it >= 0 } ?: -1
                inputs[(current + 1).coerceAtMost(inputs.lastIndex)].requestFocus()
            }
            nav.addView(prev)
            nav.addView(next)
            b.optionsBox.addView(nav)
        }
    }

    // ---------------- 长文 / 申论 / 数学步骤 ----------------

    private fun buildLongTextAnswer(
        b: ItemQuestionPageBinding,
        q: Question,
        answers: MutableMap<Long, String>,
        answerState: com.lytree.qbank.data.model.AnswerState?,
        fontScale: Float,
        cb: Callbacks,
        night: Boolean,
        revealNow: Boolean,
        readOnly: Boolean,
        showInk: Boolean,
        number: Int
    ) {
        val ctx = b.root.context
        val density = ctx.resources.displayMetrics.density
        val rules = LongTextRules.forQuestion(q, cb.paperTextConfig)
        val english = EnglishInput.isEnglishQuestion(q, cb.paperTextConfig.paperProfile)
        val initial = (answerState?.payload as? String) ?: answers[q.id].orEmpty()
        val sentences=TranslationSentences.source(q)
        val parts=sentences?.let{TranslationSentences.draft(it,initial)}
        if(sentences!=null&&parts!=null){
            val view=TranslationSentenceView(ctx,sentences,parts,rules,night,fontScale,readOnly,{cb.structuredLocked?.invoke()==true||readOnly}){value->
                if(!readOnly&&cb.structuredLocked?.invoke()!=true){answers[q.id]=value;cb.onTextAnswerChanged?.invoke(q)?:cb.onAnswerChanged(q)}
            }
            val wrap=LinearLayout(ctx).apply{orientation=LinearLayout.VERTICAL;val h=ctx.resources.getDimensionPixelSize(R.dimen.fb_tree_content_pad_start);setPadding(h,0,h,0);addView(view)}
            if(showInk&&!readOnly)wrap.addView(touchedButton(ctx,"手写批注",ContextCompat.getColor(ctx,if(night)R.color.fb_night_text_meta else R.color.fb_text_meta),density,fontScale).apply{setOnClickListener{cb.onInkClicked(q)}})
            b.optionsBox.addView(wrap);return
        }
        val inputColor = ContextCompat.getColor(ctx, if (night) R.color.fb_night_text else R.color.fb_text_body)
        val hintColor = ContextCompat.getColor(ctx, if (night) R.color.fb_night_text_meta else R.color.fb_text_hint)
        val metaColor = ContextCompat.getColor(ctx, if (night) R.color.fb_night_text_meta else R.color.fb_text_meta)
        val errorColor = ContextCompat.getColor(ctx, if (night) R.color.fb_night_danger else R.color.wrong)
        val primaryColor = ContextCompat.getColor(ctx, if (night) R.color.fb_night_primary else R.color.fb_primary)
        val borderNormal = ContextCompat.getColor(ctx, if (night) R.color.fb_night_question_divider else R.color.fb_question_divider)
        val bgNormal = ContextCompat.getColor(ctx, if (night) R.color.fb_night_note_bg else R.color.fb_note_bg)
        val padH = ctx.resources.getDimensionPixelSize(R.dimen.fb_tree_content_pad_start)
        val padEnd = ctx.resources.getDimensionPixelSize(R.dimen.fb_content_padding_h)

        val root = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(padH, (4 * density).toInt(), padEnd, (4 * density).toInt())
        }
        val taskHint = TextView(ctx).apply {
            text = if (readOnly) "你的作答" else LongTextAnswer.hint(rules)
            setTextColor(primaryColor)
            textSize = 13f * fontScale
            setPaddingRelative((10 * density).toInt(), (8 * density).toInt(), (10 * density).toInt(), (8 * density).toInt())
            setBackgroundResource(if (night) R.drawable.bg_fb_tag_night else R.drawable.bg_fb_tag)
            setLineSpacing(3f * density * fontScale, 1f)
            if (!readOnly) contentDescription = "作答要求：$text"
        }
        root.addView(taskHint)

        val field = android.widget.FrameLayout(ctx).apply {
            background = android.graphics.drawable.GradientDrawable().apply {
                cornerRadius = 8 * density
                setColor(bgNormal)
                setStroke((1 * density).toInt(), borderNormal)
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = (8 * density).toInt() }
        }
        val edit = android.widget.EditText(ctx).apply {
            tag = q.id
            setText(initial)
            setTextColor(inputColor)
            setHintTextColor(hintColor)
            textSize = 16f * fontScale
            setLineSpacing(6f * density * fontScale, 1f)
            background = null
            minLines = when {
                readOnly -> 1
                rules.mathTask -> 4
                else -> 6
            }
            gravity = Gravity.TOP or Gravity.START
            hint = when {
                readOnly -> "未填写文字答案"
                rules.mathTask -> "在此输入步骤，或使用下方手写批注"
                english -> EnglishInput.writingPlaceholder()
                else -> "在此输入作答内容"
            }
            inputType = android.text.InputType.TYPE_CLASS_TEXT or
                android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE or
                if (english) {
                    android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                } else {
                    android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
                }
            imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_NONE
            setPadding((12 * density).toInt(), (10 * density).toInt(), (12 * density).toInt(), (10 * density).toInt())
            isFocusable = !readOnly
            isFocusableInTouchMode = !readOnly
            isCursorVisible = !readOnly
            if (readOnly) keyListener = null
            if (!readOnly) contentDescription = if (rules.mathTask) "解答或证明步骤文本" else "长文作答输入框"
        }
        field.addView(
            edit,
            android.widget.FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        )
        root.addView(field)

        // 作文格纸：按每行格数画格线，提供段首缩进与切换普通输入。
        var gridOn = true
        var gridMeta: TextView? = null
        var gridDrawable: GridPaperDrawable? = null
        val plainFieldBg = field.background
        fun applyGridBackground() {
            if (!rules.gridPaper) return
            if (gridOn) {
                val drawable = gridDrawable ?: GridPaperDrawable(
                    rules.gridCols,
                    edit.lineHeight.coerceAtLeast((24 * density).toInt()),
                    borderNormal,
                    bgNormal
                ).also { gridDrawable = it }
                field.background = drawable
                edit.background = null
            } else {
                field.background = plainFieldBg
            }
        }

        val count = TextView(ctx).apply {
            textSize = 12f * fontScale
            setTextColor(metaColor)
            gravity = Gravity.END
            minHeight = (40 * density).toInt()
            contentDescription = "当前字数"
        }
        root.addView(count)

        val warning = TextView(ctx).apply {
            textSize = 12f * fontScale
            setTextColor(errorColor)
            visibility = View.GONE
            minHeight = (32 * density).toInt()
        }
        root.addView(warning)

        var clearButton: View? = null
        fun renderCount() {
            clearButton?.visibility = if (edit.length() > 0) View.VISIBLE else View.GONE
            val status = rules.status(edit.text?.toString().orEmpty())
            count.text = LongTextAnswer.progressText(rules, status)
            count.setTextColor(if (status.overMax) errorColor else metaColor)
            val warningText = LongTextAnswer.warningText(rules, status)
            warning.visibility = if (warningText == null) View.GONE else View.VISIBLE
            warning.text = warningText.orEmpty()
            gridMeta?.text = if (gridOn) {
                "已占 ${GridPaper.layout(edit.text?.toString().orEmpty(), rules.gridCols).lines} 行"
            } else {
                "普通输入"
            }
        }

        if (rules.gridPaper) {
            val bar = LinearLayout(ctx).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = (8 * density).toInt() }
            }
            val title = TextView(ctx).apply {
                text = "作文格纸 · 每行 ${rules.gridCols} 格"
                textSize = 12f * fontScale
                setTextColor(metaColor)
            }
            val meta = TextView(ctx).apply {
                textSize = 12f * fontScale
                setTextColor(metaColor)
                setPadding((8 * density).toInt(), 0, 0, 0)
            }
            gridMeta = meta
            val spacer = View(ctx).apply {
                layoutParams = LinearLayout.LayoutParams(0, 1, 1f)
            }
            val indentButton = touchedButton(ctx, "段首缩进两格", metaColor, density, fontScale).apply {
                contentDescription = "段首缩进两格"
                visibility = if (readOnly) View.GONE else View.VISIBLE
                setOnClickListener {
                    if (readOnly) return@setOnClickListener
                    val text = edit.text?.toString().orEmpty()
                    val caret = edit.selectionStart.takeIf { it >= 0 }?.coerceIn(0, text.length)
                        ?: text.length
                    val (next, newCaret) = GridPaper.insertParagraphIndent(text, caret)
                    if (next != text) {
                        edit.setText(next)
                        edit.setSelection(newCaret.coerceIn(0, next.length))
                    }
                }
            }
            val toggleButton = touchedButton(ctx, "切换普通输入", metaColor, density, fontScale).apply {
                contentDescription = "切换普通输入或作文格纸"
                visibility = if (readOnly) View.GONE else View.VISIBLE
                setOnClickListener {
                    if (readOnly) return@setOnClickListener
                    gridOn = !gridOn
                    applyGridBackground()
                    indentButton.visibility = if (gridOn) View.VISIBLE else View.GONE
                    text = if (gridOn) "切换普通输入" else "切换作文格纸"
                    renderCount()
                }
            }
            bar.addView(title)
            bar.addView(meta)
            bar.addView(spacer)
            bar.addView(indentButton)
            bar.addView(toggleButton)
            root.addView(bar, root.indexOfChild(field))
            applyGridBackground()
            edit.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
                gridDrawable?.updateRowHeight(edit.lineHeight)
            }
            renderCount()
        }

        if (!readOnly) {
            edit.addTextChangedListener(object : android.text.TextWatcher {
                private var before = ""
                private var rejected = false
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {
                    before = s?.toString().orEmpty()
                }
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                override fun afterTextChanged(s: android.text.Editable?) {
                    if (rejected) return
                    val candidate = s?.toString().orEmpty()
                    if (!LongTextAnswer.acceptsEdit(before, candidate, rules)) {
                        rejected = true
                        val original = before
                        val selStart = edit.selectionStart.coerceIn(0, original.length)
                        val selEnd = edit.selectionEnd.coerceIn(0, original.length)
                        edit.setText(original)
                        edit.setSelection(selStart.coerceAtMost(selEnd), selStart.coerceAtLeast(selEnd))
                        before = original
                        rejected = false
                        android.widget.Toast.makeText(
                            ctx,
                            "已达${rules.unit}数上限 ${rules.maxChars} ${rules.unit}，本次输入未写入；请先精简",
                            android.widget.Toast.LENGTH_SHORT
                        ).show()
                    }
                    answers[q.id] = edit.text?.toString().orEmpty()
                    cb.onTextAnswerChanged?.invoke(q) ?: cb.onAnswerChanged(q)
                    renderCount()
                }
            })
        }
        renderCount()

        val actions = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        if (!readOnly) {
            val fullScreen = touchedButton(ctx, "全屏写作", primaryColor, density, fontScale).apply {
                contentDescription = "全屏写作：第 $number 题"
                setOnClickListener {
                    val current = edit.text?.toString().orEmpty()
                    answers[q.id] = current
                    cb.onTextAnswerChanged?.invoke(q)
                    if (cb.onFullScreenWrite != null) {
                        cb.onFullScreenWrite.invoke(q, current)
                    } else {
                        val imm = ctx.getSystemService(android.content.Context.INPUT_METHOD_SERVICE)
                            as? android.view.inputmethod.InputMethodManager
                        imm?.showSoftInput(edit, android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT)
                        edit.requestFocus()
                    }
                }
            }
            actions.addView(fullScreen)
        }
        if (showInk && !readOnly) {
            val ink = touchedButton(ctx, "手写批注", metaColor, density, fontScale).apply {
                contentDescription = "为第 ${q.id} 题打开手写批注"
                setOnClickListener { cb.onInkClicked(q) }
            }
            actions.addView(ink)
        }
        if (!readOnly) {
            val clear = touchedButton(ctx, "清空文字", hintColor, density, fontScale).apply {
                visibility = if (edit.length() > 0) View.VISIBLE else View.GONE
                contentDescription = "清空本题文字答案，不影响手写笔迹"
                setOnClickListener {
                    edit.setText("")
                    answers[q.id] = ""
                    cb.onTextAnswerChanged?.invoke(q)
                }
            }
            clearButton = clear
            actions.addView(clear)
        }
        val spacer = View(ctx).apply {
            layoutParams = LinearLayout.LayoutParams(0, 1, 1f)
        }
        actions.addView(spacer)
        root.addView(actions)
        b.optionsBox.addView(root)

        if (revealNow) {
            val status = TextView(ctx).apply {
                text = if (initial.isBlank()) "未作答" else "已保存文本答案"
                setTextColor(if (initial.isBlank()) hintColor else metaColor)
                textSize = 12f * fontScale
                setPadding(0, (4 * density).toInt(), 0, (4 * density).toInt())
            }
            root.addView(status)
        }
    }

    private fun touchedButton(
        ctx: android.content.Context,
        text: String,
        color: Int,
        density: Float,
        fontScale: Float
    ): TextView = TextView(ctx).apply {
        this.text = text
        minWidth = (72 * density).toInt()
        minHeight = (48 * density).toInt()
        gravity = Gravity.CENTER
        textSize = 14f * fontScale
        setTextColor(color)
        background = android.util.TypedValue().let { value ->
            ctx.theme.resolveAttribute(android.R.attr.selectableItemBackground, value, true)
            ContextCompat.getDrawable(ctx, value.resourceId)
        }
    }

    // ---------------- 选项 ----------------

    private fun buildOptions(
        b: ItemQuestionPageBinding,
        q: Question,
        answers: MutableMap<Long, String>,
        fontScale: Float,
        cb: Callbacks,
        night: Boolean,
        revealNow: Boolean,
        readOnly: Boolean = false,
        compact: Boolean = false,
        practice: Boolean = false
    ) {
        val ctx = b.root.context
        val inflater = LayoutInflater.from(ctx)
        val multi = q.type == QuestionType.MULTI || q.type == QuestionType.UNCERTAIN
        val selected = parseKeys(answers[q.id])
        // 即时判分的着色基准：正确项 = 绿，选错的项 = 红
        val correctKeys = if (revealNow) revealKeys(q) else emptySet()
        val wrongSelected = if (revealNow) selected.filter { it !in correctKeys }.toSet() else emptySet()

        /** 选中 / 取消某一项：单选换项、多选增删，然后就地刷新徽标 */
        fun pick(key: String) {
            val k = key.uppercase()
            if (multi) {
                if (!selected.remove(k)) selected.add(k)
            } else {
                selected.clear()
                selected.add(k)
            }
            answers[q.id] = selected.sorted().joinToString(",")
            refreshSelection(b, q, answers, night)
            cb.onAnswerChanged(q)
        }

        /**
         * 打叉排除一个**已选**项：排除与「已选」互斥，答案要跟着撤
         * （单选清空、多选只删这一项），否则会出现「灰掉的项还计分」。
         */
        fun unpick(key: String) {
            if (!selected.remove(key.uppercase())) return
            answers[q.id] = selected.sorted().joinToString(",")
            refreshSelection(b, q, answers, night)
            cb.onAnswerChanged(q)
        }

        // 图形推理那种「每个选项就是一张图」的题：横排一行、图按格宽等比缩小，
        // 四个图放一起才比得出来；文字选项仍旧单列。
        if (!practice && isImageOnlyOptions(q)) {
            val revealFor: (String) -> Reveal = { key ->
                when {
                    revealNow && correctKeys.isNotEmpty() && key in correctKeys -> Reveal.RIGHT
                    revealNow && key in wrongSelected -> Reveal.WRONG
                    else -> Reveal.NONE
                }
            }
            b.optionsBox.addView(
                buildImageOptionsRow(
                    b.optionsBox, q, { selected }, night, fontScale,
                    revealFor = revealFor,
                    onPick = { pick(it) },
                    onCrossChanged = { key, crossed -> if (crossed) unpick(key) },
                    readOnly = readOnly
                )
            )
            return
        }

        /** 绑定单个选项行 */
        fun bindOption(opt: com.lytree.qbank.data.model.Option): ItemOptionBinding {
            val item = ItemOptionBinding.inflate(inflater, b.optionsBox, false)
            if (practice) configurePracticeOptionRow(item, fontScale, compact)
            if (compact) {
                val pad = (5 * ctx.resources.displayMetrics.density).toInt()
                item.root.setPadding(
                    item.root.paddingLeft, pad, item.root.paddingRight, pad
                )
            }
            bindOptionKey(item, q, opt)
            item.tvKey.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f * fontScale)
            val key = opt.key.uppercase()

            /** 按「当前选中 + 打叉 + 判分」重画这一行（长按 / 点叉后要就地更新，不整卡重绑） */
            fun refresh() = applyOptionState(
                item,
                selected.contains(key),
                OptionCross.isCrossed(q.id, key),
                night,
                when {
                    revealNow && correctKeys.isNotEmpty() && key in correctKeys -> Reveal.RIGHT
                    revealNow && key in wrongSelected -> Reveal.WRONG
                    else -> Reveal.NONE
                },
                multiChoice = isMultiChoice(q)
            )

            /** 图上长按 = 整行长按（翻转排除态 → 撤答案 → 重画），两条路径别分叉 */
            fun toggleCrossOnImage() {
                if (OptionCross.toggle(q.id, opt.key)) unpick(key)
                refresh()
            }

            bindOptionBody(
                item, opt.text, night, fontScale,
                onImageLongPress = if (readOnly) null else { { toggleCrossOnImage() } }
            )
            refresh()

            // 把 item 绑定挂到子 view 上，作答后就地刷新徽标时不必重新解析下标
            item.root.tag = item
            // 只读复习：不挂手势，已判分的圈色停在本来的位置，点一下不会把答案「改成」别的项
            if (!readOnly) {
                bindOptionInteractions(
                    item, q.id, opt.key,
                    onPick = { pick(opt.key) },
                    onCrossChanged = { crossed ->
                        if (crossed) unpick(key)
                        refresh()
                    }
                )
            }
            return item
        }

        // 文字选项默认单列（对齐参考应用手机端：即便「2个 / 3个」这种超短选项也是竖排一列）；
        // 网页编辑器给这一题设了「两列」时，2~4 个选项两两一行（2×2），短选项一眼看全。
        if (q.twoColumnOptions && q.options.size in 2..4 && !q.options.any { it.text.length > 80 } && (b.optionsBox.width.takeIf { it > 0 }?.div(ctx.resources.displayMetrics.density) ?: ctx.resources.configuration.screenWidthDp.toFloat()) >= 440f) {
            val gap = (10 * ctx.resources.displayMetrics.density).toInt()
            var start = 0
            while (start < q.options.size) {
                val line = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
                b.optionsBox.addView(
                    line,
                    LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT
                    )
                )
                val end = minOf(start + 2, q.options.size)
                for (i in start until end) {
                    val root = bindOption(q.options[i]).root
                    line.addView(
                        root,
                        LinearLayout.LayoutParams(
                            0,
                            LinearLayout.LayoutParams.WRAP_CONTENT,
                            1f
                        ).apply { if (i < end - 1) marginEnd = gap }
                    )
                }
                start = end
            }
            return
        }
        q.options.forEach { opt -> b.optionsBox.addView(bindOption(opt).root) }
    }

    /**
     * 选项是不是「每项一张图、没有正文」的题型（图形推理最典型）。
     *
     * 只有 2~4 项才横排：再多一行就挤成缩略图墙了，还不如单列看大图。
     */
    fun isImageOnlyOptions(q: Question): Boolean {
        if (q.options.size !in 2..4) return false
        return q.options.all { opt ->
            val c = MaterialRenderer.splitOption(opt.text)
            c.text.isBlank() && c.images.size == 1
        }
    }

    /**
     * 图片选项横向排成一行：每格宽度均分，图按格宽等比缩放（高不过 1.5 倍格宽，也要矮一档），
     * A/B/C/D 徽标放在图上方居中——图一高，徽标在左侧会把整行撑歪。
     *
     * 手势：**点图 = 看大图，点字母圈 / 行内空白 = 选中，长按 = 打叉**。
     * 图片按格宽等比显示，过高时缩回格子内。
     *
     * [selectedProvider] 传函数而不是快照：行内的「打叉 / 恢复」是就地重画的，
     * 得快照会读到打叉前的选中态（叉还在、圈还是蓝的）。
     *
     * [applyRowPadding] 为 false 时不吃行内留白：分屏右栏整页已经有左右留白了。
     */
    fun buildImageOptionsRow(
        container: ViewGroup,
        q: Question,
        selectedProvider: () -> Set<String>,
        night: Boolean,
        fontScale: Float = 1f,
        revealFor: ((String) -> Reveal)? = null,
        applyRowPadding: Boolean = true,
        onPick: (String) -> Unit,
        /** 打叉状态变了：调用方负责把已选项从答案里撤掉（重画由本行自己做） */
        onCrossChanged: ((key: String, crossed: Boolean) -> Unit)? = null,
        /** 只读复习：不挂点选 / 打叉手势，行内只保留判分着色 */
        readOnly: Boolean = false
    ): View {
        val ctx = container.context
        val res = ctx.resources
        val dm = res.displayMetrics
        val inflater = LayoutInflater.from(ctx)
        val gap = (8 * dm.density).toInt()
        val padStart = if (applyRowPadding) res.getDimensionPixelSize(R.dimen.fb_tree_option_pad_start) else 0
        val padEnd = if (applyRowPadding) res.getDimensionPixelSize(R.dimen.fb_content_padding_h) else 0
        val padV = res.getDimensionPixelSize(R.dimen.fb_option_row_padding_v)
        val count = q.options.size.takeIf { it > 0 } ?: 1
        val cellWidth = ((dm.widthPixels - padStart - padEnd - gap * (count - 1)) / count)
            .coerceAtLeast(gap * 4)
        // 高度按格宽放一档半：正方图就是格子宽，长条图不会把一行顶得过高
        val maxHeightDp = (cellWidth / dm.density * 1.5f).coerceIn(72f, 180f)
        val circle = res.getDimensionPixelSize(R.dimen.fb_option_circle)

        val row = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.TOP
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            )
            setPadding(padStart, padV, padEnd, padV)
        }

        q.options.forEachIndexed { index, opt ->
            val item = ItemOptionBinding.inflate(inflater, row, false)
            item.root.layoutParams = LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
            ).apply {
                if (index < count - 1) marginEnd = gap
            }
            (item.root as LinearLayout).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER_HORIZONTAL
                setPadding(0, (4 * dm.density).toInt(), 0, (2 * dm.density).toInt())
            }
            bindOptionKey(item, q, opt)
            item.tvKey.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f * fontScale)
            item.tvKey.layoutParams = LinearLayout.LayoutParams(circle, circle).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                bottomMargin = (6 * dm.density).toInt()
            }
            // 竖排之后正文容器要自己撑满格宽（XML 里是 0dp + weight，那是横向行用的）
            item.optionBody.layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            )
            item.tvText.visibility = View.GONE

            val content = MaterialRenderer.splitOption(opt.text)
            item.optionMedia.visibility = View.VISIBLE

            val key = opt.key.uppercase()
            // 竖排之后叉号落到图下方居中（XML 里那条 8dp 起始边距是给横排用的）
            item.ivCross.layoutParams = LinearLayout.LayoutParams(
                (16 * dm.density).toInt(), (16 * dm.density).toInt()
            ).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                topMargin = (4 * dm.density).toInt()
            }

            fun refresh() = applyOptionState(
                item,
                selectedProvider().contains(key),
                OptionCross.isCrossed(q.id, key),
                night,
                revealFor?.invoke(key) ?: Reveal.NONE,
                multiChoice = isMultiChoice(q)
            )

            /** 图上长按 = 整行长按（翻转排除态 → 交给调用方撤答案 → 重画） */
            fun toggleCrossOnImage() {
                val crossed = OptionCross.toggle(q.id, opt.key)
                onCrossChanged?.invoke(key, crossed)
                refresh()
            }

            // 图按格宽缩、点图看大图；字母圈照样是选中，长按（含图上的长按）是打叉
            MaterialRenderer.renderOptionImages(
                ctx, item.optionMedia, content.images, night,
                compact = true, widthPx = cellWidth, maxHeightDp = maxHeightDp,
                onLongPress = { toggleCrossOnImage() }
            )
            refresh()
            item.root.tag = item
            if (!readOnly) {
                bindOptionInteractions(
                    item, q.id, opt.key,
                    onPick = { onPick(key) },
                    onCrossChanged = { crossed ->
                        onCrossChanged?.invoke(key, crossed)
                        refresh()
                    }
                )
            }
            row.addView(item.root)
        }
        return row
    }

    /**
     * 选项正文：文字 + 配图。
     *
     * 图形推理那种「四个选项就是四张图」的题，选项单元格里放的就是图片地址
     * （写法与材料图片一致，见 [MaterialRenderer.splitOption]）。图片多大就显示多大
     * （只缩不放、保持原比例），最高 240dp；**点图看大图**，点其余部分是选这一项。
     * 配图上的长按交给 [onImageLongPress]，否则图片可点会把整行的「长按打叉」吃掉。
     *
     * 弹出材料的左右分屏（答题页 `ExamActivity` 右栏）也走这里，两处口径一致，别各写一份。
     */
    fun bindOptionBody(
        item: ItemOptionBinding,
        text: String,
        night: Boolean,
        fontScale: Float = 1f,
        onImageLongPress: (() -> Unit)? = null
    ) {
        val ctx = item.root.context
        val content = MaterialRenderer.splitOption(text)
        // 每次重绑先清掉旧富文本，避免 RecyclerView 复用后叠加多个公式 View。
        item.optionRich.removeAllViews()
        item.optionRich.visibility = View.GONE
        val body = if (content.interleaved) "" else content.text
        item.tvText.text = InlineMarkdown.render(ctx, body)
        item.tvText.setTextColor(
            ContextCompat.getColor(
                ctx, if (night) R.color.fb_night_text else R.color.fb_option_text
            )
        )
        item.tvText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f * fontScale)
        item.tvText.setLineSpacing(5f * ctx.resources.displayMetrics.density * fontScale, 1f)
        item.tvText.visibility = if (body.isNotEmpty()) View.VISIBLE else View.GONE

        // 公式选项与题干共用 RaTeX 原生 Span；普通选项仍走原生 TextView。
        val formula = body.takeIf { MathRenderer.containsFormula(it) }
        if (formula != null) {
            item.tvText.visibility = View.GONE
            item.optionRich.visibility = View.VISIBLE
            val rich = MathRenderer.buildParagraph(
                ctx, formula, night, 16f * fontScale, 5f * fontScale,
                if (night) R.color.fb_night_text else R.color.fb_option_text
            )
            item.optionRich.addView(
                rich,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
            )
        }

        // 徽标对齐：带图的选项顶对齐——图一高，圆标居中会飘到图中间，A/B/C/D 反而对不上号；
        // 纯文字仍整块居中（多行时圈落在文字块中间，与原来的口径一致）。
        // 只有图时图顶有 6dp 间距（见 MaterialRenderer.buildImage），徽标跟着让 6dp 才对得齐。
        val hasImage = content.hasImages
        (item.root as? LinearLayout)?.gravity =
            if (hasImage) Gravity.TOP else Gravity.CENTER_VERTICAL
        (item.tvKey.layoutParams as? LinearLayout.LayoutParams)?.let { lp ->
            val top = if (hasImage && content.text.isEmpty()) {
                (6 * ctx.resources.displayMetrics.density).toInt()
            } else {
                0
            }
            if (lp.topMargin != top) {
                lp.topMargin = top
                item.tvKey.layoutParams = lp
            }
        }

        if (content.hasImages) {
            item.optionMedia.visibility = View.VISIBLE
            MaterialRenderer.renderOptionImages(
                ctx, item.optionMedia, content.images, night,
                onLongPress = onImageLongPress
            )
            if (content.interleaved) {
                // 从后向前插入，前面图片的索引保持不变。
                for (i in content.textRuns.indices.reversed()) {
                    val run = content.textRuns[i]
                    if (run.isEmpty()) continue
                    val paragraph = MathRenderer.buildParagraph(
                        ctx, run, night, 16f * fontScale, 5f * fontScale,
                        if (night) R.color.fb_night_text else R.color.fb_option_text
                    )
                    item.optionMedia.addView(paragraph, i)
                }
            }
        } else {
            item.optionMedia.visibility = View.GONE
            item.optionMedia.removeAllViews()
        }
    }

    /**
     * 选项行的两个手势：**点 = 选这一项，长按 = 打叉排除**。
     *
     * 打叉是「排除法」：划掉的项变灰、打叉，**不能再点选**；想反悔就再点一下（或再长按），
     * 立刻回到可选状态。所以点叉不等于作答，[onPick] 只在没划掉时才走。
     *
     * 这里只管手势与状态位，**不碰答案**：划掉的是已选项时由调用方在 [onCrossChanged] 里
     * 把它从答案里撤掉（单选清空 / 多选删这一项），并按自己的口径重画这一行——
     * 主答题页、图选项一行、分屏页共用同一套手势，各家的重画逻辑才不会漂。
     */
    fun bindOptionInteractions(
        item: ItemOptionBinding,
        questionId: Long,
        key: String,
        onPick: () -> Unit,
        onCrossChanged: (crossed: Boolean) -> Unit
    ) {
        item.root.setOnClickListener {
            if (OptionCross.isCrossed(questionId, key)) {
                // 点在叉掉的项上 = 撤销排除，回到可选状态（不是作答）
                OptionCross.toggle(questionId, key)
                onCrossChanged(false)
            } else {
                onPick()
            }
        }
        item.root.setOnLongClickListener { v ->
            val crossed = OptionCross.toggle(questionId, key)
            onCrossChanged(crossed)
            v.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
            true
        }
    }

    /**
     * 一行选项的完整外观：徽标 + 正文 + 配图 + 叉号，三个状态一起算，别分两次调用。
     *
     * 划掉（排除）后的样子：徽标换成**灰色实心圆**（灰点，与「未选」的描边圈区分开），
     * 正文压删除线并置灰，配图压暗，行尾亮一个叉号。
     *
     * 优先级：判对绿 / 判错红 > 已选蓝 > 已排除灰点 > 未选描边圈——
     * 判分结果是答案本身，不能被「已排除」盖掉（选项先划掉后来又被选中的极端情况也按这个来）。
     */
    fun applyOptionState(
        item: ItemOptionBinding,
        selected: Boolean,
        crossed: Boolean,
        night: Boolean = false,
        reveal: Reveal = Reveal.NONE,
        multiChoice: Boolean = false
    ) {
        val ctx = item.root.context
        val gray = ContextCompat.getColor(
            ctx, if (night) R.color.fb_night_text_meta else R.color.fb_text_placeholder
        )

        if (crossed && !selected && reveal == Reveal.NONE) {
            // 灰点：实心浅灰圆 + 更深一档的字母，一眼看得出「这项我排除了」
            item.tvKey.setBackgroundResource(
                if (night) R.drawable.bg_fb_circle_crossed_night else R.drawable.bg_fb_circle_crossed
            )
            item.tvKey.setTextColor(
                ContextCompat.getColor(
                    ctx,
                    if (night) R.color.fb_night_circle_crossed_text else R.color.fb_circle_crossed_text
                )
            )
        } else {
            applyCircleState(item, selected, night, reveal)
        }

        // 多选采用圆角方形徽标：单选、判断仍为圆形，所有颜色和状态逻辑不变。
        (item.tvKey.background?.mutate() as? GradientDrawable)?.let { badge ->
            badge.shape = if (multiChoice) GradientDrawable.RECTANGLE else GradientDrawable.OVAL
            badge.cornerRadius = if (multiChoice) 6f * ctx.resources.displayMetrics.density else 0f
            item.tvKey.background = badge
        }
        // 选项行不铺卡片底色，直接落在页面底上；状态语义交给左侧徽标，按压只留水波纹。
        val density = ctx.resources.displayMetrics.density
        val surface = GradientDrawable().apply {
            cornerRadius = 10 * density
            setColor(android.graphics.Color.TRANSPARENT)
        }
        val mask = GradientDrawable().apply {
            cornerRadius = 10 * density
            setColor(android.graphics.Color.WHITE)
        }
        item.root.background = android.graphics.drawable.RippleDrawable(
            android.content.res.ColorStateList.valueOf(ctx.getColor(if (night) R.color.fb_night_ripple else R.color.fb_ripple)),
            surface, mask
        )
        item.root.isSelected = selected
        androidx.core.view.ViewCompat.setStateDescription(item.root, when {
            reveal == Reveal.RIGHT -> if (selected) "已选，正确答案" else "正确答案"
            reveal == Reveal.WRONG -> "已选，错误答案"
            crossed -> "已排除"
            selected -> "已选"
            else -> "未选"
        })
        val flags = item.tvText.paintFlags
        item.tvText.paintFlags = if (crossed) flags or Paint.STRIKE_THRU_TEXT_FLAG
            else flags and Paint.STRIKE_THRU_TEXT_FLAG.inv()
        item.tvText.setTextColor(
            if (crossed) gray else ctx.getColor(if (night) R.color.fb_night_text else R.color.fb_option_text)
        )
        // 图上看不出删除线，压暗 + 叉号一起说明「这项排除了」
        item.optionMedia.alpha = if (crossed) 0.3f else 1f
        item.ivCross.visibility = if (crossed) View.VISIBLE else View.GONE
        item.ivCross.setColorFilter(gray)
    }

    /** 作答后就地刷新所有选项徽标（不重绑整张卡） */
    private fun refreshSelection(
        b: ItemQuestionPageBinding,
        q: Question,
        answers: MutableMap<Long, String>,
        night: Boolean
    ) {
        val selected = parseKeys(answers[q.id])
        for (i in 0 until b.optionsBox.childCount) {
            val child = b.optionsBox.getChildAt(i)
            if (child.tag is ItemOptionBinding) {
                // 单列：child 本身就是选项行
                applyState(child.tag as ItemOptionBinding, q.id, selected, night, isMultiChoice(q))
            } else if (child is ViewGroup) {
                // 横排容器：两列老版式，或「图选项一行」（见 [buildImageOptionsRow]）；
                // 逐个刷新（占位 View 没 tag 会跳过）
                for (j in 0 until child.childCount) {
                    val inner = child.getChildAt(j)
                    (inner.tag as? ItemOptionBinding)?.let { applyState(it, q.id, selected, night, isMultiChoice(q)) }
                }
            }
        }
    }

    private fun applyState(
        item: ItemOptionBinding,
        questionId: Long,
        selected: Set<String>,
        night: Boolean,
        multiChoice: Boolean
    ) {
        val key = (item.tvKey.tag as? String ?: item.tvKey.text.toString()).uppercase()
        applyOptionState(item, selected.contains(key), OptionCross.isCrossed(questionId, key), night, multiChoice = multiChoice)
    }

    private fun judgeGlyph(text: String): String? = when (Judge.normalizeText(text)) {
        "正确", "对", "t", "true", "yes", "y", "√", "✓" -> "✓"
        "错误", "错", "f", "false", "no", "n", "×", "✗" -> "×"
        else -> null
    }

    private fun judgeDisplay(q: Question, raw: String): String? {
        if (raw.isBlank()) return null
        val option = q.options.firstOrNull { it.key.equals(raw.trim(), ignoreCase = true) }
        return judgeGlyph(option?.text ?: raw)
    }

    /** 普通卷与私有混合卷共用练习选项行尺寸和触控区域。 */
    internal fun configurePracticeOptionRow(item: ItemOptionBinding, fontScale: Float = 1f, compact: Boolean = false) {
        val ctx = item.root.context
        val density = ctx.resources.displayMetrics.density
        val size = (ctx.resources.getDimension(R.dimen.fb_option_circle) * fontScale.coerceAtLeast(1f)).toInt()
        item.tvKey.layoutParams = item.tvKey.layoutParams.apply { width = size; height = size }
        val pad = (8 * density).toInt()
        item.root.setPadding(pad, pad, item.root.paddingRight, pad)
        (item.root.layoutParams as android.view.ViewGroup.MarginLayoutParams).bottomMargin = (4 * density).toInt()
        item.root.minimumHeight = ((if (compact) 48 else 60) * density).toInt()
        item.tvKey.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f * fontScale)
    }

    /** 判断题只替换显示标识，原 A/B 或其他 key 保留给作答与同步。 */
    internal fun bindOptionKey(item: ItemOptionBinding, q: Question, opt: com.lytree.qbank.data.model.Option) {
        item.tvKey.tag = opt.key
        item.tvKey.text = if (q.type == QuestionType.TRUE_FALSE) judgeGlyph(opt.text) ?: opt.key else opt.key
    }

    private fun isMultiChoice(q: Question): Boolean = q.type == QuestionType.MULTI || q.type == QuestionType.UNCERTAIN

    /** `"A,C"` / `"a，c"` / `"A C"` 统一解成大写键集合 */
    fun parseKeys(raw: String?): MutableSet<String> =
        (raw ?: "").split(',', '，', ' ')
            .map { it.trim().uppercase() }
            .filter { it.isNotEmpty() }
            .toMutableSet()

    /** 圆形徽标：未选为空心描边圈；选中蓝、答对绿、答错红为实心圆加反白字母。 */
    enum class Reveal { NONE, RIGHT, WRONG }

    fun applyCircleState(
        item: ItemOptionBinding,
        selected: Boolean,
        night: Boolean = false,
        reveal: Reveal = Reveal.NONE
    ) {
        val ctx = item.root.context
        val fillRes = when {
            reveal == Reveal.RIGHT -> if (night) R.color.fb_night_option_badge_correct else R.color.fb_option_badge_correct
            reveal == Reveal.WRONG -> if (night) R.color.fb_night_option_badge_wrong else R.color.fb_option_badge_wrong
            selected -> if (night) R.color.fb_night_primary else R.color.fb_primary
            else -> null
        }
        if (fillRes != null) {
            val onRes = when {
                reveal != Reveal.NONE -> R.color.fb_option_badge_on_result
                else -> if (night) R.color.fb_night_text_on_primary else R.color.fb_circle_on
            }
            item.tvKey.background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(ctx.getColor(fillRes))
            }
            item.tvKey.setTextColor(ctx.getColor(onRes))
            return
        }
        val border = if (night) R.color.fb_night_circle_stroke else R.color.fb_circle_stroke
        val foreground = if (night) R.color.fb_night_circle_text else R.color.fb_circle_text
        item.tvKey.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(android.graphics.Color.TRANSPARENT)
            setStroke(ctx.resources.displayMetrics.density.toInt().coerceAtLeast(1), ctx.getColor(border))
        }
        item.tvKey.setTextColor(ctx.getColor(foreground))
    }

    /**
     * 即时判分用的「正确项集合」：标准答案键与选项 key 的交集优先；
     * 判断题答案常以「正确/错误/T/F」入库而不与选项 key（A/B）对应，此时按选项文本兜底匹配。
     */
    private fun revealKeys(q: Question): Set<String> {
        if (!Judge.hasStandard(q)) return emptySet()
        val optionKeys = q.options.map { it.key.uppercase() }.toSet()
        val direct = q.answerKeys().filter { it in optionKeys }.toSet()
        if (direct.isNotEmpty()) return direct
        if (q.type == QuestionType.TRUE_FALSE) {
            val raw = Judge.normalizeText(q.answer)
            val isTrue = raw in setOf("t", "true", "y", "yes", "对", "正确", "√")
            return q.options.filter { o ->
                val t = Judge.normalizeText(o.text)
                if (isTrue) t in setOf("正确", "对", "t", "true", "yes", "y", "√")
                else t in setOf("错误", "错", "f", "false", "no", "n", "×")
            }.map { it.key.uppercase() }.toSet()
        }
        return emptySet()
    }

    fun fmtScore(v: Double): String =
        if (v == v.toLong().toDouble()) v.toLong().toString()
        else String.format(Locale.CHINA, "%.1f", v)
}
