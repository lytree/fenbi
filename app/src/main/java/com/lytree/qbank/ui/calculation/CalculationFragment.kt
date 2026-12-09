package com.lytree.qbank.ui.calculation

import android.content.Context
import android.content.SharedPreferences
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import com.lytree.qbank.R
import com.lytree.qbank.databinding.FragmentCalculationBinding
import com.lytree.qbank.databinding.ItemCalcResultBinding
import com.lytree.qbank.ui.FbDialog

/**
 * 速算训练。
 *
 * 三屏都在本 Fragment 内切换：
 * - 设置：选模式 / 题量，自定义模式再配运算符、个数、位数；
 * - 练习：逐题判分，选择题点选项即判，填空点提交判，支持答对自动下一题；
 * - 结果：正确率 / 用时 / 错题重做 / 逐题明细。
 *
 * 只持久化「答对自动下一题」这一项偏好（calc_prefs / auto_next），
 * 本轮作答不落库，退出即清空。
 */
class CalculationFragment : Fragment() {

    private var _binding: FragmentCalculationBinding? = null
    private val binding get() = _binding!!

    private lateinit var prefs: SharedPreferences
    private lateinit var generator: CalculationGenerator

    private var mode = CalculationMode.FRACTION_PERCENT
    private var questionCount = 10
    private var customOptions = CustomCalculationOptions()

    private val questions = mutableListOf<CalculationQuestion>()
    private val records = mutableListOf<CalculationAnswerRecord>()
    private var index = 0

    /** 本轮已作答题目累计用时（毫秒），配合 questionStartedAt 推秒表 */
    private var accumulatedMs = 0L
    private var questionStartedAt = 0L

    /** 当前题的选择题选中项，用于判题后标红 */
    private var selectedOption: String? = null
    private var feedback: Feedback? = null

    private val countChips = mutableListOf<Pair<Int, TextView>>()
    private val operatorChips = mutableListOf<Pair<CustomOperator, TextView>>()
    private val operandChips = mutableListOf<Pair<Int, TextView>>()
    private val digitChips = mutableListOf<Pair<Int, TextView>>()

    private val handler = Handler(Looper.getMainLooper())
    private var ticker: Runnable? = null
    private var autoNext: Runnable? = null

    private data class Feedback(val correct: Boolean, val answer: String, val explanation: String)

    private enum class Screen { SETUP, PRACTICE, RESULT }

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?
    ): View {
        _binding = FragmentCalculationBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        prefs = requireContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        generator = CalculationGenerator(resources)

        binding.titleBar.usePageTitleStyle()
        binding.resultView.root.visibility = View.GONE
        binding.practiceView.root.visibility = View.GONE

        bindSetup()
        bindPractice()
        bindResult()

        showScreen(Screen.SETUP)
        updateSetupSelection()
    }

    // ---------------------------------------------------------------- 设置页

    private fun bindSetup() {
        binding.setupView.modeFraction.setOnClickListener { pickMode(CalculationMode.FRACTION_PERCENT) }
        binding.setupView.modeChain.setOnClickListener { pickMode(CalculationMode.CHAIN) }
        binding.setupView.modeEstimate.setOnClickListener { pickMode(CalculationMode.ESTIMATE) }
        binding.setupView.modeCustom.setOnClickListener { pickMode(CalculationMode.CUSTOM) }

        for (n in COUNT_OPTIONS) {
            val chip = addChip(binding.setupView.countRow, getString(R.string.calc_count_fmt, n), n == questionCount) {
                questionCount = n
                updateSetupSelection()
            }
            countChips.add(n to chip)
        }
        for (op in CustomOperator.entries) {
            val chip = addChip(
                binding.setupView.operatorRow,
                op.symbol,
                customOptions.operators.contains(op)
            ) { toggleOperator(op) }
            operatorChips.add(op to chip)
        }
        for (n in listOf(2, 3)) {
            val chip = addChip(
                binding.setupView.operandRow,
                getString(R.string.calc_operand_count_fmt, n),
                customOptions.operands == n
            ) {
                customOptions = customOptions.copy(operands = n)
                updateSetupSelection()
            }
            operandChips.add(n to chip)
        }
        for (n in listOf(1, 2, 3)) {
            val chip = addChip(
                binding.setupView.digitRow,
                getString(R.string.calc_digit_count_fmt, n),
                customOptions.digits == n
            ) {
                customOptions = customOptions.copy(digits = n)
                updateSetupSelection()
            }
            digitChips.add(n to chip)
        }

        binding.setupView.swAutoNext.setChecked(prefs.getBoolean(KEY_AUTO_NEXT, false))
        binding.setupView.swAutoNext.onCheckedChange = { checked ->
            prefs.edit().putBoolean(KEY_AUTO_NEXT, checked).apply()
        }

        binding.setupView.btnStart.setOnClickListener { startSession() }
    }

    private fun pickMode(next: CalculationMode) {
        mode = next
        updateSetupSelection()
    }

    /** 运算符可多选，但至少留一个 */
    private fun toggleOperator(op: CustomOperator) {
        val current = customOptions.operators
        customOptions = if (current.contains(op)) {
            if (current.size <= 1) return
            customOptions.copy(operators = current - op)
        } else {
            customOptions.copy(operators = current + op)
        }
        updateSetupSelection()
    }

    private fun updateSetupSelection() {
        binding.setupView.modeFraction.isSelected = mode == CalculationMode.FRACTION_PERCENT
        binding.setupView.modeChain.isSelected = mode == CalculationMode.CHAIN
        binding.setupView.modeEstimate.isSelected = mode == CalculationMode.ESTIMATE
        binding.setupView.modeCustom.isSelected = mode == CalculationMode.CUSTOM

        countChips.forEach { (n, chip) -> applyChipState(chip, n == questionCount) }
        operatorChips.forEach { (op, chip) -> applyChipState(chip, customOptions.operators.contains(op)) }
        operandChips.forEach { (n, chip) -> applyChipState(chip, n == customOptions.operands) }
        digitChips.forEach { (n, chip) -> applyChipState(chip, n == customOptions.digits) }

        binding.setupView.customConfig.visibility =
            if (mode == CalculationMode.CUSTOM) View.VISIBLE else View.GONE
    }

    private fun addChip(row: LinearLayout, label: String, selected: Boolean, onClick: () -> Unit): TextView {
        val chip = TextView(requireContext(), null, 0, R.style.FbChip).apply {
            text = label
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                0,
                resources.getDimensionPixelSize(R.dimen.fb_chip_h),
                1f
            ).apply { marginEnd = resources.getDimensionPixelSize(R.dimen.fb_space_8) }
            setOnClickListener { onClick() }
        }
        applyChipState(chip, selected)
        row.addView(chip)
        return chip
    }

    private fun applyChipState(chip: TextView, selected: Boolean) {
        chip.setBackgroundResource(
            if (selected) R.drawable.bg_fb_chip_selected else R.drawable.bg_fb_chip
        )
        chip.setTextColor(
            ContextCompat.getColor(
                chip.context,
                if (selected) R.color.fb_text_on_primary else R.color.fb_text_secondary
            )
        )
    }

    // ---------------------------------------------------------------- 练习页

    private fun bindPractice() {
        val p = binding.practiceView
        p.btnSubmit.setOnClickListener { submitInput() }
        p.btnSkip.setOnClickListener { skipQuestion() }
        p.btnNext.setOnClickListener { advance() }

        p.etAnswer.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                if (feedback == null) p.btnSubmit.isEnabled = !s.isNullOrBlank()
            }
        })
        p.etAnswer.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_DONE) {
                submitInput()
                true
            } else {
                false
            }
        }
    }

    private fun startSession(overrideQuestions: List<CalculationQuestion>? = null) {
        cancelAutoNext()
        stopTicker()

        val list = if (overrideQuestions.isNullOrEmpty()) {
            generator.generate(
                CalculationConfig(
                    mode = mode,
                    count = questionCount,
                    custom = if (mode == CalculationMode.CUSTOM) customOptions else null
                )
            )
        } else {
            overrideQuestions
        }

        questions.clear()
        questions.addAll(list)
        records.clear()
        index = 0
        selectedOption = null
        feedback = null
        accumulatedMs = 0L
        questionStartedAt = SystemClock.elapsedRealtime()

        showScreen(Screen.PRACTICE)
        renderQuestion()
        startTicker()
    }

    private fun currentQuestion(): CalculationQuestion? = questions.getOrNull(index)

    private fun renderQuestion() {
        _binding ?: return
        val q = currentQuestion() ?: return
        val p = binding.practiceView

        binding.titleBar.setTitle(getString(modeLabelRes(q.mode)))
        p.tvProgress.text = getString(R.string.calc_progress_fmt, index + 1, questions.size)
        p.tvPrompt.text = q.prompt

        p.feedbackBox.visibility = View.GONE
        p.btnSkip.isEnabled = true
        p.btnNext.isEnabled = false
        p.btnNext.text = if (index + 1 >= questions.size) {
            getString(R.string.calc_view_result)
        } else {
            getString(R.string.calc_next)
        }

        p.optionGroup.removeAllViews()
        if (q.answerType == AnswerType.CHOICE) {
            p.optionGroup.visibility = View.VISIBLE
            p.inputGroup.visibility = View.GONE
            q.options.forEachIndexed { optionIndex, option ->
                val row = layoutInflater.inflate(R.layout.item_calc_option, p.optionGroup, false) as TextView
                row.text = getString(
                    R.string.calc_option_fmt,
                    ('A' + optionIndex).toString(),
                    option
                )
                row.setOnClickListener { submitChoice(option) }
                p.optionGroup.addView(row)
            }
        } else {
            p.optionGroup.visibility = View.GONE
            p.inputGroup.visibility = View.VISIBLE
            p.etAnswer.setText("")
            p.etAnswer.isEnabled = true
            p.btnSubmit.isEnabled = false
        }

        updateTimerText()
    }

    private fun submitChoice(option: String) {
        if (feedback != null) return
        val q = currentQuestion() ?: return
        if (q.answerType != AnswerType.CHOICE) return
        selectedOption = option
        recordAnswer(option == q.options.getOrNull(q.correctIndex), option)
    }

    private fun submitInput() {
        if (feedback != null) return
        val q = currentQuestion() ?: return
        if (q.answerType != AnswerType.INPUT) return
        val raw = binding.practiceView.etAnswer.text?.toString().orEmpty()
        if (raw.isBlank()) return
        recordAnswer(isInputCorrect(q, raw), raw.trim())
    }

    private fun skipQuestion() {
        if (feedback != null) return
        recordAnswer(false, getString(R.string.calc_unanswered))
    }

    private fun recordAnswer(isCorrect: Boolean, userAnswer: String) {
        val q = currentQuestion() ?: return
        val duration = SystemClock.elapsedRealtime() - questionStartedAt
        accumulatedMs += duration
        records.add(
            CalculationAnswerRecord(
                question = q,
                userAnswer = userAnswer,
                isCorrect = isCorrect,
                durationMs = duration
            )
        )
        feedback = Feedback(isCorrect, correctAnswerText(q), q.explanation)
        stopTicker()
        renderFeedback()
        updateTimerText()

        if (isCorrect && prefs.getBoolean(KEY_AUTO_NEXT, false)) {
            cancelAutoNext()
            val runnable = Runnable { advance() }
            autoNext = runnable
            handler.postDelayed(runnable, AUTO_NEXT_DELAY_MS)
        }
    }

    private fun renderFeedback() {
        _binding ?: return
        val q = currentQuestion() ?: return
        val fb = feedback ?: return
        val p = binding.practiceView

        p.feedbackBox.visibility = View.VISIBLE
        p.feedbackBox.setBackgroundResource(
            if (fb.correct) R.drawable.bg_calc_feedback_right else R.drawable.bg_calc_feedback_wrong
        )
        p.tvFeedbackTitle.setTextColor(
            ContextCompat.getColor(
                requireContext(),
                if (fb.correct) R.color.fb_success else R.color.fb_danger
            )
        )
        p.tvFeedbackTitle.text = if (fb.correct) {
            getString(R.string.calc_correct)
        } else {
            getString(R.string.calc_wrong_fmt, fb.answer)
        }
        p.tvExplanation.text = fb.explanation

        if (q.answerType == AnswerType.CHOICE) {
            for (i in 0 until p.optionGroup.childCount) {
                val row = p.optionGroup.getChildAt(i) as? TextView ?: continue
                val option = q.options.getOrNull(i) ?: continue
                val isRight = i == q.correctIndex
                val isWrongPick = !isRight && option == selectedOption
                row.setBackgroundResource(
                    when {
                        isRight -> R.drawable.bg_calc_option_right
                        isWrongPick -> R.drawable.bg_calc_option_wrong
                        else -> R.drawable.bg_calc_option
                    }
                )
                row.setTextColor(
                    ContextCompat.getColor(
                        requireContext(),
                        when {
                            isRight -> R.color.fb_success
                            isWrongPick -> R.color.fb_danger
                            else -> R.color.fb_text_primary
                        }
                    )
                )
                row.isClickable = false
            }
        } else {
            p.etAnswer.isEnabled = false
            p.btnSubmit.isEnabled = false
        }

        p.btnSkip.isEnabled = false
        p.btnNext.isEnabled = true
    }

    private fun advance() {
        cancelAutoNext()
        if (feedback == null) return
        if (index + 1 >= questions.size) {
            showResult()
            return
        }
        index += 1
        selectedOption = null
        feedback = null
        questionStartedAt = SystemClock.elapsedRealtime()
        renderQuestion()
        startTicker()
    }

    /** 退出练习：有作答记录先二次确认，避免误触丢掉这一轮 */
    private fun exitPractice() {
        // 自动下一题的延迟也要取消：否则弹窗还没关，底下已经翻页了
        cancelAutoNext()
        if (records.isEmpty()) {
            resetToSetup()
            return
        }
        FbDialog.confirm(
            context = requireContext(),
            message = getString(R.string.calc_exit_confirm),
            okText = getString(R.string.calc_exit),
            onOk = { resetToSetup() }
        )
    }

    private fun resetToSetup() {
        cancelAutoNext()
        stopTicker()
        questions.clear()
        records.clear()
        index = 0
        selectedOption = null
        feedback = null
        accumulatedMs = 0L
        showScreen(Screen.SETUP)
    }

    // ---------------------------------------------------------------- 秒表

    private fun startTicker() {
        stopTicker()
        val runnable = object : Runnable {
            override fun run() {
                updateTimerText()
                handler.postDelayed(this, TICK_MS)
            }
        }
        ticker = runnable
        handler.post(runnable)
    }

    private fun stopTicker() {
        ticker?.let { handler.removeCallbacks(it) }
        ticker = null
    }

    private fun updateTimerText() {
        _binding ?: return
        if (questions.isEmpty()) return
        val running = feedback == null
        val totalMs = accumulatedMs + if (running) {
            SystemClock.elapsedRealtime() - questionStartedAt
        } else {
            0L
        }
        binding.practiceView.tvTimer.text = formatDuration(totalMs / 1000)
    }

    private fun formatDuration(seconds: Long): String {
        return getString(R.string.calc_clock_fmt, seconds / 60, seconds % 60)
    }

    private fun cancelAutoNext() {
        autoNext?.let { handler.removeCallbacks(it) }
        autoNext = null
    }

    // ---------------------------------------------------------------- 结果页

    private fun bindResult() {
        val r = binding.resultView
        r.btnAgain.setOnClickListener { startSession() }
        r.btnRedoWrong.setOnClickListener {
            val wrong = records.filter { !it.isCorrect }.map { it.question }
            if (wrong.isNotEmpty()) startSession(wrong)
        }
    }

    private fun showResult() {
        cancelAutoNext()
        stopTicker()
        showScreen(Screen.RESULT)
        renderResult()
    }

    private fun renderResult() {
        _binding ?: return
        val r = binding.resultView
        val total = records.size
        val correct = records.count { it.isCorrect }
        val totalMs = records.sumOf { it.durationMs }
        val accuracy = if (total > 0) Math.round(correct * 100.0 / total) else 0
        val wrong = records.filter { !it.isCorrect }

        r.tvCorrect.text = getString(R.string.calc_result_correct_fmt, correct, total)
        r.tvAccuracy.text = getString(R.string.calc_percent_fmt, accuracy)
        r.tvTotalTime.text = formatDuration(totalMs / 1000)
        r.tvAvgTime.text = if (total > 0) {
            getString(
                R.string.calc_avg_seconds_fmt,
                formatNumber(totalMs / 1000.0 / total, 1)
            )
        } else {
            getString(R.string.calc_zero_seconds)
        }

        r.btnRedoWrong.text = getString(R.string.calc_result_redo_wrong_fmt, wrong.size)
        r.btnRedoWrong.isEnabled = wrong.isNotEmpty()

        r.detailList.removeAllViews()
        records.forEachIndexed { recordIndex, record ->
            val item = ItemCalcResultBinding.inflate(layoutInflater, r.detailList, false)
            item.tvNo.text = getString(R.string.calc_question_no_fmt, recordIndex + 1)
            item.tvMode.text = getString(modeLabelRes(record.question.mode))
            item.tvDuration.text = formatDuration(record.durationMs / 1000)
            item.tvStatus.text = getString(
                if (record.isCorrect) R.string.calc_correct_label else R.string.calc_wrong_label
            )
            item.tvStatus.setTextColor(
                ContextCompat.getColor(
                    requireContext(),
                    if (record.isCorrect) R.color.fb_success else R.color.fb_danger
                )
            )
            item.tvPrompt.text = record.question.prompt
            item.tvYourAnswer.text = getString(R.string.calc_your_answer_fmt, record.userAnswer)
            item.tvCorrectAnswer.text = getString(
                R.string.calc_correct_answer_fmt,
                correctAnswerText(record.question)
            )
            item.tvExplain.text = getString(
                R.string.calc_explain_label_fmt,
                record.question.explanation
            )
            r.detailList.addView(item.root)
        }
    }

    // ---------------------------------------------------------------- 屏幕切换

    private fun showScreen(screen: Screen) {
        _binding ?: return
        binding.setupView.root.visibility = if (screen == Screen.SETUP) View.VISIBLE else View.GONE
        binding.practiceView.root.visibility =
            if (screen == Screen.PRACTICE) View.VISIBLE else View.GONE
        binding.resultView.root.visibility = if (screen == Screen.RESULT) View.VISIBLE else View.GONE

        binding.titleBar.clearActions()
        when (screen) {
            Screen.SETUP -> binding.titleBar.setTitle(getString(R.string.calc_title))
            Screen.PRACTICE -> {
                binding.titleBar.setTitle(getString(modeLabelRes(currentQuestion()?.mode ?: mode)))
                binding.titleBar.addTextAction(getString(R.string.calc_exit)) { exitPractice() }
            }
            Screen.RESULT -> {
                binding.titleBar.setTitle(getString(R.string.calc_result_title))
                binding.titleBar.addTextAction(getString(R.string.calc_back_setup)) { resetToSetup() }
            }
        }
    }

    override fun onDestroyView() {
        cancelAutoNext()
        stopTicker()
        super.onDestroyView()
        _binding = null
    }

    private companion object {
        const val PREFS_NAME = "calc_prefs"
        const val KEY_AUTO_NEXT = "auto_next"
        const val TICK_MS = 250L
        const val AUTO_NEXT_DELAY_MS = 700L
        val COUNT_OPTIONS = listOf(10, 15, 20, 30, 50)
    }
}
