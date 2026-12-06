package com.lytree.qbank.ui

import android.content.Context
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.lytree.qbank.R
import io.ratex.RaTeXException
import io.ratex.RaTeXSpan
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * 数学公式的原生渲染入口（不使用 WebView）。
 *
 * 公式排版**完全由 RaTeX 负责**：`LaTeXSegmenter` 只负责找出公式边界，
 * 公式体交给 [RaTeXSpan] 在 TextView 里直接排版，分式、根号、上下标、矩阵都由原生库绘制。
 * RaTeX 不可用或语法出错时按原始 LaTeX 显示，不再维护符号化转换。
 */
object MathRenderer {

    /**
     * 公式排版用的全局作用域：只做「创建 Span + 回填 TextView」，
     * 任务短且互相独立，不持有 Activity。
     */
    private val renderScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    fun containsFormula(text: String): Boolean = LatexSegmenter.containsMath(text)

    /** 清空公式容器；原生方案没有额外资源需要回收。 */
    fun clear(container: ViewGroup) {
        container.removeAllViews()
    }

    fun buildParagraph(
        context: Context,
        text: String,
        night: Boolean,
        fontSp: Float,
        lineSpacingDp: Float = 6f,
        textColorRes: Int? = null
    ): View {
        val color = ContextCompat.getColor(
            context,
            textColorRes ?: if (night) R.color.fb_night_text_body else R.color.fb_text_body
        )
        // RaTeX 的字体尺寸单位是 dp：sp × 系统字体缩放，与 Compose 版换算一致
        val fontDp = fontSp * context.resources.configuration.fontScale
        val segments = LatexSegmenter.split(text)
        val hasMath = segments.any { it is LatexSegment.Math }

        val view = TextView(context).apply {
            this.text = buildPlainText(context, segments)
            setTextColor(color)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, fontSp)
            setLineSpacing(dp(context, lineSpacingDp), 1f)
        }

        if (hasMath) {
            // RaTeX 创建是挂起函数：先显示原始 LaTeX，排好后再原地替换
            renderScope.launch {
                val rich = buildRichText(context, segments, fontDp, color)
                view.text = rich
            }
        }
        return view
    }

    /** 同步占位：普通文本走 markdown，公式先按原始 LaTeX 显示 */
    private fun buildPlainText(
        context: Context,
        segments: List<LatexSegment>
    ): SpannableStringBuilder {
        val builder = SpannableStringBuilder()
        appendSegments(context, segments, builder) { segment ->
            builder.append(segment.latex)
        }
        return builder
    }

    /** 原生排版：公式创建 RaTeXSpan；失败的单个公式按原始 LaTeX 显示 */
    private suspend fun buildRichText(
        context: Context,
        segments: List<LatexSegment>,
        fontDp: Float,
        color: Int
    ): SpannableStringBuilder {
        val builder = SpannableStringBuilder()
        appendSegments(context, segments, builder) { segment ->
            val span = createSpan(context, segment, fontDp, color)
            if (span == null) {
                builder.append(segment.latex)
            } else {
                val start = builder.length
                builder.append(segment.raw.replace('\n', ' ').replace('\r', ' '))
                builder.setSpan(span, start, builder.length, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
        }
        return builder
    }

    /**
     * 逐段拼文本：普通文本立即追加；公式交给 [onMath] 决定怎么写。
     * 独立公式前后各占一行，末尾不补空行。
     */
    private inline fun appendSegments(
        context: Context,
        segments: List<LatexSegment>,
        builder: SpannableStringBuilder,
        onMath: (LatexSegment.Math) -> Unit
    ) {
        segments.forEachIndexed { index, segment ->
            when (segment) {
                is LatexSegment.PlainText -> builder.append(
                    InlineMarkdown.render(context, segment.text)
                )

                is LatexSegment.Math -> {
                    if (segment.display && builder.isNotEmpty() && builder.last() != '\n') {
                        builder.append('\n')
                    }
                    onMath(segment)
                    val next = segments.getOrNull(index + 1)
                    val nextStartsNewline =
                        next is LatexSegment.PlainText && next.text.startsWith('\n')
                    if (segment.display && next != null && !nextStartsNewline) {
                        builder.append('\n')
                    }
                }
            }
        }
    }

    private suspend fun createSpan(
        context: Context,
        segment: LatexSegment.Math,
        fontDp: Float,
        color: Int
    ): RaTeXSpan? {
        return try {
            RaTeXSpan.create(context, segment.latex, fontDp, color, segment.display)
        } catch (_: RaTeXException) {
            null
        } catch (_: LinkageError) {
            null
        } catch (_: Exception) {
            null
        }
    }

    private fun dp(context: Context, value: Float): Float =
        value * context.resources.displayMetrics.density
}
