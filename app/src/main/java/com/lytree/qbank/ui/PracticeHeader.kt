package com.lytree.qbank.ui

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
        // 额外宽度分给按钮之间的空隙，使两端图标靠近屏幕边缘。
        actions.forEachIndexed { index, button ->
            button.setPadding(0, pad, 0, pad)
            button.layoutParams = LinearLayout.LayoutParams((48 * density).toInt(), -1)
            if (index > 0) {
                inkBarContent.addView(Space(button.context), inkBarContent.indexOfChild(button),
                    LinearLayout.LayoutParams(0, 1, 1f))
            }
        }
    }
    inkBar.btnInkClose.setImageResource(R.drawable.ic_fb_close)
    inkBar.btnInkShade.visibility = View.GONE
}

internal fun View.practiceBarHeight(ink: Boolean): Int = resources.getDimensionPixelSize(
    if (ink) R.dimen.fb_ink_bar_h else R.dimen.fb_title_bar_h
)
