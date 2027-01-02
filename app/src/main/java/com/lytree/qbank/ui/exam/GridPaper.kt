package com.lytree.qbank.ui.exam

import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import com.lytree.qbank.data.model.ResponseSpec
import kotlin.math.ceil
import kotlin.math.max

/** 作文格纸的版面计算（与 Web `gridPaper.ts` 同口径）：全角 1 格、ASCII 半格、组合符号 0 格。 */
object GridPaper {
    const val INDENT = "\u3000\u3000"

    data class Layout(val lines: Int, val usedCells: Double, val lastLineCells: Double)

    fun normalizeCols(cols: Int): Int = ResponseSpec.normalizeGridCols(cols)

    fun cellWidth(codePoint: Int): Double {
        if (codePoint in 0x0300..0x036F || codePoint in 0x200B..0x200F ||
            codePoint in 0x202A..0x202E || codePoint in 0x2060..0x206F ||
            codePoint in 0xFE00..0xFE0F
        ) return 0.0
        val fullWidth = codePoint in 0x1100..0x115F || codePoint in 0x2E80..0xA4CF ||
            codePoint in 0xAC00..0xD7A3 || codePoint in 0xF900..0xFAFF ||
            codePoint in 0xFE30..0xFE4F || codePoint in 0xFF00..0xFF60 ||
            codePoint in 0xFFE0..0xFFE6
        if (fullWidth) return 1.0
        if (codePoint == 0x20 || codePoint in 0x21..0x7E) return 0.5
        return 1.0
    }

    fun layout(text: String, cols: Int = ResponseSpec.GRID_COLS_DEFAULT): Layout {
        val width = normalizeCols(cols)
        if (text.isEmpty()) return Layout(0, 0.0, 0.0)
        var lines = 0
        var usedCells = 0.0
        var lastLineCells = 0.0
        for (hardLine in text.split('\n')) {
            var cells = 0.0
            var i = 0
            while (i < hardLine.length) {
                val cp = hardLine.codePointAt(i)
                cells += cellWidth(cp)
                i += Character.charCount(cp)
            }
            usedCells += cells
            lines += max(1, ceil(cells / width).toInt())
            lastLineCells = cells
        }
        return Layout(lines, usedCells, lastLineCells)
    }

    /** 在当前行行首插入两格全角缩进；该行已缩进时保持不变。返回 (新文本, 新光标)。 */
    fun insertParagraphIndent(text: String, caret: Int): Pair<String, Int> {
        val pos = caret.coerceIn(0, text.length)
        val lineStart = text.lastIndexOf('\n', max(pos - 1, 0)).let {
            if (it < 0) 0 else it + 1
        }
        val nextBreak = text.indexOf('\n', pos)
        val lineEnd = if (nextBreak < 0) text.length else nextBreak
        val line = text.substring(lineStart, lineEnd)
        if (line.startsWith(INDENT)) return text to pos
        val next = text.substring(0, lineStart) + INDENT + text.substring(lineStart)
        return next to (pos + INDENT.length)
    }
}

/** 作文格纸背景：按每行 `cols` 格与行高绘制淡色格线。 */
class GridPaperDrawable(
    cols: Int,
    private var rowHeight: Int,
    private val lineColor: Int,
    private val fillColor: Int
) : Drawable() {
    var cols: Int = GridPaper.normalizeCols(cols)
        set(value) {
            field = GridPaper.normalizeCols(value)
            invalidateSelf()
        }

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1f
    }

    fun updateRowHeight(height: Int) {
        if (height > 0 && height != rowHeight) {
            rowHeight = height
            invalidateSelf()
        }
    }

    override fun draw(canvas: Canvas) {
        val b = bounds
        if (b.isEmpty) return
        canvas.drawColor(fillColor)
        paint.color = lineColor
        val cell = b.width().toFloat() / cols.coerceAtLeast(1)
        for (i in 0..cols) {
            val x = b.left + i * cell
            canvas.drawLine(x, b.top.toFloat(), x, b.bottom.toFloat(), paint)
        }
        if (rowHeight > 0) {
            var y = b.top.toFloat() + rowHeight
            while (y < b.bottom) {
                canvas.drawLine(b.left.toFloat(), y, b.right.toFloat(), y, paint)
                y += rowHeight
            }
        }
    }

    override fun setAlpha(alpha: Int) {
        paint.alpha = alpha
        invalidateSelf()
    }

    override fun setColorFilter(colorFilter: ColorFilter?) {
        paint.colorFilter = colorFilter
        invalidateSelf()
    }

    @Deprecated("Deprecated in Java")
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
}
