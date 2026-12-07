package com.lytree.qbank.ui

import android.app.Dialog
import android.content.Context
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.text.Editable
import android.text.TextWatcher
import android.view.LayoutInflater
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.RadioButton
import com.lytree.qbank.databinding.DialogStartExamBinding
import com.lytree.qbank.engine.ExamSelectionOptions
import com.lytree.qbank.engine.SessionPreset

/** 开考前统一收集模板、顺序、题量和未答过滤；只影响新会话。 */
object StartExamDialog {
    data class Result(
        val preset: SessionPreset,
        val options: ExamSelectionOptions,
    )

    fun show(
        context: Context,
        scopeName: String,
        totalCount: Int,
        initialPreset: SessionPreset = SessionPreset.PAPER_PRACTICE,
        allowPresetChange: Boolean = true,
        onStart: (Result) -> Unit,
    ): Dialog {
        val b = DialogStartExamBinding.inflate(LayoutInflater.from(context))
        val dialog = Dialog(context)
        dialog.setContentView(b.root)
        b.tvScope.text = "$scopeName · 共 $totalCount 题"
        b.switchUnanswered.setChecked(false)

        fun updatePresetLabel(preset: SessionPreset) {
            b.btnStart.text = when (preset) {
                SessionPreset.PAPER_EXAM -> "开始考试"
                SessionPreset.RECITE -> "开始背题"
                else -> "开始练习"
            }
        }

        fun selectPreset(preset: SessionPreset) {
            val id = when (preset) {
                SessionPreset.PAPER_EXAM -> b.rbExam.id
                SessionPreset.RECITE -> b.rbRecite.id
                else -> b.rbPractice.id
            }
            b.groupPreset.check(id)
            updatePresetLabel(preset)
        }

        fun styleOrder(group: android.widget.RadioGroup) {
            for (i in 0 until group.childCount) {
                val button = group.getChildAt(i) as RadioButton
                val selected = button.isChecked
                button.setBackgroundResource(
                    if (selected) com.lytree.qbank.R.drawable.bg_fb_chip_selected
                    else com.lytree.qbank.R.drawable.bg_fb_chip,
                )
                button.setTextColor(
                    context.getColor(
                        if (selected) com.lytree.qbank.R.color.fb_text_on_primary
                        else com.lytree.qbank.R.color.fb_text_secondary,
                    ),
                )
            }
        }

        b.groupPreset.setOnCheckedChangeListener { group, _ ->
            val preset = when (group.checkedRadioButtonId) {
                b.rbExam.id -> SessionPreset.PAPER_EXAM
                b.rbRecite.id -> SessionPreset.RECITE
                else -> SessionPreset.PAPER_PRACTICE
            }
            updatePresetLabel(preset)
            styleOrder(group)
        }
        b.groupOrder.setOnCheckedChangeListener { group, _ -> styleOrder(group) }
        b.tvPresetLabel.visibility = if (allowPresetChange) android.view.View.VISIBLE else android.view.View.GONE
        b.groupPreset.visibility = if (allowPresetChange) android.view.View.VISIBLE else android.view.View.GONE
        selectPreset(initialPreset)
        b.groupOrder.check(b.rbPaperOrder.id)
        styleOrder(b.groupPreset)
        styleOrder(b.groupOrder)

        fun currentCount(): Int = b.etCount.text?.toString()?.trim()?.toIntOrNull()?.coerceAtLeast(0) ?: 0

        b.btnCountMinus.setOnClickListener {
            val next = (currentCount() - 1).coerceAtLeast(0)
            b.etCount.setText(if (next == 0) "" else next.toString())
        }
        b.btnCountPlus.setOnClickListener {
            val base = currentCount().takeIf { it > 0 } ?: totalCount
            b.etCount.setText((base + 1).coerceAtMost(totalCount).toString())
        }
        b.etCount.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                val value = s?.toString()?.trim().orEmpty()
                val n = value.toIntOrNull()
                b.tvCountHint.text = when {
                    value.isEmpty() || n == 0 -> "全部 $totalCount 题"
                    n != null && n > totalCount -> "最多 $totalCount 题，将按 $totalCount 题开始"
                    else -> "从 $totalCount 题中抽取 $n 题"
                }
            }
        })
        b.tvCountHint.text = "留空或 0 表示全部；随机顺序下先洗牌再截取"

        b.btnCancel.setOnClickListener { dialog.dismiss() }
        b.btnStart.setOnClickListener {
            val raw = b.etCount.text?.toString()?.trim().orEmpty()
            if (raw.isNotEmpty() && raw.toIntOrNull() == null) {
                b.etCount.error = "请输入正确的题量"
                return@setOnClickListener
            }
            val preset = if (!allowPresetChange) initialPreset else when (b.groupPreset.checkedRadioButtonId) {
                b.rbExam.id -> SessionPreset.PAPER_EXAM
                b.rbRecite.id -> SessionPreset.RECITE
                else -> SessionPreset.PAPER_PRACTICE
            }
            dialog.dismiss()
            onStart(Result(preset, ExamSelectionOptions(
                randomOrder = b.groupOrder.checkedRadioButtonId == b.rbRandomOrder.id,
                count = currentCount(),
                unansweredOnly = b.switchUnanswered.isChecked,
            )))
        }

        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT)
            setGravity(android.view.Gravity.BOTTOM)
        }
        dialog.show()
        return dialog
    }
}
