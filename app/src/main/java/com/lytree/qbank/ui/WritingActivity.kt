package com.lytree.qbank.ui

import com.lytree.qbank.ui.exam.EnglishInput
import com.lytree.qbank.ui.exam.GridPaperDrawable
import com.lytree.qbank.ui.exam.LongTextAnswer
import com.lytree.qbank.ui.exam.LongTextRules
import com.lytree.qbank.ui.exam.PaperTextConfig
import com.lytree.qbank.ui.render.MathRenderer
import com.lytree.qbank.ui.render.MaterialRenderer
import com.lytree.qbank.ui.exam.WritingReadingState

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.lytree.qbank.R
import com.lytree.qbank.data.db.DbWrites
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.databinding.ActivityWritingBinding
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 全屏长文写作。文本先写回调用方提供的内存 state，再由 ExamActivity 的 500ms
 * 防抖落库；本页只在暂停/返回时发一次草稿广播，并在异常退出前保留 onSaveInstanceState。
 */
class WritingActivity : AppCompatActivity() {

    private lateinit var b: ActivityWritingBinding
    private lateinit var question: Question
    private lateinit var rules: LongTextRules
    private var recordId: Long = 0L
    private var paperId: Long = 0L
    private var scopeKey: String = ""
    private var number: Int = 0
    private var night: Boolean = false
    private var fontScale: Float = 1f
    private var paperProfile: String = ""
    private var initialText: String = ""
    private var currentText: String = ""
    private var rejecting = false
    private var restored = false
    private var closed = false
    private var readingKey = ""
    private var readingState = WritingReadingState()
    private var restoredUi: Bundle? = null
    private var hadReadingState = false
    private val activityScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        b = ActivityWritingBinding.inflate(layoutInflater)
        setContentView(b.root)
        setupBackNavigation()

        val qId = intent.getLongExtra(EXTRA_QUESTION_ID, 0L)
        recordId = intent.getLongExtra(EXTRA_RECORD_ID, 0L)
        paperId = intent.getLongExtra(EXTRA_PAPER_ID, 0L)
        scopeKey = intent.getStringExtra(EXTRA_SCOPE_KEY).orEmpty()
        number = intent.getIntExtra(EXTRA_NUMBER, 0)
        night = intent.getBooleanExtra(EXTRA_NIGHT, false)
        fontScale = intent.getFloatExtra(EXTRA_FONT_SCALE, 1f)
        paperProfile = intent.getStringExtra(EXTRA_PAPER_PROFILE).orEmpty()
        initialText = intent.getStringExtra(EXTRA_TEXT).orEmpty()
        val restoredText = savedInstanceState?.getString(KEY_TEXT)
        restored = restoredText != null
        currentText = restoredText ?: initialText
        restoredUi = savedInstanceState

        activityScope.launch {
            val loaded = withContext(Dispatchers.IO) {
                val db = QBankDb.get(this@WritingActivity)
                val frozen = if (recordId > 0L) db.sessionQuestions(recordId) else emptyList()
                WritingReadingState.selectQuestion(frozen, qId) { db.getQuestion(qId) }
            }
            if (loaded == null || isFinishing || isDestroyed) {
                Toast.makeText(this@WritingActivity, "本次作答题面不可用，原草稿未改动，请重新打开练习", Toast.LENGTH_SHORT).show()
                finish()
                return@launch
            }
            question = loaded
            rules = LongTextRules.forQuestion(
                question,
                PaperTextConfig.fromJson(intent.getStringExtra(EXTRA_PAPER_CONFIG))
                    .copy(paperProfile = paperProfile)
            )
            if (WritingReadingState.supports(paperProfile, question.subject)) {
                readingKey = WritingReadingState.key(recordId, paperId, scopeKey, question)
            }
            bindQuestion()
        }
    }

    private fun bindQuestion() {
        b.titleBar.setTitle(if (rules.mathTask) "解答 / 证明" else "全屏写作")
        b.titleBar.onBack = { finishWithResult() }
        b.titleBar.addTextAction("完成") { finishWithResult() }
        val summary = buildString {
            append("第 ").append(if (number > 0) number else question.id).append(" 题")
            if (question.stem.isNotBlank()) {
                append("\n")
                append(question.stem)
            } else if (readingKey.isEmpty() && question.material.isNotBlank()) {
                append("\n")
                append(question.material.take(500))
            }
        }
        b.stemRich.removeAllViews()
        if (MathRenderer.containsFormula(summary)) {
            // 数学解答 / 证明题的题干摘要常带公式：交给统一渲染入口，纯文本仍走原来的 TextView
            b.questionSummary.visibility = View.GONE
            b.questionSummary.text = ""
            val rich = MathRenderer.buildParagraph(
                this,
                summary,
                night,
                15f,
                4f,
                if (night) R.color.fb_night_text_body else R.color.fb_text_title
            )
            rich.contentDescription = "题干摘要：$summary"
            b.stemRich.addView(rich)
            b.stemRich.visibility = View.VISIBLE
        } else {
            b.stemRich.visibility = View.GONE
            b.questionSummary.visibility = View.VISIBLE
            b.questionSummary.text = summary
            b.questionSummary.contentDescription = "题干摘要：$summary"
        }
        b.requirement.text = LongTextAnswer.hint(rules)
        val english = EnglishInput.isEnglishQuestion(question, paperProfile)
        if (english) {
            b.writingEdit.hint = EnglishInput.writingPlaceholder()
            b.writingEdit.inputType = android.text.InputType.TYPE_CLASS_TEXT or
                android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE or
                android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        }
        if (rules.gridPaper) {
            val density = resources.displayMetrics.density
            val grid = GridPaperDrawable(
                rules.gridCols,
                b.writingEdit.lineHeight.coerceAtLeast((24 * density).toInt()),
                ContextCompat.getColor(this, if (night) R.color.fb_night_question_divider else R.color.fb_question_divider),
                ContextCompat.getColor(this, if (night) R.color.fb_night_note_bg else R.color.fb_note_bg)
            )
            b.writingEdit.background = grid
            b.writingEdit.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
                grid.updateRowHeight(b.writingEdit.lineHeight)
            }
        }
        b.writingEdit.setText(currentText)
        restoreReadingState()
        bindReadingMaterial()
        val selection = readingState.selection(currentText)
        b.writingEdit.setSelection(selection.first, selection.second)
        if (!restored && !hadReadingState) {
            b.writingEdit.requestFocus()
            b.writingEdit.post {
                val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
                imm?.showSoftInput(b.writingEdit, InputMethodManager.SHOW_IMPLICIT)
            }
        }

        b.writingEdit.addTextChangedListener(object : TextWatcher {
            private var before = ""
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {
                before = s?.toString().orEmpty()
            }
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                if (rejecting) return
                val candidate = s?.toString().orEmpty()
                if (!LongTextAnswer.acceptsEdit(before, candidate, rules)) {
                    rejecting = true
                    val start = b.writingEdit.selectionStart.coerceIn(0, before.length)
                    val end = b.writingEdit.selectionEnd.coerceIn(0, before.length)
                    b.writingEdit.setText(before)
                    b.writingEdit.setSelection(minOf(start, end), maxOf(start, end))
                    rejecting = false
                    Toast.makeText(this@WritingActivity, "已达${rules.unit}数上限 ${rules.maxChars} ${rules.unit}，本次输入未写入；请先精简", Toast.LENGTH_SHORT).show()
                    return
                }
                currentText = candidate
                renderCount()
                scheduleDraftSave()
            }
        })
        renderCount()

        b.btnSave.setOnClickListener {
            publishDraft()
            saveDraftNow(flush = true)
            Toast.makeText(this, "已保存到本次作答", Toast.LENGTH_SHORT).show()
        }
        b.btnKeyboard.setOnClickListener {
            b.writingEdit.requestFocus()
            val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
            imm?.showSoftInput(b.writingEdit, InputMethodManager.SHOW_IMPLICIT)
        }
        b.btnInk.setOnClickListener {
            if (recordId <= 0L) {
                Toast.makeText(this, "当前没有有效答题记录，暂时不能手写", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            publishDraft()
            closed = true
            val data = Intent().apply {
                putExtra(EXTRA_QUESTION_ID, question.id)
                putExtra(EXTRA_TEXT, currentText)
                putExtra(EXTRA_OPEN_INK, true)
            }
            setResult(RESULT_OK, data)
            finish()
        }
        b.btnUndoInk.visibility = View.GONE
        applyAppearance()
        applyInsets()
    }

    private fun applyAppearance() {
        val page = ContextCompat.getColor(this, if (night) R.color.fb_night_sheet_bg else R.color.fb_sheet_bg)
        val bar = ContextCompat.getColor(this, if (night) R.color.fb_night_bar else R.color.fb_bar_bg)
        val title = ContextCompat.getColor(this, if (night) R.color.fb_night_text else R.color.fb_text_title)
        val body = ContextCompat.getColor(this, if (night) R.color.fb_night_text_body else R.color.fb_text_body)
        val meta = ContextCompat.getColor(this, if (night) R.color.fb_night_text_meta else R.color.fb_text_meta)
        b.root.setBackgroundColor(page)
        b.titleBar.setBackgroundColor(bar)
        b.titleBar.applyNightMode(night)
        b.bottomBar.setBackgroundColor(bar)
        b.questionSummary.setTextColor(title)
        b.requirement.setTextColor(meta)
        b.btnReadingMaterial.setTextColor(ContextCompat.getColor(this, if (night) R.color.fb_night_text else R.color.fb_primary))
        b.writingEdit.setTextColor(body)
        b.writingEdit.textSize = 17f * fontScale
        b.questionSummary.textSize = 15f * fontScale
        b.requirement.textSize = 12f * fontScale
        b.charCount.textSize = 12f * fontScale
        b.charWarning.textSize = 12f * fontScale
    }

    private fun restoreReadingState() {
        if (readingKey.isEmpty()) return
        val prefs = getSharedPreferences("writing_reading_state", MODE_PRIVATE)
        val saved = prefs.getString(readingKey, null)
        val previous = WritingReadingState.decode(saved)
        hadReadingState = previous != null
        readingState = previous ?: WritingReadingState()
        val state = restoredUi
        if (state?.getString(KEY_READING_ID) == readingKey) {
            readingState = WritingReadingState.decode(state.getString(KEY_READING_STATE)) ?: readingState
        }
        restoredUi = null
    }

    private fun bindReadingMaterial() {
        if (readingKey.isEmpty() || question.material.isBlank()) return
        b.btnReadingMaterial.visibility = View.VISIBLE
        MaterialRenderer.render(this, b.readingMaterialContent, question.material, night, fontScale)
        fun applyReading() {
            b.readingMaterial.visibility = if (readingState.expanded) View.VISIBLE else View.GONE
            b.btnReadingMaterial.text = if (readingState.expanded) "收起原文材料" else "展开原文材料"
            if (readingState.expanded) {
                val position = readingState.materialY
                b.readingMaterial.post { b.readingMaterial.scrollTo(0, position) }
            }
        }
        b.btnReadingMaterial.setOnClickListener {
            if (readingState.expanded) saveReadingState()
            readingState = readingState.copy(expanded = !readingState.expanded)
            applyReading()
            if (!readingState.expanded) saveReadingState()
        }
        applyReading()
        b.scrollContent.post { b.scrollContent.scrollTo(0, readingState.writingY) }
    }

    private fun captureReadingState(): WritingReadingState {
        if (readingKey.isEmpty()) return readingState
        return readingState.copy(
            selectionStart = b.writingEdit.selectionStart,
            selectionEnd = b.writingEdit.selectionEnd,
            materialY = if (readingState.expanded && b.readingMaterial.isShown) b.readingMaterial.scrollY else readingState.materialY,
            writingY = b.scrollContent.scrollY,
            textFingerprint = WritingReadingState.textFingerprint(b.writingEdit.text?.toString().orEmpty()),
        )
    }

    private fun saveReadingState() {
        if (readingKey.isEmpty()) return
        readingState = captureReadingState()
        getSharedPreferences("writing_reading_state", MODE_PRIVATE).edit()
            .putString(readingKey, readingState.encode()).apply()
    }

    private fun renderCount() {
        if (!::rules.isInitialized) return
        val status = rules.status(currentText)
        b.charCount.text = LongTextAnswer.progressText(rules, status)
        b.charCount.setTextColor(
            ContextCompat.getColor(this, if (status.overMax) R.color.wrong else R.color.fb_text_meta)
        )
        val warning = LongTextAnswer.warningText(rules, status)
        b.charWarning.visibility = if (warning == null) View.GONE else View.VISIBLE
        b.charWarning.text = warning.orEmpty()
    }

    private fun applyInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(b.root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val bottom = maxOf(bars.bottom, ime.bottom)
            b.bottomBar.setPadding(
                b.bottomBar.paddingLeft,
                b.bottomBar.paddingTop,
                b.bottomBar.paddingRight,
                bottom + (8 * resources.displayMetrics.density).toInt()
            )
            b.scrollContent.setPadding(
                b.scrollContent.paddingLeft,
                b.scrollContent.paddingTop,
                b.scrollContent.paddingRight,
                (12 * resources.displayMetrics.density).toInt()
            )
            insets
        }
        ViewCompat.requestApplyInsets(b.root)
    }

    private val draftSaveRunnable = Runnable { saveDraftNow(flush = false) }

    private fun scheduleDraftSave() {
        if (!::question.isInitialized || paperId <= 0L) return
        b.root.removeCallbacks(draftSaveRunnable)
        b.root.postDelayed(draftSaveRunnable, DRAFT_DEBOUNCE_MS)
    }

    /** 只提交当前题的增量状态；mergeAnswers 防止覆盖其它题或分屏页的新答案。 */
    private fun saveDraftNow(flush: Boolean) {
        if (!::question.isInitialized || paperId <= 0L) return
        b.root.removeCallbacks(draftSaveRunnable)
        val q = question
        val text = currentText
        val now = System.currentTimeMillis()
        val state = AnswerState.text(q.id, text, AnswerState.KIND_SUBJECTIVE, now)
        val answers = mapOf(q.id to text)
        val states = mapOf(q.id to state)
        val scope = scopeKey
        DbWrites.submit {
            QBankDb.get(this).saveProgress(
                paperId = paperId,
                answers = answers,
                marked = emptySet(),
                elapsedSec = 0,
                scope = scope,
                answerStates = states,
                mergeAnswers = true,
                mergeMarked = true
            )
        }
        if (flush) DbWrites.flush()
    }

    /** 结果回传调用方；返回后 ExamActivity 再同步内存并统一更新答题数/记录。 */
    private fun publishDraft() {
        if (::question.isInitialized) {
            currentText = b.writingEdit.text?.toString() ?: currentText
        }
    }

    private fun finishWithResult() {
        if (closed) return
        closed = true
        publishDraft()
        val data = Intent().apply {
            putExtra(EXTRA_QUESTION_ID, if (::question.isInitialized) question.id else intent.getLongExtra(EXTRA_QUESTION_ID, 0L))
            putExtra(EXTRA_TEXT, currentText)
        }
        setResult(RESULT_OK, data)
        finish()
    }

    override fun onPause() {
        publishDraft()
        saveReadingState()
        saveDraftNow(flush = true)
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString(KEY_TEXT, b.writingEdit.text?.toString() ?: currentText)
        if (readingKey.isNotEmpty()) {
            outState.putString(KEY_READING_ID, readingKey)
            outState.putString(KEY_READING_STATE, captureReadingState().encode())
        }
        super.onSaveInstanceState(outState)
    }

    /** 返回键 = 交回草稿并结束（不再重写已废弃的 onBackPressed） */
    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = finishWithResult()
        })
    }

    override fun onDestroy() {
        if (!closed) publishDraft()
        activityScope.cancel()
        super.onDestroy()
    }

    companion object {
        const val EXTRA_QUESTION_ID = "writing_question_id"
        const val EXTRA_RECORD_ID = "writing_record_id"
        const val EXTRA_PAPER_ID = "writing_paper_id"
        const val EXTRA_SCOPE_KEY = "writing_scope_key"
        const val EXTRA_TEXT = "writing_text"
        const val EXTRA_PAPER_CONFIG = "writing_paper_config"
        const val EXTRA_OPEN_INK = "writing_open_ink"
        const val EXTRA_NUMBER = "writing_number"
        const val EXTRA_NIGHT = "writing_night"
        const val EXTRA_FONT_SCALE = "writing_font_scale"
        const val EXTRA_PAPER_PROFILE = "writing_paper_profile"
        private const val KEY_TEXT = "writing_saved_text"
        private const val KEY_READING_ID = "writing_reading_id"
        private const val KEY_READING_STATE = "writing_reading_state"
        private const val DRAFT_DEBOUNCE_MS = 500L

        fun intent(
            context: Context,
            question: Question,
            recordId: Long,
            paperId: Long,
            scopeKey: String,
            text: String,
            paperConfigJson: String?,
            number: Int,
            night: Boolean,
            fontScale: Float,
            paperProfile: String = ""
        ): Intent = Intent(context, WritingActivity::class.java).apply {
            putExtra(EXTRA_QUESTION_ID, question.id)
            putExtra(EXTRA_RECORD_ID, recordId)
            putExtra(EXTRA_PAPER_ID, paperId)
            putExtra(EXTRA_SCOPE_KEY, scopeKey)
            putExtra(EXTRA_TEXT, text)
            putExtra(EXTRA_PAPER_CONFIG, paperConfigJson)
            putExtra(EXTRA_NUMBER, number)
            putExtra(EXTRA_NIGHT, night)
            putExtra(EXTRA_FONT_SCALE, fontScale)
            putExtra(EXTRA_PAPER_PROFILE, paperProfile)
        }
    }
}
