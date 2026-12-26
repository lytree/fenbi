package com.lytree.qbank.ui.exam

import com.lytree.qbank.ui.*

import android.view.View
import android.view.ViewGroup
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.lytree.qbank.R
import com.lytree.qbank.databinding.ActivityAnswerCardBinding

/** Same answer-card layout, cached in the owner activity rather than starting another activity. */
internal class InlineAnswerCard(
    private val activity: AppCompatActivity,
    private val onDismiss: () -> Unit = {},
) {
    private val parent = activity.findViewById<ViewGroup>(android.R.id.content)
    private val binding = ActivityAnswerCardBinding.inflate(activity.layoutInflater, parent, false)
    private val adapter = CardAdapter()
    private val manager = binding.configureCardGrid(adapter, false)
    private val previousAccessibility = LinkedHashMap<View, Int>()
    private var previousFocus: View? = null
    private var showing = false
    val isShowing: Boolean get() = showing

    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() = close()
    }

    init {
        binding.root.visibility = View.GONE
        binding.root.elevation = 100 * activity.resources.displayMetrics.density
        parent.addView(binding.root, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        binding.root.setOnClickListener { close() }
        binding.sheet.setOnClickListener { }
        binding.btnClose.setOnClickListener { close() }
        binding.root.isFocusableInTouchMode = true
        activity.onBackPressedDispatcher.addCallback(activity, back)
        ViewCompat.setOnApplyWindowInsetsListener(binding.sheet) { v, insets ->
            val bottom = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
            if (v.paddingBottom != bottom) v.setPadding(v.paddingLeft, v.paddingTop, v.paddingRight, bottom)
            insets
        }
    }

    fun show(
        states: List<Int>, marked: Set<Int>, favorites: Set<Int>, groups: List<String>,
        current: Int, night: Boolean, numbers: IntArray? = null, answeredCount: Int? = null,
        onJump: (Int) -> Unit, onSubmit: (() -> Unit)? = null,
    ) {
        if (showing) return
        val partial = states.count { it == R.string.card_partial }
        val answered = answeredCount ?: states.count { it != R.string.card_blank }
        binding.cardStats.text = cardStats(states.size, answered, marked.size, partial)
        adapter.night = night
        applyColors(night)
        adapter.submit(states.indices.toList(), states, numbers, marked, favorites, groups, current)
        adapter.onClick = { position -> close(); onJump(position) }
        binding.btnSubmit.visibility = if (onSubmit == null) View.GONE else View.VISIBLE
        binding.btnSubmit.setOnClickListener { close(); onSubmit?.invoke() }
        manager.scrollToPositionWithOffset(adapter.currentRow().coerceAtLeast(0), 0)
        previousFocus = activity.currentFocus
        previousAccessibility.clear()
        for (i in 0 until parent.childCount) {
            val child = parent.getChildAt(i)
            if (child !== binding.root) {
                previousAccessibility[child] = child.importantForAccessibility
                child.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            }
        }
        showing = true
        back.isEnabled = true
        binding.root.visibility = View.VISIBLE
        binding.root.bringToFront()
        binding.root.requestFocus()
        ViewCompat.requestApplyInsets(binding.root)
        // Show controls on the first frame; do not wait for a full-screen slide-in.
        binding.sheet.animate().cancel()
        binding.sheet.translationY = 12 * activity.resources.displayMetrics.density
        binding.sheet.animate().translationY(0f).setDuration(100L).start()
    }

    fun close() {
        if (!showing) return
        showing = false
        back.isEnabled = false
        binding.sheet.animate().cancel()
        binding.sheet.translationY = 0f
        binding.root.visibility = View.GONE
        previousAccessibility.forEach { (view, value) -> view.importantForAccessibility = value }
        previousAccessibility.clear()
        previousFocus?.requestFocus()
        previousFocus = null
        onDismiss()
    }

    private fun applyColors(night: Boolean) {
        val c = activity
        binding.sheet.setBackgroundResource(if (night) R.drawable.bg_fb_sheet_night else R.drawable.bg_fb_sheet)
        binding.header.setBackgroundColor(c.getColor(if (night) R.color.fb_night_card else R.color.fb_card_bg))
        binding.tvCardTitle.setTextColor(c.getColor(if (night) R.color.fb_night_text else R.color.fb_text_title))
        binding.btnClose.setColorFilter(c.getColor(if (night) R.color.fb_night_icon else R.color.fb_icon))
        binding.cardStats.setTextColor(c.getColor(if (night) R.color.fb_night_text_body else R.color.fb_text_secondary))
        binding.list.setBackgroundColor(c.getColor(if (night) R.color.fb_night_card else R.color.fb_card_bg))
        binding.btnSubmit.backgroundTintList = null
        binding.btnSubmit.setBackgroundResource(if (night) R.drawable.bg_fb_submit_wide_night else R.drawable.bg_fb_submit_wide)
        if (!night) binding.btnSubmit.backgroundTintList = android.content.res.ColorStateList.valueOf(c.getColor(R.color.fb_primary_solid))
        binding.btnSubmit.setTextColor(c.getColor(if (night) R.color.fb_night_text_on_primary else R.color.fb_text_on_primary))
    }
}