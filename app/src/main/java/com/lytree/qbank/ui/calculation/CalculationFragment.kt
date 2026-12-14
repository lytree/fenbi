package com.lytree.qbank.ui.calculation

import android.Manifest
import android.content.Context
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Build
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
import android.widget.Toast
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.R
import com.lytree.qbank.databinding.FragmentCalculationBinding
import com.lytree.qbank.ui.FbDialog
import com.lytree.qbank.ui.FbTitleBar
import com.lytree.qbank.ui.recite.RecitePage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Locale

/**
 * 基础计算练习（docs/18 精简版，入口在专项训练）。
 *
 * 纯本地：17 个预设题型 + 自定义标准 / 幂运算、题量、数字键盘作答、
 * 即时判对错、自动下一题、完成弹窗、本地历史；支持把预设题型导出成练习图片。
 */
class CalculationFragment : Fragment(), RecitePage {
    private var sharedBar: FbTitleBar? = null
    private lateinit var practiceBack: androidx.activity.OnBackPressedCallback

    class PracticeState : ViewModel() {
        // 选择页状态
        var basicKind = CalculationKind.TWO_DIGIT_ADD_SUB
        var sessionSize = SessionSize.FAST
        var customCount = 30
        var customSpec: CustomSpec = CustomSpec.Standard()
        var customTitle = ""

        // 练习页状态

        val questions = mutableListOf<BasicQuestion>()
        val answers = mutableListOf<BasicAnswerRecord>()
        var index = 0
        var input = StringBuilder()
        var feedback: Boolean? = null
        var accumulatedMs = 0L
        var questionStartedAt = 0L
        var skipped = false
        var completed = false
    }

    private val state by lazy { ViewModelProvider(this)[PracticeState::class.java] }

    private var _binding: FragmentCalculationBinding? = null
    private val binding get() = _binding!!

    private lateinit var prefs: SharedPreferences
    private lateinit var generator: BasicCalculationGenerator
    private lateinit var historyStore: CalculationHistoryStore

    private var keyboardMode = KeyboardMode.NORMAL
    private enum class Screen { SETUP, PRACTICE }
    private var screen = Screen.SETUP

    private val handler = Handler(Looper.getMainLooper())
    private var ticker: Runnable? = null
    private var autoNext: Runnable? = null
    private var pendingExport: (() -> Unit)? = null

    private val storagePermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val action = pendingExport
        pendingExport = null
        if (granted) action?.invoke() else toast(getString(R.string.calc_export_need_permission))
    }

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
        generator = BasicCalculationGenerator(resources)
        historyStore = CalculationHistoryStore(requireContext())
        keyboardMode = runCatching {
            enumValueOf<KeyboardMode>(prefs.getString(KEY_KEYBOARD, KeyboardMode.NORMAL.name)!!)
        }.getOrDefault(KeyboardMode.NORMAL)

        practiceBack = requireActivity().onBackPressedDispatcher.addCallback(
            viewLifecycleOwner, enabled = false
        ) { exitPractice() }

        binding.practiceView.root.visibility = View.GONE
        bindSetup()
        bindPractice()
        renderSetup()
        if (state.questions.isEmpty()) {
            showScreen(Screen.SETUP)
        } else {
            showScreen(Screen.PRACTICE)
            renderQuestion()
            val correct = state.feedback
            if (correct == null) {
                startTicker()
            } else {
                showFeedback(state.questions[state.index], correct, state.skipped)
                if (state.completed) finish()
            }
        }
    }

    // ---------------------------------------------------------------- 选择页

    private fun bindSetup() {
        val s = binding.setupView
        s.autoRow.setOnClickListener { s.swAuto.performClick() }
        s.penRow.setOnClickListener { s.swPen.performClick() }
        s.swAuto.setChecked(prefs.getBoolean(KEY_AUTO_NEXT, true))
        s.swAuto.onCheckedChange = { prefs.edit().putBoolean(KEY_AUTO_NEXT, it).apply() }
        s.keyboardRow.setOnClickListener {
            keyboardMode = keyboardMode.next()
            prefs.edit().putString(KEY_KEYBOARD, keyboardMode.name).apply()
            renderSetup()
        }
        s.swPen.setChecked(prefs.getBoolean(KEY_PEN_MODE, false), animate = false)
        s.swPen.onCheckedChange = { checked ->
            prefs.edit().putBoolean(KEY_PEN_MODE, checked).apply()
        }
        s.countRow.setOnClickListener {
            CalcDialogs.showCount(requireContext(), state.sessionSize, state.customCount) { size, count ->
                state.sessionSize = size
                state.customCount = count
                renderSetup()
            }
        }
        renderKindGrid()
        s.btnStart.setOnClickListener { start() }
        s.btnExport.setOnClickListener { export() }
        s.btnHistory.setOnClickListener { CalcDialogs.showHistory(requireContext(), historyStore) }
    }

    private fun renderSetup() {
        _binding ?: return
        val s = binding.setupView
        s.tvKeyboard.text = keyboardLabel(keyboardMode)
        for (i in 0 until s.kindRows.childCount) {
            val row = s.kindRows.getChildAt(i) as LinearLayout
            for (j in 0 until row.childCount) {
                val chip = row.getChildAt(j) as? TextView ?: continue
                applyChip(chip, chip.tag == state.basicKind)
            }
        }
        s.btnExport.isEnabled = !state.basicKind.isCustom
        s.btnExport.alpha = if (state.basicKind.isCustom) 0.45f else 1f
        s.tvCustomTitle.visibility =
            if (state.basicKind.isCustom && state.customTitle.isNotBlank()) View.VISIBLE else View.GONE
        s.tvCustomTitle.text = state.customTitle

        s.tvCountValue.text = getString(R.string.calc_count_picker, currentCount())
    }

    /** 3 列题型网格：17 个预设 + 2 个自定义入口 */
    private fun renderKindGrid() {
        _binding ?: return
        val container = binding.setupView.kindRows
        container.removeAllViews()
        CalculationKind.entries.chunked(3).forEach { rowKinds ->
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
                    tag = kind
                    textSize = 13f
                    setPadding(dp(3), dp(4), dp(3), dp(4))
                    minHeight = dp(48)
                    gravity = Gravity.CENTER
                    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                        marginStart = dp(6)
                    }
                    setOnClickListener { pickKind(kind) }
                }
                row.addView(chip)
            }
            repeat(3 - rowKinds.size) {
                row.addView(LinearLayout(requireContext()).apply {
                    layoutParams = LinearLayout.LayoutParams(0, 1, 1f)
                })
            }
            container.addView(row)
        }
    }

    private fun pickKind(kind: CalculationKind) {
        if (!kind.isCustom) {
            state.basicKind = kind
            renderSetup()
            return
        }
        val initial = when {
            kind == CalculationKind.CUSTOM_POWER && state.customSpec !is CustomSpec.Power -> CustomSpec.Power()
            kind == CalculationKind.CUSTOM_STANDARD && state.customSpec !is CustomSpec.Standard -> CustomSpec.Standard()
            else -> state.customSpec
        }
        CalcDialogs.showCustom(requireContext(), initial) { spec ->
            state.customSpec = spec
            state.customTitle = generator.describe(spec)
            state.basicKind = if (spec is CustomSpec.Power) CalculationKind.CUSTOM_POWER else CalculationKind.CUSTOM_STANDARD
            renderSetup()
        }
    }

    private fun currentCount(): Int =
        if (state.sessionSize == SessionSize.CUSTOM) state.customCount else state.sessionSize.fixedCount

    private fun start() {
        val kind = state.basicKind
        val count = currentCount()
        val list = generator.generate(kind, count, state.customSpec)
        cancelAutoNext()
        stopTicker()
        state.completed = false
        state.questions.clear()
        state.questions.addAll(list)
        state.answers.clear()
        state.index = 0
        state.input = StringBuilder()
        state.feedback = null
        state.accumulatedMs = 0L
        state.questionStartedAt = SystemClock.elapsedRealtime()
        showScreen(Screen.PRACTICE)
        renderQuestion()
        startTicker()
    }

    // ---------------------------------------------------------------- 导出图片

    private fun export() {
        val kind = state.basicKind
        if (kind.isCustom) {
            FbDialog.alert(requireContext(), getString(R.string.calc_export_custom_unsupported))
            return
        }
        val count = currentCount()
        val exportCount = minOf(count, MAX_EXPORT)
        val message = buildString {
            append(getString(R.string.calc_export_confirm_fmt, getString(kind.titleRes), count))
            if (count > MAX_EXPORT) append("\n").append(getString(R.string.calc_export_over_limit))
        }
        FbDialog.confirm(
            context = requireContext(),
            message = message,
            okText = getString(R.string.calc_export),
            cancelText = getString(R.string.action_cancel),
            onOk = { prepareExport(kind, exportCount) }
        )
    }

    private fun prepareExport(kind: CalculationKind, count: Int) {
        val run: () -> Unit = {
            val title = getString(kind.titleRes)
            val list = generator.generate(kind, count)
            viewLifecycleOwner.lifecycleScope.launch {
                val result = withContext(Dispatchers.IO) {
                    runCatching { CalcExport.save(requireContext().applicationContext, title, list) }
                }
                result.onSuccess { saved ->
                    toast(getString(R.string.calc_export_done_fmt, saved))
                }.onFailure { error ->
                    FbDialog.alert(
                        requireContext(),
                        getString(R.string.calc_export_failed_fmt, error.message ?: "")
                    )
                }
            }
        }
        if (Build.VERSION.SDK_INT < 29 &&
            ContextCompat.checkSelfPermission(requireContext(), Manifest.permission.WRITE_EXTERNAL_STORAGE) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            pendingExport = run
            storagePermission.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
        } else {
            run()
        }
    }

    // ---------------------------------------------------------------- 练习页

    private fun bindPractice() {
        val p = binding.practiceView
        p.keySign.setOnClickListener { toggleSign() }
        p.keyClear.setOnClickListener { state.input.clear(); updateEcho() }
        p.keyBackspace.setOnClickListener {
            if (state.input.isNotEmpty()) state.input.deleteCharAt(state.input.lastIndex)
            updateEcho()
        }
        p.keyDot.setOnClickListener { appendKey(".") }
        p.key0.setOnClickListener { appendKey("0") }
        p.keySkip.setOnClickListener { submit(skip = true) }
        p.keyConfirm.setOnClickListener {
            if (state.feedback == null) submit() else advance()
        }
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
        if (state.feedback != null) return
        if (text == "." && state.input.contains('.')) return
        if (state.input.length >= 12) return
        state.input.append(text)
        updateEcho()
    }

    private fun toggleSign() {
        if (state.feedback != null) return
        if (state.input.startsWith("-")) state.input.deleteCharAt(0) else state.input.insert(0, '-')
        updateEcho()
    }

    private fun updateEcho() {
        _binding ?: return
        val p = binding.practiceView
        val valid = state.input.any { it.isDigit() }
        p.tvAnswerEcho.text = if (valid && state.questions.getOrNull(state.index)?.percentInput == true) "${state.input}%" else state.input.toString()
        p.keyConfirm.isEnabled = valid
        p.keyConfirm.alpha = if (valid) 1f else 0.45f
    }

    private fun renderQuestion() {
        _binding ?: return
        val q = state.questions.getOrNull(state.index) ?: return
        val p = binding.practiceView
        sharedBar?.setTitle(if (q.kind.isCustom) q.title else getString(q.kind.titleRes))
        p.tvProgress.text = getString(R.string.calc_progress_fmt, state.index + 1, state.questions.size)
        p.tvPrompt.text = q.display
        p.tvExplanation.visibility = View.GONE
        p.tvExplanation.text = ""
        p.keyConfirm.setText(R.string.calc_key_confirm)
        setEditing(true)

        val targets = q.targets
        p.tvTargets.visibility = if (targets != null && !q.percentInput) View.VISIBLE else View.GONE
        if (targets != null) {
            val count = state.questions.size
            p.tvTargets.text = getString(
                R.string.calc_targets_fmt,
                formatSeconds(targets.pass * count),
                formatSeconds(targets.good * count),
                formatSeconds(targets.excellent * count)
            )
        }
        p.tvHint.visibility = if (q.percentInput) View.VISIBLE else View.GONE
        if (q.percentInput) p.tvHint.text = getString(R.string.calc_targets_percent)

        updateEcho()
        applyKeyboardOrder()
    }

    private fun setEditing(editing: Boolean) {
        val p = binding.practiceView
        p.keySkip.visibility = if (editing) View.VISIBLE else View.INVISIBLE
        for (i in 0 until p.keypad.childCount) {
            val row = p.keypad.getChildAt(i) as ViewGroup
            for (j in 0 until row.childCount) {
                val key = row.getChildAt(j)
                key.isEnabled = editing || key == p.keyConfirm
                key.alpha = if (key.isEnabled) 1f else 0.45f
            }
        }
    }

    private fun submit(skip: Boolean = false) {
        if (state.feedback != null || (!skip && state.input.none { it.isDigit() })) return
        val q = state.questions.getOrNull(state.index) ?: return
        val duration = SystemClock.elapsedRealtime() - state.questionStartedAt
        state.accumulatedMs += duration
        val raw = if (skip) "" else state.input.toString()
        val correct = CalculationJudge.judge(raw, q)
        state.answers.add(
            BasicAnswerRecord(
                question = q,
                userAnswer = if (raw.isBlank()) getString(R.string.calc_unanswered) else raw,
                isCorrect = correct,
                durationMs = duration
            )
        )
        state.feedback = correct
        state.skipped = skip
        showFeedback(q, correct, skip)
    }

    private fun showFeedback(q: BasicQuestion, correct: Boolean, skip: Boolean) {
        stopTicker()
        updateTimerText()
        val p = binding.practiceView
        setEditing(false)
        p.keyConfirm.setText(if (state.index == state.questions.lastIndex) R.string.calc_view_result else R.string.calc_next)
        p.tvHint.visibility = View.GONE
        p.tvTargets.visibility = View.GONE
        if (skip) p.tvAnswerEcho.setText(R.string.calc_unanswered)
        p.tvExplanation.visibility = View.VISIBLE
        p.tvExplanation.setTextColor(
            ContextCompat.getColor(requireContext(), if (correct) R.color.fb_success else R.color.fb_danger)
        )
        val expected = if (q.percentInput) {
            CalculationJudge.format(q.correctValue * 100, q.decimals - 2) + "%"
        } else CalculationJudge.correctText(q).removeSuffix(".00")
        p.tvExplanation.text = when {
            correct -> getString(R.string.calc_result_correct)
            skip -> getString(R.string.calc_skipped_fmt, expected)
            else -> getString(R.string.calc_feedback_answer_fmt, expected)
        }
        scheduleAdvance()
    }

    private fun scheduleAdvance() {
        cancelAutoNext()
        if (state.feedback != true || !binding.setupView.swAuto.isChecked) return
        val runnable = Runnable { advance() }
        autoNext = runnable
        handler.postDelayed(runnable, AUTO_NEXT_DELAY_MS)
    }

    private fun advance() {
        cancelAutoNext()
        if (state.index + 1 >= state.questions.size) {
            finish()
            return
        }
        state.index += 1
        state.input.clear()
        state.feedback = null
        state.questionStartedAt = SystemClock.elapsedRealtime()
        renderQuestion()
        startTicker()
    }

    private fun finish() {
        cancelAutoNext()
        stopTicker()
        val answered = state.answers.size
        val correct = state.answers.count { it.isCorrect }
        val totalMs = state.answers.sumOf { it.durationMs }
        val totalSeconds = totalMs / 1000
        val kind = state.basicKind
        val title = if (kind.isCustom) state.customTitle.ifBlank { getString(kind.titleRes) } else getString(kind.titleRes)
        val evaluation = evaluateSession(correct, answered, totalSeconds, timeTargetsOf(kind))
        val wrong = answered - correct

        if (!state.completed) {
            historyStore.append(
                BasicSessionRecord(
                    finishedAt = CalculationHistoryStore.nowText(),
                    kind = kind,
                    title = title,
                    answered = answered,
                    correct = correct,
                    accuracy = if (answered > 0) Math.round(correct * 100.0 / answered).toInt() else 0,
                    timeSeconds = totalSeconds,
                    evaluation = evaluation,
                    mode = "",
                    answers = state.answers.toList()
                )
            )
            state.completed = true
        }

        FbDialog.confirm(
            context = requireContext(),
            title = getString(R.string.calc_result_title),
            message = getString(
                R.string.calc_completion_msg,
                correct,
                wrong,
                formatHms(totalSeconds)
            ),
            okText = getString(R.string.calc_completion_ok),
            cancelText = getString(R.string.calc_completion_back),
            cancelable = false,
            onOk = { start() },
            onCancel = { resetToSetup() }
        )
    }

    private fun exitPractice() = confirmChange(R.string.calc_exit_confirm, R.string.calc_exit, ::resetToSetup)

    private fun confirmChange(message: Int, action: Int, proceed: () -> Unit) {
        cancelAutoNext()
        if (state.answers.isEmpty() && state.input.isEmpty()) {
            proceed()
            return
        }
        val pausedAt = SystemClock.elapsedRealtime()
        stopTicker()
        FbDialog.confirm(
            context = requireContext(),
            message = getString(message),
            okText = getString(action),
            destructive = true,
            onOk = { if (_binding != null) proceed() },
            onCancel = {
                if (_binding != null) {
                    if (state.feedback == null) {
                        state.questionStartedAt += SystemClock.elapsedRealtime() - pausedAt
                        startTicker()
                    } else scheduleAdvance()
                }
            }
        )
    }

    private fun resetToSetup() {
        cancelAutoNext()
        stopTicker()
        state.completed = false
        state.questions.clear()
        state.answers.clear()
        state.index = 0
        state.input = StringBuilder()
        state.feedback = null
        state.accumulatedMs = 0L
        showScreen(Screen.SETUP)
        renderSetup()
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
        if (state.questions.isEmpty()) return
        val running = state.feedback == null
        val totalMs = state.accumulatedMs + if (running) {
            SystemClock.elapsedRealtime() - state.questionStartedAt
        } else {
            0L
        }
        binding.practiceView.tvTimer.text = formatHms(totalMs / 1000)
    }

    private fun cancelAutoNext() {
        autoNext?.let { handler.removeCallbacks(it) }
        autoNext = null
    }

    // ---------------------------------------------------------------- 屏幕切换与工具

    private fun showScreen(next: Screen) {
        _binding ?: return
        screen = next
        binding.setupView.root.visibility = if (next == Screen.SETUP) View.VISIBLE else View.GONE
        binding.practiceView.root.visibility = if (next == Screen.PRACTICE) View.VISIBLE else View.GONE
        practiceBack.isEnabled = next == Screen.PRACTICE
        sharedBar?.let { bindTitleBar(it) }
    }

    override fun bindTitleBar(bar: FbTitleBar) {
        sharedBar = bar
        val practicing = screen == Screen.PRACTICE
        bar.clearActions()
        bar.showBack(true)
        bar.onBack = { requireActivity().onBackPressedDispatcher.onBackPressed() }
        if (!practicing) {
            bar.setTitle(getString(R.string.recite_tab_calc))
        } else {
            val kind = state.basicKind
            bar.setTitle(if (kind.isCustom) state.customTitle.ifBlank { getString(kind.titleRes) } else getString(kind.titleRes))
            bar.addTextAction(getString(R.string.calc_restart)) {
                confirmChange(R.string.calc_restart_confirm, R.string.calc_restart, ::start)
            }
            bar.addTextAction(getString(R.string.calc_exit)) { exitPractice() }
        }
    }

    private fun applyChip(chip: TextView, selected: Boolean) {
        chip.isSelected = selected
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

    private fun keyboardLabel(mode: KeyboardMode): String = getString(
        when (mode) {
            KeyboardMode.NORMAL -> R.string.calc_keyboard_normal
            KeyboardMode.REVERSED -> R.string.calc_keyboard_reversed
            KeyboardMode.RANDOM -> R.string.calc_keyboard_random
        }
    )

    private fun formatSeconds(value: Double): String {
        val text = String.format(Locale.US, "%.1f", value)
        return text.trimEnd('0').trimEnd('.')
    }

    private fun toast(msg: String) = Toast.makeText(requireContext(), msg, Toast.LENGTH_SHORT).show()

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    override fun onDestroyView() {
        cancelAutoNext()
        stopTicker()
        sharedBar = null
        super.onDestroyView()
        _binding = null
    }

    private companion object {
        const val PREFS_NAME = "calc_prefs"
        const val KEY_KEYBOARD = "keyboard_mode"
        const val KEY_AUTO_NEXT = "auto_next"
        const val KEY_PEN_MODE = "is_pen_mode"
        const val TICK_MS = 250L
        const val AUTO_NEXT_DELAY_MS = 600L
        const val MAX_EXPORT = 75
    }
}
