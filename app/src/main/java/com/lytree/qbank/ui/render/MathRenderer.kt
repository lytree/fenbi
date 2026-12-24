package com.lytree.qbank.ui.render

import com.lytree.qbank.ui.*

import android.content.Context
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Handler
import android.os.Looper
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import androidx.appcompat.widget.AppCompatTextView
import androidx.core.content.ContextCompat
import com.lytree.qbank.R
import com.lytree.qbank.data.formula.FormulaKey
import com.lytree.qbank.data.formula.FormulaRepository
import com.lytree.qbank.data.formula.FormulaRequest
import com.lytree.qbank.data.formula.FormulaStore
import io.ratex.RaTeXException
import io.ratex.RaTeXSpan
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 数学公式的原生渲染入口（不使用 WebView）。
 *
 * 三级回退（docs/25 §7）：
 * 1. 服务端 RaTeX 生成的 SVG（本地已缓存 / 联网拉到）→ [SvgFormulaSpan]
 * 2. 本地 RaTeX 原生排版 → [RaTeXSpan]
 * 3. 原始 LaTeX 文本
 *
 * `LatexSegmenter` 只负责找公式边界；公式体交给上面三级实现。
 * 公式宽于容器时按比例缩小，避免横向溢出。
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

    /** 一批公式就绪后合并重排的等待窗口（ms），避免一屏 20 个公式触发 20 次 setText。 */
    private const val RERENDER_DELAY_MS = 60L

    private class RichText(
        val text: SpannableStringBuilder,
        val pending: List<FormulaRequest>,
    )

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
        textColorRes: Int? = null,
        bold: Boolean = false,
        monospace: Boolean = false,
        gravity: Int? = null,
        selectable: Boolean = false,
    ): View {
        val color = ContextCompat.getColor(
            context,
            textColorRes ?: if (night) R.color.fb_night_text_body else R.color.fb_text_body
        )
        // RaTeX 的字体尺寸单位是 dp：sp × 系统字体缩放，与 Compose 版换算一致
        val fontDp = fontSp * context.resources.configuration.fontScale
        // SVG 走 TextView 的 sp → px，与 setTextSize 用同一套换算
        val fontPx = TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_SP,
            fontSp,
            context.resources.displayMetrics
        )
        val theme = FormulaKey.themeFor(night)
        val segments = LatexSegmenter.split(text)
        val hasMath = segments.any { it is LatexSegment.Math }

        // 宽高在 addView 之后才确定，因此等 onSizeChanged 拿到可用宽度再排版
        val view = object : AppCompatTextView(context) {
            private var renderJob: Job? = null
            private var renderGeneration = 0
            private var renderedWidth = -1
            private var rerenderScheduled = false

            private fun currentAvailableWidth(): Int =
                (width - compoundPaddingLeft - compoundPaddingRight).coerceAtLeast(0)

            fun renderForWidth(availableWidthPx: Int, force: Boolean = false) {
                if (!hasMath || availableWidthPx <= 0) return
                if (!force && availableWidthPx == renderedWidth) return
                renderGeneration++
                val generation = renderGeneration
                renderJob?.cancel()
                renderJob = renderScope.launch {
                    val rich = buildRichText(
                        context = getContext(),
                        segments = segments,
                        baseFontDp = fontDp,
                        baseFontPx = fontPx,
                        color = color,
                        theme = theme,
                        availableWidthPx = availableWidthPx
                    )
                    if (generation != renderGeneration) return@launch
                    // 渲染期间宽度又变了：放弃这次结果，等新的 onSizeChanged
                    if (currentAvailableWidth() != availableWidthPx) return@launch
                    // 已被移出界面（列表复用 / 切题 / Activity 销毁）：不再回填，避免给
                    // 一棵已经不在屏幕上的视图做排版；重新挂上来时 onAttachedToWindow 会补一次。
                    if (!isAttachedToWindow) return@launch
                    setText(rich.text)
                    renderedWidth = availableWidthPx
                    if (rich.pending.isNotEmpty()) {
                        awaitFormulaThenRerender(rich.pending)
                    }
                }
            }

            /** 等待缺失公式就绪；一批内多个公式只触发一次重排。 */
            private fun awaitFormulaThenRerender(pending: List<FormulaRequest>) {
                val appContext = getContext().applicationContext
                pending.forEach { request ->
                    FormulaRepository.await(appContext, request) {
                        mainHandler.post { scheduleRerender() }
                    }
                }
                FormulaRepository.prefetch(appContext, pending)
            }

            private fun scheduleRerender() {
                if (rerenderScheduled) return
                rerenderScheduled = true
                mainHandler.postDelayed({
                    rerenderScheduled = false
                    val available = currentAvailableWidth()
                    if (available > 0) {
                        renderedWidth = -1
                        renderForWidth(available, force = true)
                    }
                }, RERENDER_DELAY_MS)
            }

            override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
                super.onSizeChanged(w, h, oldw, oldh)
                if (!hasMath || w <= 0) return
                val available = (w - compoundPaddingLeft - compoundPaddingRight).coerceAtLeast(0)
                if (available <= 0 || available == renderedWidth) return
                mainHandler.post { renderForWidth(available) }
            }

            /**
             * 重新挂到界面上（列表滚回来、切回前台）时补一次排版。
             *
             * 已经排过且宽度没变的会被 [renderForWidth] 的 `available == renderedWidth` 提前返回，
             * 所以这里不会重复 setText；只有「离开时还没排完」的情况才真正干活。
             */
            override fun onAttachedToWindow() {
                super.onAttachedToWindow()
                if (!hasMath || renderedWidth >= 0) return
                mainHandler.post { renderForWidth(currentAvailableWidth()) }
            }
        }

        view.text = buildPlainText(context, segments)
        view.setTextColor(color)
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, fontSp)
        view.setLineSpacing(dp(context, lineSpacingDp), 1f)
        if (bold) view.setTypeface(view.typeface, Typeface.BOLD)
        if (monospace) view.typeface = Typeface.MONOSPACE
        if (gravity != null) view.gravity = gravity
        if (selectable) view.setTextIsSelectable(true)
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

    /**
     * 正式排版：逐段决定用 SVG 还是本地 RaTeX。
     *
     * 先一次性把本段所有公式的缓存查出来（IO 线程），避免每个公式切一次线程；
     * 没有 SVG 的公式仍用 RaTeX 显示，同时记入 `pending`，就绪后触发整段重排。
     */
    private suspend fun buildRichText(
        context: Context,
        segments: List<LatexSegment>,
        baseFontDp: Float,
        baseFontPx: Float,
        color: Int,
        theme: String,
        availableWidthPx: Int
    ): RichText {
        val mathSegments = segments.filterIsInstance<LatexSegment.Math>()
        val cachedList: List<FormulaStore.CachedSvg?> = if (mathSegments.isEmpty()) {
            emptyList()
        } else {
            withContext(Dispatchers.IO) {
                mathSegments.map { segment ->
                    FormulaRepository.cached(
                        context,
                        FormulaRequest(segment.latex, segment.display, theme)
                    )
                }
            }
        }

        val builder = SpannableStringBuilder()
        val pending = ArrayList<FormulaRequest>()
        var mathIndex = 0
        segments.forEachIndexed { index, segment ->
            when (segment) {
                is LatexSegment.PlainText -> builder.append(
                    InlineMarkdown.render(context, segment.text)
                )

                is LatexSegment.Math -> {
                    if (segment.display && builder.isNotEmpty() && builder.last() != '\n') {
                        builder.append('\n')
                    }
                    val request = FormulaRequest(segment.latex, segment.display, theme)
                    val cached = cachedList.getOrNull(mathIndex)
                    mathIndex++

                    val svgSpan = cached?.let {
                        SvgFormulaSpan.create(it, baseFontPx, availableWidthPx)
                    }
                    if (svgSpan != null) {
                        appendRendered(builder, segment, svgSpan)
                    } else {
                        pending.add(request)
                        val latexSpan =
                            createFittedSpan(context, segment, baseFontDp, color, availableWidthPx)
                        if (latexSpan == null) {
                            builder.append(segment.latex)
                        } else {
                            appendRendered(builder, segment, latexSpan)
                        }
                    }

                    val next = segments.getOrNull(index + 1)
                    val nextStartsNewline =
                        next is LatexSegment.PlainText && next.text.startsWith('\n')
                    if (segment.display && next != null && !nextStartsNewline) {
                        builder.append('\n')
                    }
                }
            }
        }
        return RichText(builder, pending)
    }

    /** 公式占位文本必须非空且单行，Span 才能稳定附着。 */
    private fun appendRendered(
        builder: SpannableStringBuilder,
        segment: LatexSegment.Math,
        span: Any
    ) {
        val text = segment.raw.replace('\n', ' ').replace('\r', ' ')
        val start = builder.length
        builder.append(text)
        builder.setSpan(span, start, builder.length, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
    }

    /**
     * 创建 RaTeX 公式 Span；若公式宽于容器，按比例缩小字号后重建，最多重试两次。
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
