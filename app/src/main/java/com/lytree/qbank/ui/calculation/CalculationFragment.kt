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
import com.lytree.qbank.ui.widget.FbDialog
import com.lytree.qbank.ui.widget.FbTitleBar
import com.lytree.qbank.ui.recite.RecitePage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Locale
import kotlin.math.roundToInt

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
        var accumulatedMs = 0L
        var questionStartedAt = 0L
        var completed = false
        var sessionGid = ""
        var finishedAt = 0L
        var studyOwner: com.lytree.qbank.data.db.StudyStore.Owner? = null
        internal var replayGroups:List<CalculationReplay.Group> = emptyList()
        internal var replayIndex=0
        var planStarted=false
        var plannedCount=0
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
            val planned=arguments?.getInt("plan_count",0)?:0
            if(planned>0 && !state.planStarted) { state.planStarted=true; state.plannedCount=planned.coerceIn(1,100); start() }
        } else {
            showScreen(Screen.PRACTICE)
            renderQuestion()
            if (state.completed) finish() else startTicker()
        }
    }

    // ---------------------------------------------------------------- 选择页

    private fun bindSetup() {
        val s = binding.setupView
        s.penRow.setOnClickListener { s.swPen.performClick() }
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
        s.btnHistory.setOnClickListener { CalcDialogs.showHistory(requireContext(), historyStore,::startReplay) }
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

        val kindTolerance = kindTolerance(state.basicKind)
        s.tvKindTolerance.visibility = if (kindTolerance != null) View.VISIBLE else View.GONE
        if (kindTolerance != null) s.tvKindTolerance.text = toleranceLabel(kindTolerance)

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
        if(state.plannedCount>0)state.plannedCount else if (state.sessionSize == SessionSize.CUSTOM) state.customCount else state.sessionSize.fixedCount

    private fun start() {
        state.replayGroups=emptyList()
        state.replayIndex=0
        val kind=state.basicKind
        val count=currentCount()
        begin(generator.generate(kind,count,state.customSpec))
    }

    private fun startReplay(groups:List<CalculationReplay.Group>) {
        if(groups.isEmpty())return
        state.replayGroups=groups
        state.replayIndex=0
        state.plannedCount=0
        startReplayGroup()
    }

    private fun startReplayGroup() {
        val group=state.replayGroups.getOrNull(state.replayIndex) ?: return resetToSetup()
        val store=com.lytree.qbank.data.db.StudyStore(com.lytree.qbank.data.db.QBankDb.get(requireContext()).readableDatabase)
        val owner=com.lytree.qbank.data.db.StudyStore.currentOwner(requireContext())
        if(state.studyOwner!=null && state.studyOwner!=owner || store.row(owner,group.rootGid)?.deleted!=false) {
            toast("原题来源已删除或账号已切换，不再创建重练")
            resetToSetup()
            return
        }
        state.basicKind=StudyCalculationCodec.parseKind(group.kind)
        begin(group.roots.map(StudyCalculationCodec::replayQuestion))
    }

    private fun restartCurrent() {
        if(state.replayGroups.isNotEmpty())startReplayGroup() else start()
    }

    private fun begin(list:List<BasicQuestion>) {
        if(list.isEmpty())return
        stopTicker()
        state.completed=false
        state.sessionGid=java.util.UUID.randomUUID().toString()
        state.finishedAt=0L
        state.studyOwner=com.lytree.qbank.data.db.StudyStore.currentOwner(requireContext())
        state.questions.clear()
        state.questions.addAll(list)
        state.answers.clear()
        state.index=0
        state.input=StringBuilder()
        state.accumulatedMs=0L
        state.questionStartedAt=SystemClock.elapsedRealtime()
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
        p.keyConfirm.setOnClickListener { submit() }
        p.keyAnnotate.setOnClickListener { setAnnotateMode(p.penBoard.visibility != View.VISIBLE) }
        p.penClear.setOnClickListener { p.penBoard.clear() }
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
        if (text == "." && state.input.contains('.')) return
        if (state.input.length >= 12) return
        state.input.append(text)
        updateEcho()
    }

    private fun toggleSign() {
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
        if(state.replayGroups.isNotEmpty())p.tvProgress.append(" · 原题重练 ${state.replayIndex+1}/${state.replayGroups.size} 组")
        p.tvPrompt.text = q.display
        p.tvTolerance.text = toleranceLabel(q.tolerance)
        p.tvTolerance.visibility = View.VISIBLE
        p.keyConfirm.setText(
            if (state.index == state.questions.lastIndex) R.string.calc_submit else R.string.calc_key_confirm
        )
        setAnnotateMode(false)

        val targets = q.targets
        val replayRoot=state.replayGroups.getOrNull(state.replayIndex)?.roots?.getOrNull(state.index)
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
        if(replayRoot!=null) {
            p.tvTargets.visibility=View.VISIBLE
            p.tvTargets.text=replayRoot.rootItem.optLong("targetMs",0).takeIf{it>0}?.let{"原题限时 $it ms"}?:"原题未设限"
        }
        p.tvHint.visibility = if (q.percentInput) View.VISIBLE else View.GONE
        if (q.percentInput) p.tvHint.text = getString(R.string.calc_targets_percent)

        updateEcho()
        applyKeyboardOrder()
    }

    /** 题面手写标注：进入时清空上一题笔迹，只影响当前题 */
    private fun setAnnotateMode(enabled: Boolean) {
        _binding ?: return
        val p = binding.practiceView
        p.penBoard.clear()
        p.penBoard.visibility = if (enabled) View.VISIBLE else View.GONE
        p.penClear.visibility = if (enabled) View.VISIBLE else View.GONE
        p.keyAnnotate.setText(if (enabled) R.string.calc_annotate_done else R.string.calc_annotate)
    }

    private fun submit(skip: Boolean = false) {
        if (state.answers.size > state.index) { finish(); return }
        if (!skip && state.input.none { it.isDigit() }) return
        val q = state.questions.getOrNull(state.index) ?: return
        val duration = SystemClock.elapsedRealtime() - state.questionStartedAt
        state.accumulatedMs += duration
        val raw = if (skip) "" else state.input.toString()
        state.answers.add(
            BasicAnswerRecord(
                question = q,
                userAnswer = if (raw.isBlank()) getString(R.string.calc_unanswered) else raw,
                isCorrect = CalculationJudge.judge(raw, q),
                durationMs = duration,
                skipped = skip,
                correctKnown = !skip,
                correctDisplay = state.replayGroups.getOrNull(state.replayIndex)?.roots?.getOrNull(state.index)?.rootItem?.getJSONObject("parameters")?.optString("correctAnswer")?.takeIf{it.isNotBlank()},
                targetMs = state.replayGroups.getOrNull(state.replayIndex)?.roots?.getOrNull(state.index)?.rootItem?.let{if(it.isNull("targetMs"))null else it.getLong("targetMs")} ?: if(state.replayGroups.isEmpty())q.targets?.pass?.times(1000)?.let{Math.round(it)} else null
            )
        )
        advance()
    }

    private fun advance() {
        if (state.index + 1 >= state.questions.size) {
            finish()
            return
        }
        state.index += 1
        state.input.clear()
        state.questionStartedAt = SystemClock.elapsedRealtime()
        renderQuestion()
    }

    private fun finish() {
        stopTicker()
        val answered = state.answers.count{!it.skipped}
        val correct = state.answers.count { !it.skipped && it.isCorrect }
        val totalMs = state.answers.sumOf { it.durationMs }
        val totalSeconds = totalMs / 1000
        val kind = state.basicKind
        val title = if (kind.isCustom) state.customTitle.ifBlank { getString(kind.titleRes) } else getString(kind.titleRes)
        val replayGroup=state.replayGroups.getOrNull(state.replayIndex)
        val targets=if(state.answers.all{it.question.targets==state.answers.firstOrNull()?.question?.targets})state.answers.firstOrNull()?.question?.targets else null
        val evaluation=if(answered!=state.answers.size || replayGroup!=null)Evaluation.KEEP_GOING else evaluateSession(correct,answered,totalSeconds,targets)
        val wrong = answered - correct

        if (!state.completed) {
            if(state.finishedAt == 0L) state.finishedAt = System.currentTimeMillis()
            val context = requireContext()
            val owner = checkNotNull(state.studyOwner)
            val payload=if(replayGroup!=null) StudyCalculationCodec.encodeReplay(state.sessionGid,state.finishedAt,replayGroup,state.answers.toList())
                else StudyCalculationCodec.encode(state.sessionGid,state.finishedAt,kind,title,state.sessionSize.name.lowercase(Locale.ROOT),state.answers.toList())
            try {
                com.lytree.qbank.data.db.StudyStore(com.lytree.qbank.data.db.QBankDb.get(context).writableDatabase)
                    .complete(owner, state.sessionGid, payload)
            } catch (_: Exception) {
                toast("速算未保存，请重试提交。结果仍在本机当前页面。")
                return
            }
            state.completed = true
            com.lytree.qbank.data.cloud.StudySyncCoordinator.request(context)
        }

        CalcDialogs.showResult(
            context = requireContext(),
            answers = state.answers.toList(),
            correct = correct,
            wrong = wrong,
            timeSeconds = totalSeconds,
            evaluation = evaluation,
            onAgain = { if (_binding != null) {
                if(replayGroup!=null){ if(state.replayIndex<state.replayGroups.lastIndex)state.replayIndex++;startReplayGroup() }
                else if(state.plannedCount>0)resetToSetup() else start()
            } },
            onBack = { if (_binding != null) resetToSetup() },
            againLabel = if(replayGroup!=null){ if(state.replayIndex<state.replayGroups.lastIndex)"继续下一组" else "再次重练原题" } else if(state.plannedCount>0)"返回训练设置" else null
        )
    }

    private fun exitPractice() = confirmChange(R.string.calc_exit_confirm, R.string.calc_exit, ::resetToSetup)

    private fun confirmChange(message: Int, action: Int, proceed: () -> Unit) {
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
                    state.questionStartedAt += SystemClock.elapsedRealtime() - pausedAt
                    startTicker()
                }
            }
        )
    }

    private fun resetToSetup() {
        stopTicker()
        state.completed = false
        state.replayGroups=emptyList();state.replayIndex=0;state.plannedCount=0
        state.sessionGid = ""
        state.finishedAt = 0L
        state.studyOwner = null
        state.questions.clear()
        state.answers.clear()
        state.index = 0
        state.input = StringBuilder()
        state.accumulatedMs = 0L
        setAnnotateMode(false)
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
        val totalMs = state.accumulatedMs + (SystemClock.elapsedRealtime() - state.questionStartedAt)
        binding.practiceView.tvTimer.text = formatHms(totalMs / 1000)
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
                confirmChange(R.string.calc_restart_confirm, R.string.calc_restart, ::restartCurrent)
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

    private fun toleranceLabel(tolerance: CalcTolerance): String = when (tolerance) {
        CalcTolerance.Exact -> getString(R.string.calc_tolerance_exact)
        is CalcTolerance.Percent -> getString(
            R.string.calc_tolerance_percent_fmt,
            (tolerance.ratio * 100).roundToInt()
        )
    }

    private fun kindTolerance(kind: CalculationKind): CalcTolerance? = when (kind) {
        CalculationKind.THREE_BY_ONE_DIV -> CalcTolerance.Percent(0.01)
        CalculationKind.THREE_BY_TWO_DIV,
        CalculationKind.FIVE_BY_THREE_DIV,
        CalculationKind.THREE_BY_FOUR_DIV -> CalcTolerance.Percent(0.03)

        CalculationKind.MULTIPLY_ESTIMATE -> CalcTolerance.Percent(0.05)
        CalculationKind.CUSTOM_STANDARD -> null
        else -> CalcTolerance.Exact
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
        stopTicker()
        sharedBar = null
        super.onDestroyView()
        _binding = null
    }

    private companion object {
        const val PREFS_NAME = "calc_prefs"
        const val KEY_KEYBOARD = "keyboard_mode"
        const val KEY_PEN_MODE = "is_pen_mode"
        const val TICK_MS = 250L
        const val MAX_EXPORT = 75
    }
}
