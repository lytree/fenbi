package com.lytree.qbank.ui

import android.view.View
import androidx.core.view.isVisible
import com.lytree.qbank.R
import com.lytree.qbank.databinding.ActivityExamBinding

internal fun ActivityExamBinding.renderPracticeHeader(
    multi: Boolean,
    oneQuestion: Boolean,
    split: Boolean,
    recite: Boolean
) {
    tvExamTitle.isVisible = multi && !split
    examInfo.isVisible = !multi && !split
    btnSubmitTop.isVisible = multi && !recite
    btnMarkTop.isVisible = oneQuestion && !recite
    btnExamInk.isVisible = oneQuestion
}

internal fun ActivityExamBinding.configurePracticeInk() {
    inkBar.root.setBackgroundResource(R.color.practice_ink_bar)
    inkBar.btnInkClose.setImageResource(R.drawable.ic_fb_close)
    inkBar.btnInkShade.visibility = View.GONE
}
