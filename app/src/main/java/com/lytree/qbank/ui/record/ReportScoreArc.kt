package com.lytree.qbank.ui.record

import com.lytree.qbank.ui.*
import com.lytree.qbank.ui.exam.QuestionCardBinder

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.util.AttributeSet
import android.view.View
import com.lytree.qbank.R
import com.lytree.qbank.data.model.ExamRecord

/** Decorative semicircle from the practice report reference; values come only from the actual record. */
class ReportScoreArc @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var scoreText = "—"
    private var totalText = ""
    private var label = "得分"
    private var ratio = 0f
    fun bind(record: ExamRecord) {
        label = if (record.pendingCount > 0 || record.results.any { it.pendingReview }) "暂计得分" else "得分"
        scoreText = QuestionCardBinder.fmtScore(record.score)
        totalText = "/ " + QuestionCardBinder.fmtScore(record.fullScore)
        ratio = if (record.fullScore > 0) (record.score / record.fullScore).toFloat().coerceIn(0f, 1f) else 0f
        contentDescription = "$label $scoreText $totalText"
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        invalidate()
    }
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val scaled = resources.displayMetrics.scaledDensity
        setMeasuredDimension(resolveSize(MeasureSpec.getSize(widthMeasureSpec), widthMeasureSpec),
            resolveSize((142 * scaled).toInt(), heightMeasureSpec))
    }
    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val d = resources.displayMetrics.density
        val s = resources.displayMetrics.scaledDensity
        val center = width / 2f
        val radius = minOf(width * .41f, height * .78f, 132 * d)
        val cy = height * .86f
        val arc = RectF(center - radius, cy - radius, center + radius, cy + radius)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 7 * d
        paint.strokeCap = Paint.Cap.ROUND
        paint.color = context.getColor(R.color.fb_primary_bg)
        canvas.drawArc(arc, 180f, 180f, false, paint)
        paint.color = context.getColor(R.color.fb_primary)
        canvas.drawArc(arc, 180f, (180 * ratio), false, paint)
        paint.style = Paint.Style.FILL
        paint.textAlign = Paint.Align.CENTER
        paint.textSize = 13 * s
        paint.color = context.getColor(R.color.fb_text_meta)
        canvas.drawText(label, center, cy - 47 * s, paint)
        paint.color = context.getColor(R.color.fb_text_title)
        paint.typeface = android.graphics.Typeface.DEFAULT_BOLD
        paint.textSize = 29 * s
        canvas.drawText(scoreText, center, cy - 13 * s, paint)
        paint.typeface = android.graphics.Typeface.DEFAULT
        paint.textSize = 13 * s
        paint.color = context.getColor(R.color.fb_text_meta)
        canvas.drawText(totalText, center, cy + 6 * s, paint)
    }
}

/** Same predicate used by report "答错" and wrong-analysis navigation, never count missing/pending grades. */
internal fun reportWrongIndices(record: ExamRecord): List<Int> = record.results.indices.filter { i ->
    val result = record.results[i]
    !result.pending && !result.pendingReview && result.userAnswer.isNotBlank() && !result.correct
}
