package com.lytree.qbank.ui.exam

import com.lytree.qbank.ui.*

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

/**
 * 开考前统一收集模式、顺序、题量和未答过滤；只影响新会话。
 *
 * 两种模式与参考应用同一口径：
 * - **考试模式**：按试卷时长倒计时，到点自动交卷，交卷后统一判分；
 * - **练习模式**：正计时，交卷后统一判分。
 */
object StartExamDialog {
    data class Result(
        val options: ExamSelectionOptions,
        /** true 选择正计时练习。 */
        val practice: Boolean,
        val pace:Boolean=false,
    )

    fun show(
        context: Context,
        scopeName: String,
        totalCount: Int,
        paceAvailable:Boolean=false,
        onStart: (Result) -> Unit,
    ): Dialog {
        val b = DialogStartExamBinding.inflate(LayoutInflater.from(context))
        val dialog = Dialog(context)
        dialog.setContentView(b.root)
        b.tvScope.text = "$scopeName · 共 $totalCount 题"
        b.switchUnanswered.setChecked(false)
        b.checkPace.visibility=if(paceAvailable)android.view.View.VISIBLE else android.view.View.GONE

        fun styleGroup(group: android.widget.RadioGroup) {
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

        fun isPractice(): Boolean = b.groupMode.checkedRadioButtonId == b.rbPracticeMode.id

        // 模式文案跟着选中项走：标题、开始按钮、说明三处保持一致
        fun applyModeCopy() {
            val practice = isPractice()
            b.tvDialogTitle.text = if (practice) "开始练习" else "开始考试"
            b.btnStart.text = if (practice) "开始练习" else "开始考试"
            b.tvModeHint.text = if (practice) {
                "练习模式：正计时，不限时，交卷后统一判分并显示解析"
            } else {
                "考试模式：按试卷时长倒计时，到时自动交卷，交卷后统一判分"
            }
        }

        b.groupMode.setOnCheckedChangeListener { group, _ ->
            styleGroup(group)
            applyModeCopy()
        }
        val practiceDefault = com.lytree.qbank.ui.settings.SettingsExamPrefs.of(context)
            .getBoolean(com.lytree.qbank.ui.settings.SettingsExamPrefs.KEY_PRACTICE, false)
        b.groupMode.check(if (practiceDefault) b.rbPracticeMode.id else b.rbExamMode.id)
        styleGroup(b.groupMode)
        applyModeCopy()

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
        b.tvCountHint.text = "留空或 0 表示全部"

        b.btnCancel.setOnClickListener { dialog.dismiss() }
        b.btnStart.setOnClickListener {
            val raw = b.etCount.text?.toString()?.trim().orEmpty()
            if (raw.isNotEmpty() && raw.toIntOrNull() == null) {
                b.etCount.error = "请输入正确的题量"
                return@setOnClickListener
            }
            dialog.dismiss()
            onStart(Result(
                options = ExamSelectionOptions(
                    // 开考弹窗不再提供顺序选择：题序按试卷自身的配置走
                    randomOrder = false,
                    count = currentCount(),
                    unansweredOnly = b.switchUnanswered.isChecked,
                ),
                practice = isPractice(),
                pace=paceAvailable && b.checkPace.isChecked,
            ))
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
