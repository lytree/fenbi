package com.lytree.qbank.ui.exam

import com.lytree.qbank.ui.*
import com.lytree.qbank.ui.annotation.InkOverlay

import android.content.res.Configuration
import android.view.View
import android.widget.LinearLayout
import android.widget.Space
import androidx.core.view.isVisible
import com.lytree.qbank.R
import com.lytree.qbank.databinding.ActivityExamBinding

internal fun ActivityExamBinding.renderPracticeHeader(
    multi: Boolean,
    oneQuestion: Boolean,
    split: Boolean,
    recite: Boolean
) {
    val inlineTitle = multi && root.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
    tvExamTitle.isVisible = inlineTitle && !split
    examInfo.isVisible = !inlineTitle && !split
    btnSubmitTop.isVisible = multi && !recite
    btnMarkTop.isVisible = oneQuestion && !recite
    btnFavoriteTop.isVisible = oneQuestion && !recite
    btnExamInk.isVisible = oneQuestion
}

internal fun ActivityExamBinding.configurePracticeInk() {
    inkBar.configurePracticeTools(inkOverlay)
}

internal fun com.lytree.qbank.databinding.ViewFbInkBarBinding.configurePracticeTools(inkOverlay: InkOverlay) {
    val inkBar = this
    inkOverlay.practiceShade = true
    inkBar.root.setBackgroundResource(R.color.practice_ink_bar)
    val density = root.resources.displayMetrics.density
    val pad = (6 * density).toInt()
    with(inkBar) {
        val actions = listOf(btnInkClose, btnInkPen, btnInkEraser, btnInkUndo, btnInkRedo, btnInkClear)
        // Keep both edge actions away from underlying navigation; preserve 48dp hit targets.
        actions.forEachIndexed { index, button ->
            button.setPadding(0, pad, 0, pad)
            button.layoutParams = LinearLayout.LayoutParams((48 * density).toInt(), -1)
            if (index > 0) {
                inkBarContent.addView(Space(button.context), inkBarContent.indexOfChild(button),
                    LinearLayout.LayoutParams(0, 1, 1f))
            }
        }
    }
    // Responsive horizontal safe area: 64dp on wide tablets; keep the six 48dp
    // actions available on phones, with horizontal scrolling on very narrow windows.
    fun applySafeInsets(widthPx: Int) {
        val available = (widthPx / density - 6 * 48).toInt() / 2
        val inset = (available.coerceIn(8, 64) * density).toInt()
        val content = inkBar.inkBarContent
        if (content.paddingStart != inset || content.paddingEnd != inset) {
            content.setPaddingRelative(inset, content.paddingTop, inset, content.paddingBottom)
        }
    }
    inkBar.root.isClickable = true // empty parts of the overlay must consume taps too
    applySafeInsets((root.resources.configuration.screenWidthDp * density).toInt())
    inkBar.root.addOnLayoutChangeListener { _, left, _, right, _, _, _, _, _ ->
        applySafeInsets(right - left)
    }
    inkBar.btnInkClose.setImageResource(R.drawable.ic_fb_close)
    inkBar.btnInkClose.contentDescription = root.resources.getString(R.string.action_close_ink)
    inkBar.btnInkShade.visibility = View.GONE
}
