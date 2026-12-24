package com.lytree.qbank.ui.widget

import android.content.Context
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.widget.HorizontalScrollView
import kotlin.math.abs

/** A single answer row can overflow horizontally without triggering the question pager. */
class AnswerRowScrollView @JvmOverloads constructor(
    context: Context, attrs: AttributeSet? = null
) : HorizontalScrollView(context, attrs) {
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var startX = 0f
    private var startY = 0f
    private var ownsGesture = false

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                startX = event.x
                startY = event.y
                ownsGesture = canScrollHorizontally(-1) || canScrollHorizontally(1)
                if (ownsGesture) parent.requestDisallowInterceptTouchEvent(true)
            }
            MotionEvent.ACTION_MOVE -> if (ownsGesture) {
                val dx = abs(event.x - startX)
                val dy = abs(event.y - startY)
                if (dy > slop && dy > dx) {
                    ownsGesture = false
                    parent.requestDisallowInterceptTouchEvent(false)
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                if (ownsGesture) parent.requestDisallowInterceptTouchEvent(false)
                ownsGesture = false
            }
        }
        return super.dispatchTouchEvent(event)
    }
}
