package com.lytree.qbank.ui.render

import com.lytree.qbank.ui.*

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Picture
import android.text.style.LineHeightSpan
import android.text.style.ReplacementSpan
import com.caverock.androidsvg.SVG
import com.lytree.qbank.data.formula.FormulaStore
import java.io.ByteArrayInputStream
import kotlin.math.ceil
import kotlin.math.min

/**
 * 把服务端 RaTeX 生成的 SVG 画进 TextView（docs/25 §7 的第一步）。
 *
 * 用纯路径解码器 [SVG]，不执行脚本、不建 WebView；尺寸与基线**只来自服务端元数据**
 * （`widthEm/heightEm/depthEm`），不解析字形、不猜基线。
 *
 * 同一个 span 同时实现 [LineHeightSpan]，把行高撑到公式实际高度，
 * 避免大公式压到上一行或下一行。
 */
class SvgFormulaSpan private constructor(
    private val picture: Picture,
    private val style: Style,
) : ReplacementSpan(), LineHeightSpan {

    /** 实际绘制宽高（px），已按可用宽度等比缩放。 */
    data class Style(
        val widthPx: Float,
        val heightPx: Float,
        val depthPx: Float,
    )

    override fun getSize(
        paint: Paint,
        text: CharSequence?,
        start: Int,
        end: Int,
        fm: Paint.FontMetricsInt?,
    ): Int = ceil(style.widthPx).toInt().coerceAtLeast(1)

    override fun draw(
        canvas: Canvas,
        text: CharSequence?,
        start: Int,
        end: Int,
        x: Float,
        top: Int,
        y: Int,
        bottom: Int,
        paint: Paint,
    ) {
        if (picture.width <= 0 || picture.height <= 0) return
        val dstWidth = style.widthPx
        val dstHeight = style.heightPx
        // y 是基线；公式顶部 = 基线 - (总高 - 深度)
        val dstTop = y - (dstHeight - style.depthPx)
        canvas.save()
        canvas.translate(x, dstTop)
        canvas.scale(dstWidth / picture.width, dstHeight / picture.height)
        canvas.drawPicture(picture)
        canvas.restore()
    }

    override fun chooseHeight(
        text: CharSequence?,
        start: Int,
        end: Int,
        spanstartv: Int,
        lineHeight: Int,
        fm: Paint.FontMetricsInt,
    ) {
        val ascent = ceil(style.heightPx - style.depthPx).toInt().coerceAtLeast(0)
        val descent = ceil(style.depthPx).toInt().coerceAtLeast(0)
        if (fm.ascent > -ascent) fm.ascent = -ascent
        if (fm.descent < descent) fm.descent = descent
        if (fm.top > fm.ascent) fm.top = fm.ascent
        if (fm.bottom < fm.descent) fm.bottom = fm.descent
    }

    companion object {

        /**
         * 由缓存资源构建 span。
         *
         * @param fontPx 当前字号对应的像素值（sp × scaledDensity）
         * @param availableWidthPx 可用宽度；≤0 表示未知，不缩放
         * @return 解码失败返回 null，调用方回退到 RaTeX
         */
        fun create(
            cached: FormulaStore.CachedSvg,
            fontPx: Float,
            availableWidthPx: Int,
        ): SvgFormulaSpan? {
            val style = computeStyle(
                cached.widthEm,
                cached.heightEm,
                cached.depthEm,
                fontPx,
                availableWidthPx
            ) ?: return null
            val picture = SvgPictureCache.picture(cached) ?: return null
            return SvgFormulaSpan(picture, style)
        }

        /**
         * 纯计算：em 尺寸 → 像素尺寸，并按可用宽度等比缩小。
         *
         * 抽成独立函数是为了能在 JVM 单测里直接验证宽高与基线换算（不需要 Android 图形环境）。
         */
        internal fun computeStyle(
            widthEm: Float,
            heightEm: Float,
            depthEm: Float,
            fontPx: Float,
            availableWidthPx: Int,
        ): Style? {
            if (!fontPx.isFinite() || fontPx <= 0f) return null
            if (!widthEm.isFinite() || !heightEm.isFinite() || !depthEm.isFinite()) return null
            if (widthEm <= 0f || heightEm <= 0f || depthEm < 0f || depthEm > heightEm) return null
            var width = widthEm * fontPx
            var height = heightEm * fontPx
            var depth = depthEm * fontPx
            if (!width.isFinite() || !height.isFinite() || !depth.isFinite()) return null
            // 硬约束：绝不横向溢出。极窄容器里公式会很小，但溢出会破坏整段排版。
            if (availableWidthPx > 0 && width > availableWidthPx) {
                val scale = availableWidthPx.toFloat() / width
                width *= scale
                height *= scale
                depth *= scale
            }
            return Style(width, height, depth)
        }
    }
}

/**
 * 主线程共享的 Picture 缓存：绘制只发生在 UI 线程，避免重复解码同一公式。
 * 键是公式键，尺寸不影响 Picture——缩放由 canvas 完成。
 */
internal object SvgPictureCache {

    private const val MAX_ENTRIES = 64

    private val cache = object : LinkedHashMap<String, Picture>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Picture>?): Boolean =
            size > MAX_ENTRIES
    }

    @Synchronized
    fun picture(cached: FormulaStore.CachedSvg): Picture? {
        cache[cached.key]?.let { return it }
        val picture = runCatching {
            val svg = SVG.getFromInputStream(ByteArrayInputStream(cached.bytes))
            svg.renderToPicture()
        }.getOrNull() ?: return null
        if (picture.width <= 0 || picture.height <= 0) return null
        // SVG 自带尺寸只用于缩放比例；与元数据差一个数量级以上说明资源异常，宁可不显示。
        // 阈值放得很宽：不同 SVG 可能用 pt / viewBox 单位，正常的比例偏差不应导致回退。
        val expectedWidth = cached.widthEm * 40f
        if (expectedWidth > 0f) {
            val ratio = picture.width / expectedWidth
            if (ratio < 0.1f || ratio > 10f) return null
        }
        cache[cached.key] = picture
        return picture
    }

    @Synchronized
    fun clear() = cache.clear()

    @Synchronized
    fun trim() {
        val target = MAX_ENTRIES / 2
        val iterator = cache.entries.iterator()
        while (cache.size > target && iterator.hasNext()) {
            iterator.next()
            iterator.remove()
        }
    }
}
