package com.lytree.qbank.ui.paper

import android.content.res.Configuration
import android.view.LayoutInflater
import android.widget.LinearLayout
import com.lytree.qbank.data.ai.PrivateMixedPracticeRules
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.databinding.ItemOptionBinding
import com.lytree.qbank.ui.exam.QuestionCardBinder

/** Rendering only: private objective answers keep their own draft, authorization and frozen key rules. */
internal object PrivateObjectiveOptions {
    fun render(
        parent: LinearLayout,
        question: Question,
        answer: String,
        enabled: Boolean,
        night: Boolean = (parent.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES,
        onPick: (String) -> Unit
    ) {
        parent.removeAllViews()
        val inflater = LayoutInflater.from(parent.context)
        val chosen = answer.split(",").filter { it.isNotBlank() }.toSet()
        for (option in PrivateMixedPracticeRules.choices(question)) {
            val item = ItemOptionBinding.inflate(inflater, parent, false)
            QuestionCardBinder.configurePracticeOptionRow(item)
            QuestionCardBinder.bindOptionKey(item, question, option)
            // Preserve the existing private practice option text semantics: do not fetch/render new assets.
            item.tvText.text = option.text
            QuestionCardBinder.applyOptionState(
                item, selected = option.key in chosen, crossed = false, night = night,
                multiChoice = question.type == QuestionType.MULTI
            )
            item.root.tag = item
            item.root.isEnabled = enabled
            item.root.alpha = if (enabled) 1f else 0.65f
            if (enabled) {
                item.root.setOnClickListener { onPick(option.key) }
                item.root.isFocusable = true
            } else {
                item.root.isClickable = false
            }
            parent.addView(item.root)
        }
    }
}
