package com.lytree.qbank.ui

import android.content.res.ColorStateList
import android.content.res.Resources
import android.view.View
import androidx.core.content.ContextCompat
import androidx.core.widget.ImageViewCompat
import com.lytree.qbank.R
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.databinding.ViewFbAnalysisCardBinding
import com.lytree.qbank.databinding.ViewFbAnswerBlockBinding
import com.lytree.qbank.databinding.ViewFbAnswerSummaryBinding
import com.lytree.qbank.engine.Judge
import com.lytree.qbank.engine.Policy
import com.lytree.qbank.ui.record.RecordAdapter

/**
 * 解析页统计两项的数据（对齐参考应用「答题时间 / 易错项」——
 * 那边是全站口径，这边用本机数据聚合：用时来自 `record_question_times`，
 * 易错项来自全库 `record_answers` 按题聚合）。
 *
 * 没有数据的项显示「--」；整项没数据时统计行整行不出现。
 */
data class QuestionStats(
    /** 本次记录里这道题的累计秒数（没计过时为 null） */
    val seconds: Int? = null,
    /** 历史上答错最多的选项（如 "C"；没答错过为 null） */
    val commonWrong: String? = null
)

/**
 * 作答小结 + 解析的编排层：判一次分，然后把结果分给两张卡。
 *
 * 三块内容各有一份布局和一份绑定：
 * - [AnswerSummary] → `view_fb_answer_summary.xml`（浅灰卡：正确答案 / 你的答案）
 * - 统计两项 → `statsRow`（答题时间 / 易错项，有数据才出现）
 * - [AnalysisCard]  → `view_fb_analysis_card.xml`（白底描边卡：可收起的解析）
 *
 * 之所以拆成几张卡：答案和解析本来就不同命——答案永远有（含「未作答」），解析常常没有；
 * 挤在一张卡里，没解析的题会剩一截空卡底，「解析」这个标题也没了着落。
 *
 * 答题页、解析页（[QuestionReviewActivity]）、弹出材料的左右分屏右栏都调这里，
 * 三处共用同一套口径（以前是三处各拼一段 buildString）。
 */
object AnswerBlock {

    fun bind(
        b: ViewFbAnswerBlockBinding,
        q: Question,
        userAnswer: String,
        policy: Policy = Policy.DEFAULT,
        /** 夜间：只换底色与字色，版式一律不动 */
        night: Boolean = false,
        /** 统计两项（解析页传，答题页不传）；传了但全空时统计行也自动收起 */
        stats: QuestionStats? = null,
        /** 配对/排序可显示片段正文；为空时仍显示原始 id 摘要。判分始终用 userAnswer。 */
        displayCorrectAnswer: String? = null,
        displayUserAnswer: String? = null,
        /** 已交卷/服务端评分结果；为空时按当前题库标准答案即时重判。 */
        savedResult: AnswerResult? = null,
        /** 旧记录没有题干快照时，提示当前解析可能已不是交卷时版本。 */
        snapshotCompatible: Boolean = true,
    ) {
        val judged = Judge.judge(q, userAnswer, policy)
        val r = savedResult ?: judged
        AnswerSummary.bind(b.summary, q, userAnswer, r, night, displayCorrectAnswer, displayUserAnswer)
        bindStats(b, stats, night)
        val analysis = buildString {
            append(analysisText(b.root.resources, q, r))
            if (r.gradedAt > 0 && r.gradingSource == "human") {
                if (isNotBlank()) append("\n\n")
                append("人工评分时间：").append(java.text.DateFormat.getDateTimeInstance(
                    java.text.DateFormat.SHORT, java.text.DateFormat.SHORT
                ).format(java.util.Date(r.gradedAt)))
            }
            if (r.comment.isNotBlank()) {
                if (isNotBlank()) append("\n\n")
                append("评分评语：").append(r.comment.trim())
            }
            if (!snapshotCompatible) {
                if (isNotEmpty()) append("\n\n")
                append("本题为旧记录，未保存交卷时题干快照；当前题目或答案可能已更新，请结合原作答核对。")
            }
        }
        AnalysisCard.bind(b.analysis, analysis, night)
        b.root.visibility = View.VISIBLE
    }

    /** 统计两项：两格各管各的数据源，缺哪项补「--」；两项全缺就整行收起 */
    private fun bindStats(b: ViewFbAnswerBlockBinding, stats: QuestionStats?, night: Boolean) {
        val row = b.statsRow
        if (stats == null || (stats.seconds == null && stats.commonWrong == null)) {
            row.visibility = View.GONE
            return
        }
        val ctx = row.context

        // 答题时间（蓝）：本次记录里的累计秒数；没计过时给「--」
        b.tvStatTime.text = stats.seconds?.let { RecordAdapter.fmtDuration(it) } ?: "--"
        // 易错项（红）：历史上答错最多的选项；没答错过给「--」
        b.tvStatTrap.text = stats.commonWrong ?: "--"
        b.tvStatTime.setTextColor(ContextCompat.getColor(ctx, if (night) R.color.fb_night_primary else R.color.fb_primary))
        b.tvStatTrap.setTextColor(ContextCompat.getColor(ctx, if (night) R.color.fb_night_danger else R.color.fb_danger))
        row.visibility = View.VISIBLE
    }

    /** 未交卷 / 未到判分时机：整块收起（答题页交卷前就是这个状态） */
    fun hide(b: ViewFbAnswerBlockBinding) {
        b.root.visibility = View.GONE
    }

    /** 解析正文：待补答案时换成补录说明——题没有标准答案，也就无解析可看 */
    private fun analysisText(res: Resources, q: Question, r: AnswerResult): String =
        if (r.pending) {
            res.getString(R.string.pending_answer_empty) + "\n" +
                res.getString(R.string.pending_answer_hint)
        } else {
            q.analysis.trim()
        }
}

/**
 * 作答小结卡：左「正确答案」右「你的答案」，答案值 18sp 加粗、按对错着色
 * （绿 = 对 / 橙 = 部分得分 / 红 = 错 / 灰 = 未作答）。
 *
 * 待补答案时左栏整栏收起——不留一个空的绿色答案；部分得分才在卡底补一行具体分数。
 */
object AnswerSummary {

    fun bind(
        b: ViewFbAnswerSummaryBinding,
        q: Question,
        userAnswer: String,
        r: AnswerResult,
        night: Boolean = false,
        displayCorrectAnswer: String? = null,
        displayUserAnswer: String? = null
    ) {
        val ctx = b.root.context
        // 标签色与「未作答 / 待补答案」的答案色共用一个色号：下面分色时只能传**资源 id**，
        // 传已解析的颜色值会走进 Resources.getColor(int) 抛 NotFoundException
        val metaRes = if (night) R.color.fb_night_text_meta else R.color.fb_text_meta
        val metaColor = ContextCompat.getColor(ctx, metaRes)
        b.root.setBackgroundResource(
            if (night) R.drawable.bg_fb_note_night else R.drawable.bg_fb_note
        )
        b.tvCorrectLabel.setTextColor(metaColor)
        b.tvMineLabel.setTextColor(metaColor)

        // 左栏：正确答案
        b.correctGroup.visibility = if (r.pending) View.GONE else View.VISIBLE
        b.tvCorrectValue.text = displayCorrectAnswer ?: q.displayAnswer()
        b.tvCorrectValue.setTextColor(
            ContextCompat.getColor(ctx, if (night) R.color.fb_night_success else R.color.fb_success)
        )

        // 右栏：你的答案（颜色直接说明对错）
        b.tvMineValue.text = displayUserAnswer?.takeIf { it.isNotBlank() }
            ?: userAnswer.ifBlank { ctx.getString(R.string.answer_unanswered) }
        b.tvMineValue.setTextColor(
            ContextCompat.getColor(
                ctx,
                when {
                    userAnswer.isBlank() -> metaRes
                    r.pending -> metaRes
                    r.correct -> if (night) R.color.fb_night_success else R.color.fb_success
                    r.partial -> if (night) R.color.fb_night_warning else R.color.fb_warning
                    else -> if (night) R.color.fb_night_danger else R.color.fb_danger
                }
            )
        )

        // 待评 / 已确认 / 部分得分都要明确；0 分确认与尚未评分不能混为一谈。
        val status = when {
            r.pending -> "待补答案，暂不计分"
            r.pendingReview -> "待人工评分；当前为暂计分"
            r.reviewStatus == com.lytree.qbank.data.model.ReviewStatus.CONFIRMED.code ->
                "已确认得分 ${QuestionCardBinder.fmtScore(r.effectiveEarned)}/${QuestionCardBinder.fmtScore(r.full)}"
            r.partial -> "部分得分 " +
                "${QuestionCardBinder.fmtScore(r.effectiveEarned)}/${QuestionCardBinder.fmtScore(r.full)}"
            else -> ""
        }
        if (status.isNotBlank()) {
            b.tvResult.visibility = View.VISIBLE
            b.tvResult.text = status
        } else {
            b.tvResult.visibility = View.GONE
        }

        b.root.visibility = View.VISIBLE
    }
}

/**
 * 解析卡：双圆图标 + 「解析」标题 + 右侧收起箭头，正文 15sp、行距放宽。
 *
 * 点标题行收起 / 展开（箭头跟着翻转）；没有解析内容时整张卡不出现，
 * 免得只挂一个空标题。每次重绑都回到展开态——卡片会被复用，收起状态不必跨题记住。
 */
object AnalysisCard {

    fun bind(b: ViewFbAnalysisCardBinding, text: String, night: Boolean = false) {
        if (text.isBlank()) {
            hide(b)
            return
        }
        val ctx = b.root.context
        b.root.setBackgroundResource(
            if (night) R.drawable.bg_fb_note_night else R.drawable.bg_fb_card_line
        )
        b.tvAnalysisTitle.setTextColor(
            ContextCompat.getColor(
                ctx, if (night) R.color.fb_night_text else R.color.fb_text_title
            )
        )
        b.tvAnalysis.setTextColor(
            ContextCompat.getColor(
                ctx, if (night) R.color.fb_night_text_body else R.color.fb_text_body
            )
        )
        ImageViewCompat.setImageTintList(
            b.icAnalysisChevron,
            ColorStateList.valueOf(
                ContextCompat.getColor(
                    ctx, if (night) R.color.fb_night_text_meta else R.color.fb_text_hint
                )
            )
        )

        MathRenderer.clear(b.analysisRichContainer)
        val blocks = MaterialRenderer.parse(text)
        val hasBlock = blocks.any { it !is MaterialRenderer.Block.Paragraph }
        val rich = MathRenderer.containsFormula(text) || hasBlock
        if (rich) {
            b.tvAnalysis.visibility = View.GONE
            b.analysisRichContainer.visibility = View.VISIBLE
            if (hasBlock) {
                MaterialRenderer.render(ctx, b.analysisRichContainer, text, night, 1f, 15f)
            } else {
                b.analysisRichContainer.addView(
                    MathRenderer.buildParagraph(ctx, text, night, 15f, 8f)
                )
            }
        } else {
            b.analysisRichContainer.visibility = View.GONE
            b.tvAnalysis.visibility = View.VISIBLE
            b.tvAnalysis.text = InlineMarkdown.render(ctx, text)
        }
        applyExpanded(b, expanded = true)
        b.btnAnalysisHeader.setOnClickListener {
            applyExpanded(b, expanded = b.analysisRichContainer.visibility == View.VISIBLE ||
                b.tvAnalysis.visibility == View.VISIBLE)
        }
        b.root.visibility = View.VISIBLE
    }

    fun hide(b: ViewFbAnalysisCardBinding) {
        b.root.visibility = View.GONE
        b.btnAnalysisHeader.setOnClickListener(null)
    }

    private fun applyExpanded(b: ViewFbAnalysisCardBinding, expanded: Boolean) {
        val richMath = b.analysisRichContainer.childCount > 0
        b.analysisRichContainer.visibility = if (expanded && richMath) View.VISIBLE else View.GONE
        b.tvAnalysis.visibility = if (expanded && !richMath) View.VISIBLE else View.GONE
        // 箭头朝下 = 可展开，朝上 = 可收起（与参考截图一致）
        b.icAnalysisChevron.rotation = if (expanded) 180f else 0f
    }
}
