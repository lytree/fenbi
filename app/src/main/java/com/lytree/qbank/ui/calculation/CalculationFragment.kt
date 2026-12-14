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
import android.text.TextUtils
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
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.R
import com.lytree.qbank.databinding.FragmentCalculationBinding
import com.lytree.qbank.ui.FbDialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Locale

/**
 * 基础计算练习（docs/18 精简版，入口在设置页）。
 *
 * 纯本地：17 个预设题型 + 自定义标准 / 幂运算、题量、数字键盘作答、
 * 即时判对错、自动下一题、完成弹窗、本地历史；支持把预设题型导出成练习图片。
 */
class CalculationFragment : Fragment() {

    private var _binding: FragmentCalculationBinding? = null
    private val binding get() = _binding!!

    private lateinit var prefs: SharedPreferences
    private lateinit var generator: BasicCalculationGenerator
    private lateinit var historyStore: CalculationHistoryStore

    // 选择页状态
    private var basicKind: CalculationKind? = null
    private var sessionSize = SessionSize.FAST
    private var customCount = 30
    private var customSpec: CustomSpec = CustomSpec.Standard()
    private var customTitle = ""
    private var keyboardMode = KeyboardMode.NORMAL

    // 练习页状态
    private enum class Screen { SETUP, PRACTICE }

    private var screen = Screen.SETUP
    private val questions = mutableListOf<BasicQuestion>()
    private val answers = mutableListOf<BasicAnswerRecord>()
    private var index = 0
    private var input = StringBuilder()
    private var feedback: Boolean? = null
    private var accumulatedMs = 0L
    private var questionStartedAt = 0L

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

        binding.titleBar.usePageTitleStyle()
        binding.titleBar.showBack(true)
        binding.titleBar.onBack = { handleBack() }
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner) { handleBack() }

        binding.practiceView.root.visibility = View.GONE
        bindSetup()
        bindPractice()
        showScreen(Screen.SETUP)
        renderSetup()
    }

    /** 返回：练习中先确认，选择页直接退回设置页 */
    private fun handleBack() {
        if (screen == Screen.PRACTICE) {
            exitPractice()
        } else {
            parentFragmentManager.popBackStack()
        }
    }

    // ---------------------------------------------------------------- 选择页

    private fun bindSetup() {
        val s = binding.setupView
        s.tvKeyboard.setOnClickListener {
            keyboardMode = keyboardMode.next()
            prefs.edit().putString(KEY_KEYBOARD, keyboardMode.name).apply()
            renderSetup()
        }
        s.swPen.setChecked(prefs.getBoolean(KEY_PEN_MODE, false), animate = false)
        s.swPen.onCheckedChange = { checked ->
            prefs.edit().putBoolean(KEY_PEN_MODE, checked).apply()
        }
        s.countRow.setOnClickListener {
            CalcDialogs.showCount(requireContext(), sessionSize, customCount) { size, count ->
                sessionSize = size
                customCount = count
                renderSetup()
            }
        }
        s.btnStart.setOnClickListener { start() }
        s.btnExport.setOnClickListener { export() }
        s.btnHistory.setOnClickListener { CalcDialogs.showHistory(requireContext(), historyStore) }
    }

    private fun renderSetup() {
        _binding ?: return
        val s = binding.setupView
        s.tvKeyboard.text = keyboardLabel(keyboardMode)
        renderKindGrid()
        s.tvCustomTitle.visibility =
            if (basicKind?.isCustom == true && customTitle.isNotBlank()) View.VISIBLE else View.GONE
        s.tvCustomTitle.text = customTitle

        val count = currentCount()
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
                    textSize = 12f
                    gravity = Gravity.CENTER
                    maxLines = 1
                    ellipsize = TextUtils.TruncateAt.END
                    layoutParams = LinearLayout.LayoutParams(0, dp(36), 1f).apply {
                        marginStart = dp(6)
                    }
                    applyChip(this, basicKind == kind)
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
            basicKind = kind
            renderSetup()
            return
        }
        val initial = when {
            kind == CalculationKind.CUSTOM_POWER && customSpec !is CustomSpec.Power -> CustomSpec.Power()
            kind == CalculationKind.CUSTOM_STANDARD && customSpec !is CustomSpec.Standard -> CustomSpec.Standard()
            else -> customSpec
        }
        CalcDialogs.showCustom(requireContext(), initial) { spec ->
            customSpec = spec
            customTitle = generator.describe(spec)
            basicKind = kind
            renderSetup()
        }
    }

    private fun currentCount(): Int =
        if (sessionSize == SessionSize.CUSTOM) customCount else sessionSize.fixedCount

    private fun start() {
        val kind = basicKind
        if (kind == null) {
            FbDialog.alert(requireContext(), getString(R.string.calc_select_kind_hint))
            return
        }
        val count = currentCount()
        val list = generator.generate(kind, count, customSpec)
        cancelAutoNext()
        stopTicker()
        questions.clear()
        questions.addAll(list)
        answers.clear()
        index = 0
        input = StringBuilder()
        feedback = null
        accumulatedMs = 0L
        questionStartedAt = SystemClock.elapsedRealtime()
        showScreen(Screen.PRACTICE)
        renderQuestion()
        startTicker()
    }

    // ---------------------------------------------------------------- 导出图片

    private fun export() {
        val kind = basicKind
        if (kind == null) {
            FbDialog.alert(requireContext(), getString(R.string.calc_select_kind_hint))
            return
        }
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
        if (input.startsWith("-")) input.deleteCharAt(0) else input.insert(0, '-')
        updateEcho()
    }

    private fun updateEcho() {
        _binding ?: return
        binding.practiceView.tvAnswerEcho.text = input.toString()
    }

    private fun renderQuestion() {
        _binding ?: return
        val q = questions.getOrNull(index) ?: return
        val p = binding.practiceView
        binding.titleBar.setTitle(if (q.kind.isCustom) q.title else getString(q.kind.titleRes))
        p.tvProgress.text = getString(R.string.calc_progress_fmt, index + 1, questions.size)
        p.tvPrompt.text = q.display
        p.tvAnswerEcho.text = ""
        p.tvExplanation.visibility = View.GONE
        p.tvExplanation.text = ""
        p.feedbackOverlay.visibility = View.GONE

        val targets = q.targets
        p.tvTargets.visibility = if (targets != null) View.VISIBLE else View.GONE
        if (targets != null) {
            val count = questions.size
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

    private fun submit() {
        if (feedback != null) return
        val q = questions.getOrNull(index) ?: return
        val duration = SystemClock.elapsedRealtime() - questionStartedAt
        accumulatedMs += duration
        val raw = input.toString()
        val correct = CalculationJudge.judge(raw, q)
        answers.add(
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
        val runnable = Runnable { advance() }
        autoNext = runnable
        handler.postDelayed(runnable, AUTO_NEXT_DELAY_MS)
    }

    private fun showFeedback(correct: Boolean, correctText: String?) {
        _binding ?: return
        val p = binding.practiceView
        p.feedbackOverlay.visibility = View.VISIBLE
        p.feedbackOverlay.setBackgroundResource(
            if (correct) R.drawable.bg_calc_feedback_right else R.drawable.bg_calc_feedback_wrong
        )
        p.feedbackOverlay.setTextColor(
            ContextCompat.getColor(requireContext(), if (correct) R.color.fb_success else R.color.fb_danger)
        )
        p.feedbackOverlay.text = getString(
            if (correct) R.string.calc_feedback_right else R.string.calc_feedback_wrong
        )
        if (!correct && correctText != null) {
            p.tvExplanation.visibility = View.VISIBLE
            p.tvExplanation.text = getString(R.string.calc_feedback_answer_fmt, correctText)
        }
    }

    private fun advance() {
        cancelAutoNext()
        if (index + 1 >= questions.size) {
            finish()
            return
        }
        index += 1
        feedback = null
        questionStartedAt = SystemClock.elapsedRealtime()
        renderQuestion()
        startTicker()
    }

    private fun finish() {
        cancelAutoNext()
        stopTicker()
        val answered = answers.size
        val correct = answers.count { it.isCorrect }
        val totalMs = answers.sumOf { it.durationMs }
        val totalSeconds = totalMs / 1000
        val kind = basicKind ?: CalculationKind.TWO_DIGIT_ADD_SUB
        val title = if (kind.isCustom) customTitle.ifBlank { getString(kind.titleRes) } else getString(kind.titleRes)
        val evaluation = evaluateSession(correct, answered, totalSeconds, timeTargetsOf(kind))
        val wrong = answered - correct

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
                answers = answers.toList()
            )
        )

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
            onOk = { resetToSetup() },
            onCancel = { exitToSettings() }
        )
    }

    private fun exitPractice() {
        cancelAutoNext()
        if (answers.isEmpty()) {
            exitToSettings()
            return
        }
        FbDialog.confirm(
            context = requireContext(),
            message = getString(R.string.calc_exit_confirm),
            okText = getString(R.string.calc_exit),
            onOk = { exitToSettings() }
        )
    }

    private fun exitToSettings() {
        cancelAutoNext()
        stopTicker()
        if (isAdded) parentFragmentManager.popBackStack()
    }

    private fun restart() {
        cancelAutoNext()
        val kind = basicKind ?: return
        val count = currentCount()
        val list = generator.generate(kind, count, customSpec)
        stopTicker()
        questions.clear()
        questions.addAll(list)
        answers.clear()
        index = 0
        input = StringBuilder()
        feedback = null
        accumulatedMs = 0L
        questionStartedAt = SystemClock.elapsedRealtime()
        renderQuestion()
        startTicker()
    }

    private fun resetToSetup() {
        cancelAutoNext()
        stopTicker()
        questions.clear()
        answers.clear()
        index = 0
        input = StringBuilder()
        feedback = null
        accumulatedMs = 0L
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
        if (questions.isEmpty()) return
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

    // ---------------------------------------------------------------- 屏幕切换与工具

    private fun showScreen(next: Screen) {
        _binding ?: return
        screen = next
        binding.setupView.root.visibility = if (next == Screen.SETUP) View.VISIBLE else View.GONE
        binding.practiceView.root.visibility = if (next == Screen.PRACTICE) View.VISIBLE else View.GONE
        binding.titleBar.clearActions()
        if (next == Screen.SETUP) {
            binding.titleBar.setTitle(getString(R.string.calc_basic_title))
        } else {
            val kind = basicKind
            binding.titleBar.setTitle(
                when {
                    kind == null -> getString(R.string.calc_basic_title)
                    kind.isCustom -> customTitle.ifBlank { getString(kind.titleRes) }
                    else -> getString(kind.titleRes)
                }
            )
            binding.titleBar.addTextAction(getString(R.string.calc_restart)) { restart() }
            binding.titleBar.addTextAction(getString(R.string.calc_exit)) { exitPractice() }
        }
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
        super.onDestroyView()
        _binding = null
    }

    private companion object {
        const val PREFS_NAME = "calc_prefs"
        const val KEY_KEYBOARD = "keyboard_mode"
        const val KEY_PEN_MODE = "is_pen_mode"
        const val TICK_MS = 250L
        const val AUTO_NEXT_DELAY_MS = 600L
        const val MAX_EXPORT = 75
    }
}
