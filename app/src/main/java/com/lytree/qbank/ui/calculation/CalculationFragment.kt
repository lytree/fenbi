package com.lytree.qbank.ui.calculation

import android.content.Context
import android.content.SharedPreferences
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import com.lytree.qbank.R
import com.lytree.qbank.databinding.FragmentCalculationBinding
import com.lytree.qbank.databinding.ItemCalcResultBinding
import com.lytree.qbank.ui.FbDialog
import java.util.Locale

/**
 * 速算 / 基础计算训练（docs/18）。
 *
 * 三屏仍在同一个 Fragment 内切换：
 * - 选择：速算专项（旧三类）+ 基础计算（17 个预设 + 自定义）+ 题量 / 训练偏好；
 * - 练习：题面、评价线、数字键盘、居中反馈，基础计算答完自动下一题；
 * - 结果：旧速算沿用结果页；基础计算用完成弹窗并写入本地历史。
 */
class CalculationFragment : Fragment() {

    private var _binding: FragmentCalculationBinding? = null
    private val binding get() = _binding!!

    private lateinit var prefs: SharedPreferences
    private lateinit var legacyGenerator: CalculationGenerator
    private lateinit var basicGenerator: BasicCalculationGenerator
    private lateinit var historyStore: CalculationHistoryStore

    // ---------------------------------------------------------------- 选择页状态

    private var legacyMode: CalculationMode? = null
    private var basicKind: CalculationKind? = null
    private var sessionSize = SessionSize.FAST
    private var customCount = 30
    private var customSpec: CustomSpec = CustomSpec.Standard()
    private var customTitle: String = ""
    private var keyboardMode = KeyboardMode.NORMAL
    private var nBack = NBackMode.OFF

    private var legacyCustomOptions = CustomCalculationOptions()

    private val legacyModeChips = mutableListOf<Pair<CalculationMode, TextView>>()
    private val countOperatorChips = mutableListOf<Pair<CustomOperator, TextView>>()
    private val countOperandChips = mutableListOf<Pair<Int, TextView>>()
    private val countDigitChips = mutableListOf<Pair<Int, TextView>>()

    // ---------------------------------------------------------------- 练习状态

    private enum class Screen { SETUP, PRACTICE, RESULT }

    private var runningBasic = false
    private val basicQuestions = mutableListOf<BasicQuestion>()
    private val basicAnswers = mutableListOf<BasicAnswerRecord>()

    private val legacyQuestions = mutableListOf<CalculationQuestion>()
    private val legacyAnswers = mutableListOf<CalculationAnswerRecord>()

    private var index = 0
    private var input = StringBuilder()
    private var selectedOption: String? = null
    private var feedback: Boolean? = null
    private var legacyExplanation: String? = null

    private var accumulatedMs = 0L
    private var questionStartedAt = 0L

    private val handler = Handler(Looper.getMainLooper())
    private var ticker: Runnable? = null
    private var autoNext: Runnable? = null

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
        legacyGenerator = CalculationGenerator(resources)
        basicGenerator = BasicCalculationGenerator(resources)
        historyStore = CalculationHistoryStore(requireContext())

        keyboardMode = runCatching {
            enumValueOf<KeyboardMode>(prefs.getString(KEY_KEYBOARD, KeyboardMode.NORMAL.name)!!)
        }.getOrDefault(KeyboardMode.NORMAL)
        nBack = runCatching {
            enumValueOf<NBackMode>(prefs.getString(KEY_NBACK, NBackMode.OFF.name)!!)
        }.getOrDefault(NBackMode.OFF)

        binding.titleBar.usePageTitleStyle()
        binding.resultView.root.visibility = View.GONE
        binding.practiceView.root.visibility = View.GONE

        bindSetup()
        bindPractice()
        bindResult()

        showScreen(Screen.SETUP)
        renderSetup()
    }

    // ---------------------------------------------------------------- 选择页

    private fun bindSetup() {
        val s = binding.setupView

        s.tvKeyboard.setOnClickListener {
            keyboardMode = keyboardMode.next()
            prefs.edit().putString(KEY_KEYBOARD, keyboardMode.name).apply()
            renderSetup()
        }
        s.swPen.setChecked(prefs.getBoolean(KEY_PEN_MODE, false))
        s.swPen.onCheckedChange = { checked ->
            prefs.edit().putBoolean(KEY_PEN_MODE, checked).apply()
        }
        s.tvNBack.setOnClickListener {
            nBack = nBack.next()
            prefs.edit().putString(KEY_NBACK, nBack.name).apply()
            renderSetup()
        }

        for (mode in LEGACY_MODES) {
            val chip = makeChip(s.legacyRow, legacyLabel(mode), 11f) {
                legacyMode = mode
                basicKind = null
                renderSetup()
            }
            legacyModeChips.add(mode to chip)
        }

        for (op in CustomOperator.entries) {
            val chip = makeChip(s.operatorRow, op.symbol, 13f) {
                toggleLegacyOperator(op)
            }
            countOperatorChips.add(op to chip)
        }
        for (n in listOf(2, 3)) {
            val chip = makeChip(s.operandRow, getString(R.string.calc_operand_count_fmt, n), 13f) {
                legacyCustomOptions = legacyCustomOptions.copy(operands = n)
                renderSetup()
            }
            countOperandChips.add(n to chip)
        }
        for (n in listOf(1, 2, 3)) {
            val chip = makeChip(s.digitRow, getString(R.string.calc_digit_count_fmt, n), 13f) {
                legacyCustomOptions = legacyCustomOptions.copy(digits = n)
                renderSetup()
            }
            countDigitChips.add(n to chip)
        }

        s.countRow.setOnClickListener {
            CalcDialogs.showCount(requireContext(), sessionSize, customCount) { size, count ->
                sessionSize = size
                customCount = count
                renderSetup()
            }
        }

        s.btnStart.setOnClickListener { start() }
        s.btnHistory.setOnClickListener {
            CalcDialogs.showHistory(requireContext(), historyStore)
        }
    }

    private fun toggleLegacyOperator(op: CustomOperator) {
        val current = legacyCustomOptions.operators
        legacyCustomOptions = if (current.contains(op)) {
            if (current.size <= 1) return
            legacyCustomOptions.copy(operators = current - op)
        } else {
            legacyCustomOptions.copy(operators = current + op)
        }
        renderSetup()
    }

    private fun renderSetup() {
        _binding ?: return
        val s = binding.setupView

        s.tvKeyboard.text = keyboardLabel(keyboardMode)
        s.tvNBack.text = nBackLabel(nBack)

        legacyModeChips.forEach { (mode, chip) ->
            applyChip(chip, legacyMode == mode)
        }
        countOperatorChips.forEach { (op, chip) ->
            applyChip(chip, legacyCustomOptions.operators.contains(op))
        }
        countOperandChips.forEach { (n, chip) ->
            applyChip(chip, n == legacyCustomOptions.operands)
        }
        countDigitChips.forEach { (n, chip) ->
            applyChip(chip, n == legacyCustomOptions.digits)
        }
        s.customConfig.visibility =
            if (legacyMode == CalculationMode.CUSTOM) View.VISIBLE else View.GONE

        renderKindGrid()
        s.tvCustomTitle.visibility =
            if (basicKind?.isCustom == true && customTitle.isNotBlank()) View.VISIBLE else View.GONE
        s.tvCustomTitle.text = customTitle

        val count = if (sessionSize == SessionSize.CUSTOM) customCount else sessionSize.fixedCount
        val sizeLabel = when (sessionSize) {
            SessionSize.FAST -> getString(R.string.calc_count_short_fast)
            SessionSize.NORMAL -> getString(R.string.calc_count_short_normal)
            SessionSize.CUSTOM -> getString(R.string.calc_count_short_custom)
        }
        s.tvCountValue.text = getString(R.string.calc_count_value_fmt, sizeLabel, count)
    }

    /** 3 列题型网格：17 个预设 + 2 个自定义入口 */
    private fun renderKindGrid() {
        _binding ?: return
        val container = binding.setupView.kindRows
        container.removeAllViews()
        val kinds = CalculationKind.entries
        kinds.chunked(3).forEach { rowKinds ->
            val row = LinearLayout(requireContext()).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(6) }
            }
            rowKinds.forEach { kind ->
                val chip = TextView(requireContext(), null, 0, R.style.FbChip).apply {
                    text = getString(kind.titleRes)
                    textSize = 12f
                    gravity = Gravity.CENTER
                    maxLines = 1
                    ellipsize = android.text.TextUtils.TruncateAt.END
                    layoutParams = LinearLayout.LayoutParams(
                        0,
                        dp(36),
                        1f
                    ).apply { marginStart = dp(6) }
                    applyChip(this, basicKind == kind)
                    setOnClickListener {
                        if (kind.isCustom) {
                            val initial = when {
                                kind == CalculationKind.CUSTOM_POWER && customSpec !is CustomSpec.Power ->
                                    CustomSpec.Power()

                                kind == CalculationKind.CUSTOM_STANDARD && customSpec !is CustomSpec.Standard ->
                                    CustomSpec.Standard()

                                else -> customSpec
                            }
                            CalcDialogs.showCustom(requireContext(), initial) { spec ->
                                customSpec = spec
                                customTitle = basicGenerator.describe(spec)
                                basicKind = kind
                                legacyMode = null
                                renderSetup()
                            }
                        } else {
                            basicKind = kind
                            legacyMode = null
                            renderSetup()
                        }
                    }
                }
                row.addView(chip)
            }
            // 不足 3 个时补空位，保持列宽一致
            repeat(3 - rowKinds.size) {
                row.addView(LinearLayout(requireContext()).apply {
                    layoutParams = LinearLayout.LayoutParams(0, 1, 1f)
                })
            }
            container.addView(row)
        }
    }

    private fun start() {
        when {
            basicKind != null -> startBasic()
            legacyMode != null -> startLegacy()
            else -> FbDialog.alert(
                requireContext(),
                getString(R.string.calc_select_kind_hint)
            )
        }
    }

    private fun startBasic() {
        val kind = basicKind ?: return
        val count = if (sessionSize == SessionSize.CUSTOM) customCount else sessionSize.fixedCount
        val list = basicGenerator.generate(kind, count, customSpec)
        cancelAutoNext()
        stopTicker()
        runningBasic = true
        basicQuestions.clear()
        basicQuestions.addAll(list)
        basicAnswers.clear()
        legacyQuestions.clear()
        legacyAnswers.clear()
        resetRoundState()
        showScreen(Screen.PRACTICE)
        renderQuestion()
        startTicker()
    }

    private fun startLegacy(overrideQuestions: List<CalculationQuestion>? = null) {
        val mode = legacyMode ?: return
        val list = overrideQuestions?.takeIf { it.isNotEmpty() } ?: legacyGenerator.generate(
            CalculationConfig(
                mode = mode,
                count = if (sessionSize == SessionSize.CUSTOM) customCount else sessionSize.fixedCount,
                custom = if (mode == CalculationMode.CUSTOM) legacyCustomOptions else null
            )
        )
        cancelAutoNext()
        stopTicker()
        runningBasic = false
        legacyQuestions.clear()
        legacyQuestions.addAll(list)
        legacyAnswers.clear()
        basicQuestions.clear()
        basicAnswers.clear()
        resetRoundState()
        showScreen(Screen.PRACTICE)
        renderQuestion()
        startTicker()
    }

    private fun resetRoundState() {
        index = 0
        input = StringBuilder()
        selectedOption = null
        feedback = null
        legacyExplanation = null
        accumulatedMs = 0L
        questionStartedAt = SystemClock.elapsedRealtime()
    }

    // ---------------------------------------------------------------- 练习页

    private fun bindPractice() {
        val p = binding.practiceView
        p.btnSkip.setOnClickListener { skipLegacy() }
        p.btnNext.setOnClickListener { advanceLegacy() }

        p.keySign.setOnClickListener { toggleSign() }
        p.keyClear.setOnClickListener { input.clear(); updateEcho() }
        p.keyBackspace.setOnClickListener {
            if (input.isNotEmpty()) input.deleteCharAt(input.lastIndex)
            updateEcho()
        }
        p.keyDot.setOnClickListener { appendKey(".") }
        p.key0.setOnClickListener { appendKey("0") }
        p.keyConfirm.setOnClickListener { submit() }

        listOf(
            p.key1, p.key2, p.key3, p.key4, p.key5,
            p.key6, p.key7, p.key8, p.key9
        ).forEachIndexed { position, key ->
            key.setOnClickListener {
                appendKey(key.text?.toString().orEmpty().ifEmpty { (position + 1).toString() })
            }
        }
        applyKeyboardOrder()
    }

    private fun applyKeyboardOrder() {
        _binding ?: return
        val p = binding.practiceView
        val digits = when (keyboardMode) {
            KeyboardMode.NORMAL -> (1..9).toList()
            KeyboardMode.REVERSED -> (9 downTo 1).toList()
            KeyboardMode.RANDOM -> (1..9).shuffled()
        }
        val keys = listOf(
            p.key1, p.key2, p.key3, p.key4, p.key5,
            p.key6, p.key7, p.key8, p.key9
        )
        keys.forEachIndexed { i, key -> key.text = digits[i].toString() }
    }

    private fun appendKey(text: String) {
        if (feedback != null) return
        if (text == "." && input.contains('.')) return
        if (input.length >= 12) return
        input.append(text)
        updateEcho()
    }

    private fun toggleSign() {
        if (feedback != null) return
        if (input.startsWith("-")) {
            input.deleteCharAt(0)
        } else {
            input.insert(0, '-')
        }
        updateEcho()
    }

    private fun updateEcho() {
        _binding ?: return
        binding.practiceView.tvAnswerEcho.text = input.toString()
    }

    private fun renderQuestion() {
        _binding ?: return
        if (runningBasic) renderBasicQuestion() else renderLegacyQuestion()
        updateTimerText()
    }

    private fun renderBasicQuestion() {
        val q = basicQuestions.getOrNull(index) ?: return
        val p = binding.practiceView

        binding.titleBar.setTitle(q.title)
        p.tvProgress.text = getString(R.string.calc_progress_fmt, index + 1, basicQuestions.size)
        p.tvPrompt.text = q.display
        p.tvAnswerEcho.visibility = View.VISIBLE
        p.tvAnswerEcho.text = ""
        p.tvExplanation.visibility = View.GONE
        p.tvExplanation.text = ""
        p.optionGroup.visibility = View.GONE
        p.legacyActions.visibility = View.GONE
        p.keypad.visibility = View.VISIBLE
        p.feedbackOverlay.visibility = View.GONE

        val targets = q.targets
        p.tvTargets.visibility = if (targets != null) View.VISIBLE else View.GONE
        if (targets != null) {
            val count = basicQuestions.size
            p.tvTargets.text = getString(
                R.string.calc_targets_fmt,
                formatSeconds(targets.pass * count),
                formatSeconds(targets.good * count),
                formatSeconds(targets.excellent * count)
            )
        }
        p.tvHint.visibility = if (q.percentInput) View.VISIBLE else View.GONE
        if (q.percentInput) p.tvHint.text = getString(R.string.calc_targets_percent)

        input = StringBuilder()
        feedback = null
        applyKeyboardOrder()
    }

    private fun renderLegacyQuestion() {
        val q = legacyQuestions.getOrNull(index) ?: return
        val p = binding.practiceView

        binding.titleBar.setTitle(getString(modeLabelRes(q.mode)))
        p.tvProgress.text = getString(R.string.calc_progress_fmt, index + 1, legacyQuestions.size)
        p.tvPrompt.text = q.prompt
        p.tvAnswerEcho.visibility = if (q.answerType == AnswerType.INPUT) View.VISIBLE else View.GONE
        p.tvAnswerEcho.text = ""
        p.tvExplanation.visibility = View.GONE
        p.tvExplanation.text = ""
        p.tvTargets.visibility = View.GONE
        p.tvHint.visibility = View.GONE
        p.feedbackOverlay.visibility = View.GONE
        p.legacyActions.visibility = View.VISIBLE
        p.btnSkip.isEnabled = true
        p.btnNext.isEnabled = false
        p.btnNext.text = if (index + 1 >= legacyQuestions.size) {
            getString(R.string.calc_view_result)
        } else {
            getString(R.string.calc_next)
        }

        p.optionGroup.removeAllViews()
        if (q.answerType == AnswerType.CHOICE) {
            p.optionGroup.visibility = View.VISIBLE
            p.keypad.visibility = View.GONE
            q.options.forEachIndexed { optionIndex, option ->
                val row = layoutInflater.inflate(R.layout.item_calc_option, p.optionGroup, false) as TextView
                row.text = getString(R.string.calc_option_fmt, ('A' + optionIndex).toString(), option)
                row.setOnClickListener { submitLegacyChoice(option) }
                p.optionGroup.addView(row)
            }
        } else {
            p.optionGroup.visibility = View.GONE
            p.keypad.visibility = View.VISIBLE
            applyKeyboardOrder()
        }

        input = StringBuilder()
        selectedOption = null
        feedback = null
        legacyExplanation = null
    }

    private fun submit() {
        if (feedback != null) return
        if (runningBasic) submitBasic() else submitLegacyInput()
    }

    private fun submitBasic() {
        val q = basicQuestions.getOrNull(index) ?: return
        val duration = SystemClock.elapsedRealtime() - questionStartedAt
        accumulatedMs += duration
        val raw = input.toString()
        val correct = CalculationJudge.judge(raw, q)
        basicAnswers.add(
            BasicAnswerRecord(
                question = q,
                userAnswer = if (raw.isBlank()) getString(R.string.calc_unanswered) else raw,
                isCorrect = correct,
                durationMs = duration
            )
        )
        feedback = correct
        stopTicker()
        showFeedback(correct, if (correct) null else CalculationJudge.correctText(q))
        updateTimerText()

        cancelAutoNext()
        val runnable = Runnable { advanceBasic() }
        autoNext = runnable
        handler.postDelayed(runnable, AUTO_NEXT_DELAY_MS)
    }

    private fun submitLegacyInput() {
        val q = legacyQuestions.getOrNull(index) ?: return
        if (q.answerType != AnswerType.INPUT) return
        val raw = input.toString()
        if (raw.isBlank()) return
        recordLegacyAnswer(isInputCorrect(q, raw), raw)
    }

    private fun submitLegacyChoice(option: String) {
        val q = legacyQuestions.getOrNull(index) ?: return
        if (q.answerType != AnswerType.CHOICE || feedback != null) return
        selectedOption = option
        recordLegacyAnswer(option == q.options.getOrNull(q.correctIndex), option)
    }

    private fun skipLegacy() {
        if (feedback != null) return
        recordLegacyAnswer(false, getString(R.string.calc_unanswered))
    }

    private fun recordLegacyAnswer(isCorrect: Boolean, userAnswer: String) {
        val q = legacyQuestions.getOrNull(index) ?: return
        val duration = SystemClock.elapsedRealtime() - questionStartedAt
        accumulatedMs += duration
        legacyAnswers.add(
            CalculationAnswerRecord(
                question = q,
                userAnswer = userAnswer,
                isCorrect = isCorrect,
                durationMs = duration
            )
        )
        feedback = isCorrect
        legacyExplanation = if (isCorrect) q.explanation else getString(
            R.string.calc_wrong_fmt,
            correctAnswerText(q)
        ) + "\n" + q.explanation
        stopTicker()
        renderLegacyFeedback()
        updateTimerText()
    }

    private fun renderLegacyFeedback() {
        _binding ?: return
        val q = legacyQuestions.getOrNull(index) ?: return
        if (feedback == null) return
        val p = binding.practiceView

        p.feedbackOverlay.visibility = View.GONE
        p.tvExplanation.visibility = View.VISIBLE
        p.tvExplanation.text = legacyExplanation.orEmpty()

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
            p.keypad.visibility = View.GONE
        }

        p.btnSkip.isEnabled = false
        p.btnNext.isEnabled = true
    }

    private fun showFeedback(correct: Boolean, correctText: String?) {
        _binding ?: return
        val p = binding.practiceView
        p.feedbackOverlay.visibility = View.VISIBLE
        p.feedbackOverlay.setBackgroundResource(
            if (correct) R.drawable.bg_calc_feedback_right else R.drawable.bg_calc_feedback_wrong
        )
        p.feedbackOverlay.setTextColor(
            ContextCompat.getColor(
                requireContext(),
                if (correct) R.color.fb_success else R.color.fb_danger
            )
        )
        p.feedbackOverlay.text = getString(
            if (correct) R.string.calc_feedback_right else R.string.calc_feedback_wrong
        )
        if (!correct && correctText != null) {
            p.tvExplanation.visibility = View.VISIBLE
            p.tvExplanation.text = getString(R.string.calc_feedback_answer_fmt, correctText)
        }
    }

    private fun advanceBasic() {
        cancelAutoNext()
        if (index + 1 >= basicQuestions.size) {
            finishBasic()
            return
        }
        index += 1
        feedback = null
        questionStartedAt = SystemClock.elapsedRealtime()
        renderQuestion()
        startTicker()
    }

    private fun advanceLegacy() {
        cancelAutoNext()
        if (feedback == null) return
        if (index + 1 >= legacyQuestions.size) {
            showLegacyResult()
            return
        }
        index += 1
        questionStartedAt = SystemClock.elapsedRealtime()
        renderQuestion()
        startTicker()
    }

    private fun finishBasic() {
        cancelAutoNext()
        stopTicker()
        val answered = basicAnswers.size
        val correct = basicAnswers.count { it.isCorrect }
        val totalMs = basicAnswers.sumOf { it.durationMs }
        val totalSeconds = totalMs / 1000
        val kind = basicKind ?: CalculationKind.TWO_DIGIT_ADD_SUB
        val evaluation = evaluateSession(correct, answered, totalSeconds, timeTargetsOf(kind))
        val wrong = answered - correct

        historyStore.append(
            BasicSessionRecord(
                finishedAt = CalculationHistoryStore.nowText(),
                kind = kind,
                title = if (kind.isCustom) customTitle.ifBlank {
                    getString(kind.titleRes)
                } else {
                    getString(kind.titleRes)
                },
                answered = answered,
                correct = correct,
                accuracy = if (answered > 0) Math.round(correct * 100.0 / answered).toInt() else 0,
                timeSeconds = totalSeconds,
                evaluation = evaluation,
                mode = if (nBack == NBackMode.OFF) "" else nBackLabel(nBack),
                answers = basicAnswers.toList()
            )
        )

        FbDialog.confirm(
            context = requireContext(),
            message = getString(
                R.string.calc_completion_msg,
                correct,
                wrong,
                formatHms(totalSeconds)
            ),
            okText = getString(R.string.calc_completion_ok),
            cancelText = getString(R.string.calc_completion_back),
            onOk = { resetToSetup() },
            onCancel = { resetToSetup() }
        )
    }

    private fun exitPractice() {
        cancelAutoNext()
        val answered = if (runningBasic) basicAnswers.size else legacyAnswers.size
        if (answered == 0) {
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

    private fun restart() {
        cancelAutoNext()
        if (runningBasic) startBasic() else startLegacy()
    }

    private fun resetToSetup() {
        cancelAutoNext()
        stopTicker()
        basicQuestions.clear()
        basicAnswers.clear()
        legacyQuestions.clear()
        legacyAnswers.clear()
        resetRoundState()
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
        val total = if (runningBasic) basicQuestions.size else legacyQuestions.size
        if (total == 0) return
        val running = feedback == null
        val totalMs = accumulatedMs + if (running) {
            SystemClock.elapsedRealtime() - questionStartedAt
        } else {
            0L
        }
        binding.practiceView.tvTimer.text = formatHms(totalMs / 1000)
    }

    private fun cancelAutoNext() {
        autoNext?.let { handler.removeCallbacks(it) }
        autoNext = null
    }

    // ---------------------------------------------------------------- 旧速算结果页

    private fun bindResult() {
        val r = binding.resultView
        r.btnAgain.setOnClickListener { startLegacy() }
        r.btnRedoWrong.setOnClickListener {
            val wrong = legacyAnswers.filter { !it.isCorrect }.map { it.question }
            if (wrong.isNotEmpty()) startLegacy(wrong)
        }
    }

    private fun showLegacyResult() {
        cancelAutoNext()
        stopTicker()
        showScreen(Screen.RESULT)
        renderLegacyResult()
    }

    private fun renderLegacyResult() {
        _binding ?: return
        val r = binding.resultView
        val total = legacyAnswers.size
        val correct = legacyAnswers.count { it.isCorrect }
        val totalMs = legacyAnswers.sumOf { it.durationMs }
        val accuracy = if (total > 0) Math.round(correct * 100.0 / total) else 0
        val wrong = legacyAnswers.filter { !it.isCorrect }

        r.tvCorrect.text = getString(R.string.calc_result_correct_fmt, correct, total)
        r.tvAccuracy.text = getString(R.string.calc_percent_fmt, accuracy)
        r.tvTotalTime.text = formatHms(totalMs / 1000)
        r.tvAvgTime.text = if (total > 0) {
            getString(R.string.calc_avg_seconds_fmt, formatNumber(totalMs / 1000.0 / total, 1))
        } else {
            getString(R.string.calc_zero_seconds)
        }

        r.btnRedoWrong.text = getString(R.string.calc_result_redo_wrong_fmt, wrong.size)
        r.btnRedoWrong.isEnabled = wrong.isNotEmpty()

        r.detailList.removeAllViews()
        legacyAnswers.forEachIndexed { recordIndex, record ->
            val item = ItemCalcResultBinding.inflate(layoutInflater, r.detailList, false)
            item.tvNo.text = getString(R.string.calc_question_no_fmt, recordIndex + 1)
            item.tvMode.text = getString(modeLabelRes(record.question.mode))
            item.tvDuration.text = formatHms(record.durationMs / 1000)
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
        binding.resultView.root.visibility =
            if (screen == Screen.RESULT) View.VISIBLE else View.GONE

        binding.titleBar.clearActions()
        when (screen) {
            Screen.SETUP -> binding.titleBar.setTitle(getString(R.string.calc_title))
            Screen.PRACTICE -> {
                binding.titleBar.setTitle(
                    if (runningBasic) {
                        basicKind?.let { getString(it.titleRes) } ?: getString(R.string.calc_title)
                    } else {
                        getString(modeLabelRes(legacyMode ?: CalculationMode.FRACTION_PERCENT))
                    }
                )
                binding.titleBar.addTextAction(getString(R.string.calc_exit)) { exitPractice() }
                binding.titleBar.addTextAction(getString(R.string.calc_restart)) { restart() }
            }

            Screen.RESULT -> {
                binding.titleBar.setTitle(getString(R.string.calc_result_title))
                binding.titleBar.addTextAction(getString(R.string.calc_back_setup)) { resetToSetup() }
            }
        }
    }

    // ---------------------------------------------------------------- 工具

    private fun makeChip(row: LinearLayout, label: String, textSizeSp: Float, onClick: () -> Unit): TextView {
        val chip = TextView(requireContext(), null, 0, R.style.FbChip).apply {
            text = label
            textSize = textSizeSp
            gravity = Gravity.CENTER
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(0, dp(30), 1f).apply {
                marginStart = dp(6)
            }
            setOnClickListener { onClick() }
        }
        row.addView(chip)
        return chip
    }

    private fun applyChip(chip: TextView, selected: Boolean) {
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

    private fun legacyLabel(mode: CalculationMode): String = when (mode) {
        CalculationMode.FRACTION_PERCENT -> getString(R.string.calc_mode_fraction)
        CalculationMode.CHAIN -> getString(R.string.calc_mode_chain)
        CalculationMode.ESTIMATE -> getString(R.string.calc_mode_estimate)
        CalculationMode.CUSTOM -> getString(R.string.calc_count_short_custom)
    }

    private fun keyboardLabel(mode: KeyboardMode): String = getString(
        when (mode) {
            KeyboardMode.NORMAL -> R.string.calc_keyboard_normal
            KeyboardMode.REVERSED -> R.string.calc_keyboard_reversed
            KeyboardMode.RANDOM -> R.string.calc_keyboard_random
        }
    )

    private fun nBackLabel(mode: NBackMode): String = getString(
        when (mode) {
            NBackMode.OFF -> R.string.calc_nback_off
            NBackMode.ONE -> R.string.calc_nback_one
            NBackMode.TWO -> R.string.calc_nback_two
        }
    )

    private fun formatSeconds(value: Double): String {
        val text = String.format(Locale.US, "%.1f", value)
        return text.trimEnd('0').trimEnd('.')
    }

    private fun dp(value: Int): Int =
        (value * resources.displayMetrics.density).toInt()

    override fun onDestroyView() {
        cancelAutoNext()
        stopTicker()
        super.onDestroyView()
        _binding = null
    }

    private companion object {
        const val PREFS_NAME = "calc_prefs"
        const val KEY_KEYBOARD = "keyboard_mode"
        const val KEY_PEN_MODE = "is_pen_mode"
        const val KEY_NBACK = "nback"
        const val TICK_MS = 250L
        const val AUTO_NEXT_DELAY_MS = 600L
        val LEGACY_MODES = listOf(
            CalculationMode.FRACTION_PERCENT,
            CalculationMode.CHAIN,
            CalculationMode.ESTIMATE,
            CalculationMode.CUSTOM
        )
    }
}
