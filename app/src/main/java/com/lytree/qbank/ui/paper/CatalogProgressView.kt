package com.lytree.qbank.ui.paper

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.util.AttributeSet
import android.widget.ProgressBar
import androidx.core.content.ContextCompat
import com.lytree.qbank.R

/** Five continuous arc segments visualise the real answered/total ratio; the adjacent text is authoritative. */
class CatalogProgressView @JvmOverloads constructor(
    context: Context, attrs: AttributeSet? = null, defStyleAttr: Int = android.R.attr.progressBarStyleHorizontal
) : ProgressBar(context, attrs, defStyleAttr) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val arc = RectF()
    private val trackColor get() = ContextCompat.getColor(context, R.color.fb_divider)
    private val fillColor get() = ContextCompat.getColor(context, R.color.fb_catalog_progress)

    override fun onDraw(canvas: Canvas) {
        if (width <= 0 || height <= 0) return
        val slot = width / SEGMENTS.toFloat()
        val diameter = minOf(slot * 0.74f, height * 0.8f)
        if (diameter <= 0f) return
        paint.strokeWidth = diameter * 0.26f
        val radius = (diameter - paint.strokeWidth) / 2f
        val y = height / 2f
        val ratio = if (max > 0) progress.toFloat() / max else 0f
        for (i in 0 until SEGMENTS) {
            val x = slot * (i + 0.5f)
            arc.set(x - radius, y - radius, x + radius, y + radius)
            paint.color = trackColor
            canvas.drawArc(arc, 0f, 300f, false, paint)
            val portion = (ratio * SEGMENTS - i).coerceIn(0f, 1f)
            if (portion > 0f) {
                paint.color = fillColor
                canvas.drawArc(arc, 0f, 300f * portion, false, paint)
            }
        }
    }

    companion object { const val SEGMENTS = 5 }
}
