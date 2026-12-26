package com.lytree.qbank.ui.layout

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.os.Build
import android.provider.Settings
import android.view.View
import android.view.animation.DecelerateInterpolator
import androidx.core.view.doOnPreDraw

/** The gesture pager already slides natively; only explicit, non-smooth question jumps use this effect. */
internal class QuestionSwitchMotion(private val invalidateInk: () -> Unit) {
    private var generation = 0
    private var active: View? = null
    private var anim: ValueAnimator? = null

    /** Navigation and recycled/detached targets never inherit a stale translation or opacity. */
    fun cancel() {
        generation++
        anim?.cancel()
        reset()
    }

    private val detach = object : View.OnAttachStateChangeListener {
        override fun onViewAttachedToWindow(v: View) = Unit
        override fun onViewDetachedFromWindow(v: View) {
            if (v === active) cancel()
        }
    }

    private fun reset() {
        val view = active
        active = null
        anim = null
        if (view != null) {
            view.removeOnAttachStateChangeListener(detach)
            view.translationX = 0f
            view.alpha = 1f
            invalidateInk()
        }
    }

    /** Wait for the destination card/pane, after RecyclerView has laid out the requested index. */
    fun afterLayout(host: View, from: Int, to: Int, stillCurrent: () -> Boolean, target: () -> View?) {
        cancel()
        if (direction(from, to) == 0 || !enabled(host.context)) return
        val token = generation
        fun attempt(left: Int) {
            host.doOnPreDraw {
                if (token != generation || !stillCurrent() || !host.isShown) return@doOnPreDraw
                val view = target()
                if (view != null && view.isLaidOut && view.width > 0 && view.height > 0 && view.isShown) {
                    play(view, from, to)
                } else if (left > 0) {
                    attempt(left - 1)
                }
            }
            host.postInvalidateOnAnimation()
        }
        attempt(6)
    }

    /** The split controller already waits for the card to be laid out before invoking this. */
    fun play(view: View, from: Int, to: Int) {
        cancel()
        val sign = direction(from, to)
        if (sign == 0 || !enabled(view.context) || !view.isShown || !view.isAttachedToWindow) return
        val distance = sign * DISTANCE_DP * view.resources.displayMetrics.density
        active = view
        view.addOnAttachStateChangeListener(detach)
        view.translationX = distance
        view.alpha = INITIAL_ALPHA
        invalidateInk()
        val animator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = DURATION_MS
            interpolator = DecelerateInterpolator(2f)
            addUpdateListener {
                if (active !== view) return@addUpdateListener
                val fraction = it.animatedValue as Float
                view.translationX = distance * (1f - fraction)
                view.alpha = INITIAL_ALPHA + (1f - INITIAL_ALPHA) * fraction
                invalidateInk()
            }
            addListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: Animator) {
                    if (anim === animation) reset()
                }
            })
        }
        anim = animator
        animator.start()
    }

    companion object {
        const val DURATION_MS = 200L
        const val DISTANCE_DP = 12f
        const val INITIAL_ALPHA = .65f

        /** Higher question indices enter from the right; previous questions enter from the left. */
        fun direction(from: Int, to: Int): Int = if (from < 0 || to < 0) 0 else to.compareTo(from)

        private fun enabled(context: Context): Boolean =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ValueAnimator.areAnimatorsEnabled()
            else Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f
    }
}