package com.lytree.qbank.ui

import android.content.Context
import android.graphics.Paint
import android.os.Handler
import android.os.Looper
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
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * 数学公式的原生渲染入口（不使用 WebView）。
 *
 * 公式排版**完全由 RaTeX 负责**：`LatexSegmenter` 只负责找出公式边界，
 * 公式体交给 [RaTeXSpan] 在 TextView 里直接排版，分式、根号、上下标、矩阵都由原生库绘制。
 * 公式宽于容器时按比例缩小字号，避免横向溢出；RaTeX 不可用或语法出错时按原始 LaTeX 显示。
 */
object MathRenderer {

    /**
     * 公式排版用的全局作用域：只做「创建 Span + 回填 TextView」，
     * 任务短且互相独立，不持有 Activity。
     */
    private val renderScope by lazy {
        CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    }

    /** 尺寸变化后等一帧再排版，避免在 layout 过程中 setText 触发二次布局告警 */
    private val mainHandler by lazy { Handler(Looper.getMainLooper()) }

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

        // 宽高在 addView 之后才确定，因此等 onSizeChanged 拿到可用宽度再排版
        val view = object : TextView(context) {
            private var renderJob: Job? = null
            private var renderGeneration = 0
            private var renderedWidth = -1

            fun renderForWidth(availableWidthPx: Int) {
                if (!hasMath || availableWidthPx <= 0 || availableWidthPx == renderedWidth) return
                renderGeneration++
                val generation = renderGeneration
                renderJob?.cancel()
                renderJob = renderScope.launch {
                    val rich = buildRichText(
                        context = getContext(),
                        segments = segments,
                        baseFontDp = fontDp,
                        color = color,
                        availableWidthPx = availableWidthPx
                    )
                    if (generation != renderGeneration) return@launch
                    // 渲染期间宽度又变了：放弃这次结果，等新的 onSizeChanged
                    val currentWidth =
                        (width - compoundPaddingLeft - compoundPaddingRight).coerceAtLeast(0)
                    if (currentWidth != availableWidthPx) return@launch
                    setText(rich)
                    renderedWidth = availableWidthPx
                }
            }

            override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
                super.onSizeChanged(w, h, oldw, oldh)
                if (!hasMath || w <= 0) return
                val available = (w - compoundPaddingLeft - compoundPaddingRight).coerceAtLeast(0)
                if (available <= 0 || available == renderedWidth) return
                mainHandler.post { renderForWidth(available) }
            }
        }

        view.text = buildPlainText(context, segments)
        view.setTextColor(color)
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, fontSp)
        view.setLineSpacing(dp(context, lineSpacingDp), 1f)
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
        baseFontDp: Float,
        color: Int,
        availableWidthPx: Int
    ): SpannableStringBuilder {
        val builder = SpannableStringBuilder()
        appendSegments(context, segments, builder) { segment ->
            val span = createFittedSpan(context, segment, baseFontDp, color, availableWidthPx)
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
     * 创建公式 Span；若公式宽于容器，按比例缩小字号后重建，最多重试两次。
     *
     * 与 shiroha-quiz 的 RaTeX 实现一致：`getSize` 返回公式实际像素宽度，
     * 新字号 = 原字号 × 可用宽度 / 公式宽度 × 0.98（留一点安全边距）。
     */
    private suspend fun createFittedSpan(
        context: Context,
        segment: LatexSegment.Math,
        baseFontDp: Float,
        color: Int,
        availableWidthPx: Int
    ): RaTeXSpan? {
        var fontDp = baseFontDp
        var span = createSpan(context, segment, fontDp, color) ?: return null
        if (availableWidthPx <= 0) return span

        repeat(2) {
            val spanWidth = measureSpan(span, segment)
            if (spanWidth <= 0 || spanWidth <= availableWidthPx) return span
            fontDp = fitFontDp(fontDp, spanWidth, availableWidthPx)
            span = createSpan(context, segment, fontDp, color) ?: return null
        }
        return span
    }

    /** 按比例计算缩放后的字号；已经放得下时原样返回。 */
    internal fun fitFontDp(
        baseFontDp: Float,
        spanWidthPx: Int,
        availableWidthPx: Int
    ): Float {
        if (baseFontDp <= 0f || spanWidthPx <= 0 || availableWidthPx <= 0 ||
            spanWidthPx <= availableWidthPx
        ) {
            return baseFontDp
        }
        return baseFontDp * availableWidthPx / spanWidthPx * 0.98f
    }

    private fun measureSpan(span: RaTeXSpan, segment: LatexSegment.Math): Int {
        return runCatching {
            span.getSize(Paint(), segment.raw, 0, segment.raw.length, null)
        }.getOrDefault(0)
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
