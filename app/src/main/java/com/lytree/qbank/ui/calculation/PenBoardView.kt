package com.lytree.qbank.ui.calculation

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.View
import androidx.core.content.ContextCompat
import com.lytree.qbank.R

/**
 * 题面手写标注层：盖在题面卡片上收集笔迹，换题时由调用方 [clear] 清空。
 *
 * 只用于打草稿 / 批注，不参与判题，笔迹不落库也不导出。
 */
class PenBoardView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0
) : View(context, attrs, defStyleAttr) {

    private val strokes = mutableListOf<Path>()
    private var current: Path? = null
    private var activePointer = MotionEvent.INVALID_POINTER_ID

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 2.5f * resources.displayMetrics.density
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        color = ContextCompat.getColor(context, R.color.fb_primary)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        strokes.forEach { canvas.drawPath(it, paint) }
        current?.let { canvas.drawPath(it, paint) }
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                parent?.requestDisallowInterceptTouchEvent(true)
                activePointer = event.getPointerId(0)
                current = Path().apply { moveTo(event.x, event.y) }
                invalidate()
            }

            MotionEvent.ACTION_MOVE -> {
                val index = event.findPointerIndex(activePointer)
                if (index < 0) return true
                current?.lineTo(event.getX(index), event.getY(index))
                invalidate()
            }

            MotionEvent.ACTION_POINTER_UP -> {
                if (event.getPointerId(event.actionIndex) == activePointer) {
                    current?.let { strokes.add(it) }
                    current = null
                    activePointer = MotionEvent.INVALID_POINTER_ID
                }
                invalidate()
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                current?.let { strokes.add(it) }
                current = null
                activePointer = MotionEvent.INVALID_POINTER_ID
                parent?.requestDisallowInterceptTouchEvent(false)
                invalidate()
            }

            else -> return super.onTouchEvent(event)
        }
        return true
    }

    /** 清空当前题面的全部笔迹 */
    fun clear() {
        strokes.clear()
        current = null
        invalidate()
    }
}
