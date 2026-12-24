package com.lytree.qbank.ui.lesson

import com.lytree.qbank.ui.*

import android.content.Context
import android.util.AttributeSet
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.view.MotionEvent
import android.view.View
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.hypot

/** 讲解步骤的独立笔迹层：每页一份，支持手指/触控笔、整笔橡皮、撤销和清除。 */
class LessonInkPadView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0
) : View(context, attrs, defStyleAttr) {
    private data class Stroke(
        val color: Int,
        val highlighter: Boolean = false,
        val points: MutableList<FloatArray> = mutableListOf(),
        var sourceWidth: Int = 0,
        var sourceHeight: Int = 0
    )

    private val strokes = mutableListOf<Stroke>()
    private val redoStrokes = mutableListOf<Stroke>()
    private var current: Stroke? = null
    private var eraser = false
    private var highlighter = false
    private var penColor = Color.rgb(220, 55, 55)
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        strokeWidth = resources.displayMetrics.density * 3f
    }
    var editMode = false
        set(value) {
            field = value
            setBackgroundColor(if (value) 0x14000000 else Color.TRANSPARENT)
            invalidate()
        }
    var onChanged: (() -> Unit)? = null
    var inkVisible = true
        set(value) {
            field = value
            invalidate()
        }

    init {
        isClickable = false
        contentDescription = "当前步骤手写批注"
    }

    fun setEraser(value: Boolean) {
        eraser = value
    }

    fun setHighlighter(value: Boolean) {
        highlighter = value
        if (value) eraser = false
    }

    fun undo() {
        if (strokes.isNotEmpty()) {
            redoStrokes += strokes.removeAt(strokes.lastIndex)
            onChanged?.invoke()
            invalidate()
        }
    }

    fun redo() {
        if (redoStrokes.isNotEmpty()) {
            strokes += redoStrokes.removeAt(redoStrokes.lastIndex)
            onChanged?.invoke()
            invalidate()
        }
    }

    fun canUndo(): Boolean = strokes.isNotEmpty()
    fun canRedo(): Boolean = redoStrokes.isNotEmpty()

    fun clear() {
        if (strokes.isNotEmpty() || redoStrokes.isNotEmpty()) {
            redoStrokes.clear()
            strokes.clear()
            onChanged?.invoke()
            invalidate()
        }
    }

    fun hasStrokes(): Boolean = strokes.isNotEmpty()

    fun strokesJson(): String {
        val array = JSONArray()
        strokes.forEach { stroke ->
            scaleToCurrentSize(stroke)
            val s = JSONObject().put("color", stroke.color).put("highlighter", stroke.highlighter)
            val savedWidth = if (width > 0) width else stroke.sourceWidth
            val savedHeight = if (height > 0) height else stroke.sourceHeight
            if (savedWidth > 0 && savedHeight > 0) {
                s.put("w", savedWidth).put("h", savedHeight)
            }
            val points = JSONArray()
            stroke.points.forEach { p ->
                points.put(JSONArray().put(p[0]).put(p[1]))
            }
            s.put("points", points)
            array.put(s)
        }
        return array.toString()
    }

    fun load(json: String?) {
        strokes.clear()
        redoStrokes.clear()
        current = null
        if (!json.isNullOrBlank()) {
            runCatching {
                val array = JSONArray(json)
                for (i in 0 until array.length()) {
                    val s = array.optJSONObject(i) ?: continue
                    val pointsArray = s.optJSONArray("points") ?: continue
                    val points = mutableListOf<FloatArray>()
                    for (j in 0 until pointsArray.length()) {
                        val p = pointsArray.optJSONArray(j) ?: continue
                        if (p.length() >= 2) points += floatArrayOf(p.optDouble(0).toFloat(), p.optDouble(1).toFloat())
                    }
                    if (points.isNotEmpty()) {
                        val stroke = Stroke(
                            s.optInt("color", penColor), s.optBoolean("highlighter"), points,
                            s.optInt("w", 0), s.optInt("h", 0)
                        )
                        scaleToCurrentSize(stroke)
                        strokes += stroke
                    }
                }
            }
        }
        invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (w <= 0 || h <= 0) return
        var changed = false
        (strokes + redoStrokes).forEach { if (scaleToCurrentSize(it)) changed = true }
        if (changed) invalidate()
    }

    /**
     * 新笔迹记录绘制时的画布像素尺寸；旋转/分栏后按新画布等比缩放。
     * 旧版 JSON 没有 w/h，保持原像素坐标，避免误缩放历史批注。
     */
    private fun scaleToCurrentSize(stroke: Stroke): Boolean {
        if (width <= 0 || height <= 0 || stroke.sourceWidth <= 0 || stroke.sourceHeight <= 0) return false
        if (stroke.sourceWidth == width && stroke.sourceHeight == height) return false
        val sx = width.toFloat() / stroke.sourceWidth
        val sy = height.toFloat() / stroke.sourceHeight
        stroke.points.forEach { p ->
            p[0] = (p[0] * sx).coerceIn(0f, width.toFloat())
            p[1] = (p[1] * sy).coerceIn(0f, height.toFloat())
        }
        stroke.sourceWidth = width
        stroke.sourceHeight = height
        return true
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (!inkVisible) return
        strokes.forEach { stroke ->
            paint.color = stroke.color
            paint.alpha = if (stroke.highlighter) 70 else 255
            paint.strokeWidth = resources.displayMetrics.density *
                if (stroke.highlighter) 14f else 3f
            paint.style = Paint.Style.STROKE
            val path = Path()
            stroke.points.forEachIndexed { index, p ->
                if (index == 0) path.moveTo(p[0], p[1]) else path.lineTo(p[0], p[1])
            }
            if (stroke.points.size == 1) {
                canvas.drawCircle(stroke.points[0][0], stroke.points[0][1], paint.strokeWidth / 2, paint)
            } else {
                canvas.drawPath(path, paint)
            }
        }
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (!editMode) return false
        val x = event.x.coerceIn(0f, width.toFloat())
        val y = event.y.coerceIn(0f, height.toFloat())
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                if (eraser) {
                    eraseAt(x, y)
                    return true
                }
                current = Stroke(
                    if (highlighter) Color.rgb(255, 214, 64) else penColor,
                    highlighter,
                    mutableListOf(floatArrayOf(x, y)),
                    width, height
                )
                redoStrokes.clear()
                parent?.requestDisallowInterceptTouchEvent(true)
                invalidate()
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                if (eraser) {
                    eraseAt(x, y)
                } else {
                    current?.points?.add(floatArrayOf(x, y))
                    invalidate()
                }
                return true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                current?.let { if (it.points.isNotEmpty()) strokes += it }
                current = null
                parent?.requestDisallowInterceptTouchEvent(false)
                onChanged?.invoke()
                invalidate()
                return true
            }
        }
        return super.onTouchEvent(event)
    }

    private fun eraseAt(x: Float, y: Float) {
        val before = strokes.size
        strokes.removeAll { stroke ->
            stroke.points.any { hypot(it[0] - x, it[1] - y) < resources.displayMetrics.density * 22f }
        }
        if (strokes.size != before) {
            redoStrokes.clear()
            onChanged?.invoke()
            invalidate()
        }
    }
}
