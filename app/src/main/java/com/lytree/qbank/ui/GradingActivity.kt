package com.lytree.qbank.ui

import com.lytree.qbank.ui.render.MathRenderer
import com.lytree.qbank.ui.widget.FbDialog

import androidx.appcompat.app.AppCompatActivity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.annotation.ColorRes
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.lytree.qbank.R
import com.lytree.qbank.data.ai.AiException
import com.lytree.qbank.data.ai.AiGradingClient
import com.lytree.qbank.data.ai.AiGradingRequest
import com.lytree.qbank.data.ai.AiSuggestion
import com.lytree.qbank.data.ai.AiSettingsStore
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.GradingSpec
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.data.model.ReviewStatus
import com.lytree.qbank.databinding.ActivityGradingBinding
import com.lytree.qbank.engine.GradingDraft
import com.lytree.qbank.engine.GradingWorkspace
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 交卷后的人工评分台。只写 record_answers 的人工确认字段；AI 建议仅展示，绝不自动确认。
 * 支持 0、半分、满分和量表逐维输入，所有操作均可点按完成。
 */
class GradingActivity : AppCompatActivity() {
    private lateinit var b: ActivityGradingBinding
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var recordId = 0L
    private var results: List<AnswerResult> = emptyList()
    private var allResults: List<AnswerResult> = emptyList()
    private var index = 0
    private val drafts = HashMap<Long, GradingDraft>()
    private var bindingInputs = false
    private var aiJob: Job? = null
    private var applyingAi: AiSuggestion? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        b = ActivityGradingBinding.inflate(layoutInflater)
        setContentView(b.root)
        recordId = intent.getLongExtra(EXTRA_RECORD_ID, 0L)
        index = intent.getIntExtra(EXTRA_INDEX, 0).coerceAtLeast(0)
        if (recordId <= 0L) {
            finish()
            return
        }
        b.titleBar.setTitle("人工评分")
        b.titleBar.onBack = { finish() }
        b.checkIncludeMaterial.isChecked = AiSettingsStore(this).load().sendMaterialByDefault
        b.btnAiRequest.setOnClickListener {
            if (aiJob?.isActive == true) {
                aiJob?.cancel()
                aiJob = null
                b.btnAiRequest.isEnabled = true
                b.btnAiRequest.text = "请求 AI 初评"
                Toast.makeText(this, "已取消 AI 请求", Toast.LENGTH_SHORT).show()
            } else if (ready()) {
                requestAi()
            }
        }
        b.btnAiBatch.setOnClickListener {
            if (aiJob?.isActive == true) {
                aiJob?.cancel()
                aiJob = null
                b.tvAiBatchProgress.text = "正在取消批量请求…"
            } else {
                confirmBatchAi()
            }
        }
        b.btnApplyAi.setOnClickListener { if (ready()) applyingAi?.let(::applySuggestion) }
        b.btnZero.setOnClickListener { if (ready()) setQuick(0.0) }
        b.btnHalf.setOnClickListener { if (ready()) setQuick(current().full / 2.0) }
        b.btnFull.setOnClickListener { if (ready()) setQuick(current().full) }
        b.btnPrevious.setOnClickListener { if (ready()) move(-1) }
        b.btnSaveNext.setOnClickListener { if (ready()) saveAndNext() }
        b.btnWithdraw.setOnClickListener { if (ready()) withdraw() }
        b.btnOpenReview.setOnClickListener { if (ready()) openCurrentReview() }
        applyInsets()
        load()
    }

    private fun load() {
        scope.launch {
            val record = withContext(Dispatchers.IO) { QBankDb.get(this@GradingActivity).getRecord(recordId) }
            if (record == null || isFinishing || isDestroyed) {
                Toast.makeText(this@GradingActivity, "评分记录不存在", Toast.LENGTH_SHORT).show()
                finish()
                return@launch
            }
            allResults = record.results
            results = if (intent.getBooleanExtra(EXTRA_PENDING_ONLY, false)) {
                GradingWorkspace.pendingOnly(record)
            } else {
                GradingWorkspace.gradable(record)
            }
            if (results.isEmpty()) {
                Toast.makeText(this@GradingActivity, "没有需要评分的已作答主观题", Toast.LENGTH_SHORT).show()
                finish()
                return@launch
            }
            index = index.coerceIn(0, results.lastIndex)
            results.forEach { r -> drafts.putIfAbsent(r.question.id, GradingDraft.from(r)) }
            render()
        }
    }

    private fun current(): AnswerResult = results[index]

    private fun ready(): Boolean = results.isNotEmpty() && index in results.indices

    private fun draft(): GradingDraft = drafts.getValue(current().question.id)

    private fun render() {
        val r = current()
        val q = r.question
        val d = draft()
        bindingInputs = true
        b.tvProgress.text = "第 ${index + 1}/${results.size} 题 · 题号 ${q.id}"
        val confirmed = r.reviewStatus == ReviewStatus.CONFIRMED.code && r.selfEarned != null
        b.tvStatus.text = when {
            confirmed -> "已确认 ${GradingDraft.fmt(r.selfEarned ?: 0.0)}/${GradingDraft.fmt(r.full)}；可修改或撤回"
            r.pendingReview -> "待人工确认；未确认前总分按暂计显示"
            else -> "参考答案如下，请人工判定"
        }
        bindMathText(
            plain = b.tvStem,
            rich = b.stemRich,
            text = q.stem.ifBlank { q.material.take(800) },
            colorRes = R.color.fb_text_title,
            fontSp = 16f,
            lineSpacingDp = 4f,
        )
        b.tvMyAnswer.text = r.userAnswer.ifBlank { "（未输入文字；请返回题目解析查看手写）" }
        val reference = if (q.answer.isNotBlank()) {
            "参考答案 / 评分要点\n${q.answer}" +
                if (q.keywords.isNotBlank()) "\n关键词（仅提示）：${q.keywords}" else ""
        } else {
            ""
        }
        bindMathText(
            plain = b.tvReference,
            rich = b.referenceRich,
            text = reference,
            colorRes = R.color.fb_text_tertiary,
            fontSp = 14f,
            lineSpacingDp = 4f,
        )
        val suggestion = r.aiSuggestionJson
        applyingAi = suggestion?.takeIf { it.isNotBlank() }?.let {
            runCatching { AiSuggestion.fromStoredJson(it) }.getOrNull()
        }
        b.tvAiSuggestion.visibility = if (applyingAi == null) View.GONE else View.VISIBLE
        applyingAi?.let { ai ->
            val covered = ai.covered.joinToString("、").ifBlank { "无" }
            val missing = ai.missing.joinToString("、").ifBlank { "无" }
            val uncertainty = when (ai.uncertainty.code) {
                "low" -> "低"
                "medium" -> "中"
                else -> "高"
            }
            val pointEvidence = if (ai.evidence.isEmpty()) "没有有效评分证据，请重新初评。"
                else ai.evidence.joinToString("\n\n") { point ->
                    val status = when (point.status) { "covered" -> "命中"; "partial" -> "部分命中"; else -> "未命中" }
                    val quote = if (point.quote.isBlank()) "无原文证据" else "原文：${point.quote}" +
                        if (!r.userAnswer.contains(point.quote)) "（当前作答中未找到，请核对）" else ""
                    "${point.text} · $status ${GradingDraft.fmt(point.score)}/${GradingDraft.fmt(point.maxScore)}\n$quote\n${point.reason}"
                }
            b.tvAiSuggestion.text = "AI 初评建议：${GradingDraft.fmt(ai.suggestedScore)}/${GradingDraft.fmt(ai.fullScore)}" +
                "（不确定度：$uncertainty）\n理由：${ai.reason}\n已覆盖：$covered\n缺失：$missing\n" +
                "逐点评价：\n$pointEvidence\n\n仅供参考，未计入最终分，也不会自动确认。"
        }
        b.btnApplyAi.visibility = if (applyingAi != null) View.VISIBLE else View.GONE
        b.btnAiRequest.isEnabled = aiJob?.isActive != true && r.pendingReview
        b.btnAiRequest.text = if (aiJob?.isActive == true) "AI 请求中…" else "重新请求 AI 初评"
        b.tvFullScore.text = "/ ${GradingDraft.fmt(r.full)} 分"
        b.editScore.setText(d.scoreText)
        b.editScore.visibility = if (d.isRubric) View.GONE else View.VISIBLE
        b.scoreRow.visibility = if (d.isRubric) View.GONE else View.VISIBLE
        b.quickScores.visibility = if (d.isRubric) View.GONE else View.VISIBLE
        b.rubricBox.removeAllViews()
        b.rubricBox.visibility = if (d.isRubric) View.VISIBLE else View.GONE
        if (d.isRubric) renderRubric(d)
        b.tvError.visibility = View.GONE
        b.btnPrevious.isEnabled = index > 0
        b.btnPrevious.alpha = if (index > 0) 1f else 0.45f
        b.btnSaveNext.text = if (index == results.lastIndex) "保存并完成" else "保存并下一题"
        b.btnWithdraw.visibility = if (confirmed) View.VISIBLE else View.GONE
        bindingInputs = false
    }

    private fun renderRubric(d: GradingDraft) {
        val ctx = this
        val title = TextView(ctx).apply {
            text = "评分量表（各维度合计为最终分）"
            setTextColor(ContextCompat.getColor(ctx, R.color.fb_text_title))
            textSize = 14f
            paint.isFakeBoldText = true
        }
        b.rubricBox.addView(title)
        d.rubric.forEach { dimension ->
            val label = TextView(ctx).apply {
                text = "${dimension.text.ifBlank { dimension.id }}（上限 ${GradingDraft.fmt(dimension.maxScore)}）"
                setTextColor(ContextCompat.getColor(ctx, R.color.fb_text_body))
                textSize = 13f
                setPadding(0, dp(10), 0, dp(4))
            }
            b.rubricBox.addView(label)
            val input = EditText(ctx).apply {
                hint = "0–${GradingDraft.fmt(dimension.maxScore)}"
                inputType = android.text.InputType.TYPE_CLASS_NUMBER or android.text.InputType.TYPE_NUMBER_FLAG_DECIMAL
                minLines = 1
                maxLines = 1
                minHeight = dp(48)
                background = ContextCompat.getDrawable(ctx, R.drawable.bg_fb_note)
                setPadding(dp(12), 0, dp(12), 0)
                setText(d.dimensionTexts[dimension.id].orEmpty())
                addTextChangedListener(object : SimpleTextWatcher() {
                    override fun afterTextChanged(s: Editable?) {
                        if (bindingInputs) return
                        updateDraft(d.copy(dimensionTexts = d.dimensionTexts + (dimension.id to s?.toString().orEmpty())))
                    }
                })
            }
            b.rubricBox.addView(input, LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        }
        val total = TextView(ctx).apply {
            text = "当前合计：${GradingDraft.fmt(d.total())} / ${GradingDraft.fmt(d.maxScore)}"
            setTextColor(ContextCompat.getColor(ctx, R.color.fb_primary))
            textSize = 14f
            setPadding(0, dp(10), 0, 0)
        }
        b.rubricBox.addView(total)
    }

    private fun requestAi() {
        val r = current()
        if (!r.pendingReview) return
        val q = r.question
        val grading = GradingSpec.fromJson(q.gradingJson)
        val response = ResponseSpec.fromJson(q.responseJson)
        val request = AiGradingRequest.fromQuestion(
            question = q,
            userAnswer = r.userAnswer,
            gradingSpec = grading,
            responseSpec = response,
            includeSharedMaterial = b.checkIncludeMaterial.isChecked
        ).copy(fullScore = r.full)
        try {
            request.validate()
        } catch (e: AiException) {
            Toast.makeText(this, e.message, Toast.LENGTH_LONG).show()
            return
        }
        FbDialog.confirm(
            context = this,
            title = "确认发送本题内容？",
            message = "仅发送当前题。API Key 不会显示在预览中；AI 结果只作为建议。\n\n" +
                request.previewText(),
            okText = "发送",
            cancelText = "取消",
            onOk = { executeAi(r, request) },
        )
    }

    private fun executeAi(r: AnswerResult, request: AiGradingRequest) {
        if (aiJob?.isActive == true) return
        val questionId = r.question.id
        val startedAt = System.currentTimeMillis()
        b.btnAiRequest.isEnabled = false
        b.btnAiRequest.text = "AI 请求中…"
        aiJob = scope.launch {
            try {
                val store = AiSettingsStore(this@GradingActivity)
                val settings = withContext(Dispatchers.IO) { store.load() }
                val suggestion = if (settings.useServerGateway) {
                    com.lytree.qbank.data.ai.CloudAi(this@GradingActivity)
                        .grade(request, r.question.gid)
                } else {
                    val apiKey = withContext(Dispatchers.IO) { store.loadApiKey() }
                    settings.validateForRequest()
                    if (apiKey.isNullOrBlank()) throw com.lytree.qbank.data.ai.AiNotConfigured()
                    AiGradingClient(this@GradingActivity, settings, apiKey)
                        .request(request, requestedAt = startedAt)
                }
                if (!ready() || isFinishing || current().question.id != questionId) return@launch
                val json = suggestion.toJsonString()
                withContext(Dispatchers.IO) {
                    val saved = QBankDb.get(this@GradingActivity).saveAiSuggestion(
                        recordId, questionId, json, suggestion.respondedAt, r.answerRev
                    )
                    if (!saved) throw IllegalStateException("作答已确认或版本已改变，请重新进入评分")
                }
                if (ready() && current().question.id == questionId) {
                    val updated = current().copy(aiSuggestionJson = json, answerRev = r.answerRev + 1)
                    results = results.map { if (it.question.id == questionId) updated else it }
                    allResults = allResults.map { if (it.question.id == questionId) updated else it }
                    render()
                    Toast.makeText(this@GradingActivity, "AI 建议已填入参考区，请人工核对", Toast.LENGTH_SHORT).show()
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: AiException) {
                if (ready() && current().question.id == questionId) {
                    b.btnAiRequest.isEnabled = true
                    b.btnAiRequest.text = "请求 AI 初评"
                }
                Toast.makeText(this@GradingActivity, e.message, Toast.LENGTH_LONG).show()
            } catch (e: Exception) {
                Toast.makeText(this@GradingActivity, "AI 请求失败，仍可完全离线人工评分", Toast.LENGTH_LONG).show()
                if (ready() && current().question.id == questionId) {
                    b.btnAiRequest.isEnabled = true
                    b.btnAiRequest.text = "请求 AI 初评"
                }
            }
        }
    }

    private fun confirmBatchAi() {
        val source = allResults.ifEmpty { results }
        val plan = com.lytree.qbank.engine.AiBatchPlanner.plan(
            source, b.checkIncludeMaterial.isChecked
        )
        if (plan.requestCount == 0) {
            val reason = plan.skipped.firstOrNull()?.second
            Toast.makeText(
                this,
                if (plan.skipped.isEmpty()) "没有待确认且尚未生成建议的主观题"
                else "没有可请求的题目：${reason.orEmpty()}",
                Toast.LENGTH_LONG
            ).show()
            return
        }
        val skippedText = if (plan.skipped.isEmpty()) "" else
            "\n\n跳过 ${plan.skipped.size} 题：空答案/纯手写、缺评分依据或规格无效，不会发送请求。"
        FbDialog.confirm(
            context = this,
            title = "批量 AI 初评",
            message = "将串行发送 ${plan.requestCount} 题，共 ${plan.requestCount} 次请求。" +
                "共享材料${if (b.checkIncludeMaterial.isChecked()) "会" else "不会"}随题发送。" +
                "任一请求失败即停止后续请求；可随时取消。结果只保存为建议，不会确认或修改最终分数。$skippedText",
            okText = "确认开始",
            cancelText = "取消",
            onOk = { executeBatchAi(plan) },
        )
    }

    private fun executeBatchAi(plan: com.lytree.qbank.engine.AiBatchPlanner.Plan) {
        if (aiJob?.isActive == true) return
        b.btnAiBatch.text = "取消批量初评"
        b.tvAiBatchProgress.visibility = View.VISIBLE
        b.tvAiBatchProgress.text = "准备请求 0/${plan.requestCount}"
        aiJob = scope.launch {
            try {
                val store = AiSettingsStore(this@GradingActivity)
                val settings = withContext(Dispatchers.IO) { store.load() }
                val client = if (settings.useServerGateway) null else {
                    val apiKey = withContext(Dispatchers.IO) { store.loadApiKey() }
                    settings.validateForRequest()
                    if (apiKey.isNullOrBlank()) throw com.lytree.qbank.data.ai.AiNotConfigured()
                    AiGradingClient(this@GradingActivity, settings, apiKey)
                }
                val cloud = com.lytree.qbank.data.ai.CloudAi(this@GradingActivity)
                val runner = com.lytree.qbank.engine.AiBatchRunner(
                    coroutineContext = coroutineContext,
                    request = { request ->
                        if (client != null) client.request(request)
                        else cloud.grade(request)
                    },
                    saveSuggestion = { item, suggestion ->
                        val json = suggestion.toJsonString()
                        withContext(Dispatchers.IO) {
                            val saved = QBankDb.get(this@GradingActivity).saveAiSuggestion(
                                recordId, item.result.question.id, json, suggestion.respondedAt, item.result.answerRev
                            )
                            if (!saved) throw IllegalStateException("记录或题目已不存在")
                        }
                        val updated = item.result.copy(aiSuggestionJson = json, answerRev = item.result.answerRev + 1)
                        allResults = allResults.map {
                            if (it.question.id == updated.question.id) updated else it
                        }
                        results = results.map {
                            if (it.question.id == updated.question.id) updated else it
                        }
                    }
                )
                val report = runner.run(plan) { done, total, _ ->
                    if (!isFinishing && !isDestroyed) {
                        b.tvAiBatchProgress.text = "已生成建议 $done/$total；可随时取消，不自动确认分数"
                    }
                }
                if (isFinishing || isDestroyed) return@launch
                if (report.stopped) {
                    val reason = report.error?.message ?: "请求中断"
                    Toast.makeText(
                        this@GradingActivity,
                        "已完成 ${report.succeeded} 题；在题号 ${report.failedQuestionId} 停止：$reason",
                        Toast.LENGTH_LONG
                    ).show()
                } else {
                    Toast.makeText(
                        this@GradingActivity,
                        "已完成 ${report.succeeded} 题 AI 建议，请逐题人工核对确认",
                        Toast.LENGTH_LONG
                    ).show()
                }
                render()
            } catch (e: kotlinx.coroutines.CancellationException) {
                if (!isFinishing && !isDestroyed) {
                    b.tvAiBatchProgress.text = "已取消；已完成的建议仍保留"
                }
                throw e
            } catch (e: AiException) {
                if (!isFinishing && !isDestroyed) Toast.makeText(this@GradingActivity, e.message, Toast.LENGTH_LONG).show()
            } catch (_: Exception) {
                if (!isFinishing && !isDestroyed) {
                    Toast.makeText(this@GradingActivity, "批量初评已停止，仍可离线人工评分", Toast.LENGTH_LONG).show()
                }
            } finally {
                if (!isFinishing && !isDestroyed) {
                    b.btnAiBatch.text = "批量初评（仅生成建议，可随时取消）"
                }
                aiJob = null
            }
        }
    }

    private fun applySuggestion(ai: AiSuggestion) {
        val d = draft()
        if (d.isRubric) {
            val values = d.rubric.associate { it.id to ai.dimensionScores[it.id] }
            if (values.values.any { it == null }) {
                Toast.makeText(this, "AI 建议缺少量表维度，请人工填写", Toast.LENGTH_LONG).show()
                return
            }
            val texts = d.rubric.associate { it.id to GradingDraft.fmt(values[it.id] ?: 0.0) }
            updateDraft(d.copy(dimensionTexts = texts))
        } else {
            updateDraft(d.copy(scoreText = GradingDraft.fmt(ai.suggestedScore)))
        }
        render()
        Toast.makeText(this, "仅填入人工评分输入框，尚未确认或保存", Toast.LENGTH_SHORT).show()
    }

    private fun setQuick(score: Double) {
        val d = draft()
        if (d.isRubric) return
        val text = GradingDraft.fmt(score)
        b.editScore.setText(text)
        b.editScore.setSelection(text.length)
        updateDraft(d.copy(scoreText = text))
    }

    private fun updateDraft(newDraft: GradingDraft) {
        drafts[current().question.id] = newDraft
    }

    private fun collectScoreInput() {
        if (!draft().isRubric) {
            updateDraft(draft().copy(scoreText = b.editScore.text?.toString().orEmpty()))
        }
    }

    private fun saveAndNext() {
        collectScoreInput()
        val d = draft()
        val error = d.validationError()
        if (error != null) {
            b.tvError.text = error
            b.tvError.visibility = View.VISIBLE
            return
        }
        val r = current()
        setSaving(true)
        scope.launch {
            val updated = withContext(Dispatchers.IO) {
                QBankDb.get(this@GradingActivity).confirmSubjectiveScore(
                    recordId, r.question.id, d.score(), d.rubricScores()
                )
            }
            setSaving(false)
            if (updated == null) {
                Toast.makeText(this@GradingActivity, "保存失败：记录不存在", Toast.LENGTH_SHORT).show()
                return@launch
            }
            // 用最新记录更新当前题状态；切到下一题时其它题的未保存草稿仍保留。
            results = updated.results.let { all ->
                val byId = all.associateBy { it.question.id }
                results.mapNotNull { byId[it.question.id] }
            }
            if (index < results.lastIndex) {
                index++
                hideKeyboard()
                render()
                b.scrollContent.scrollTo(0, 0)
            } else {
                Toast.makeText(this@GradingActivity, "评分已保存", Toast.LENGTH_SHORT).show()
                setResult(RESULT_OK)
                finish()
            }
        }
    }

    private fun withdraw() {
        val r = current()
        setSaving(true)
        scope.launch {
            val updated = withContext(Dispatchers.IO) {
                QBankDb.get(this@GradingActivity).confirmSubjectiveScore(recordId, r.question.id, null)
            }
            setSaving(false)
            if (updated != null) {
                drafts[r.question.id] = GradingDraft.from(
                    updated.results.first { it.question.id == r.question.id }
                )
                val byId = updated.results.associateBy { it.question.id }
                results = results.mapNotNull { byId[it.question.id] }
                render()
                Toast.makeText(this@GradingActivity, "已撤回确认", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun openCurrentReview() {
        val qid = current().question.id
        val originalIndex = allResults.indexOfFirst { it.question.id == qid }.coerceAtLeast(0)
        startActivity(
            Intent(this, QuestionReviewActivity::class.java)
                .putExtra(QuestionReviewActivity.EXTRA_RECORD_ID, recordId)
                .putExtra(QuestionReviewActivity.EXTRA_START, originalIndex)
        )
    }

    private fun move(delta: Int) {
        collectScoreInput()
        val target = (index + delta).coerceIn(0, results.lastIndex)
        if (target == index) return
        index = target
        hideKeyboard()
        render()
        b.scrollContent.scrollTo(0, 0)
    }

    private fun setSaving(saving: Boolean) {
        b.btnSaveNext.isEnabled = !saving
        b.btnWithdraw.isEnabled = !saving
        b.btnPrevious.isEnabled = !saving && index > 0
    }

    private fun hideKeyboard() {
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        imm?.hideSoftInputFromWindow(b.root.windowToken, 0)
    }

    private fun applyInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(b.root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            b.bottomBar.setPadding(
                b.bottomBar.paddingLeft, b.bottomBar.paddingTop, b.bottomBar.paddingRight,
                maxOf(bars.bottom, ime.bottom) + dp(8)
            )
            insets
        }
        ViewCompat.requestApplyInsets(b.root)
    }

    /**
     * 题干 / 参考答案里可能带 `$...$` 公式：含公式时改用 [MathRenderer]，纯文本仍走原来的 TextView。
     * 两条路径字号、行距、字色一致，切换不跳版；空文本两边都隐藏。
     */
    private fun bindMathText(
        plain: TextView,
        rich: LinearLayout,
        text: String,
        @ColorRes colorRes: Int,
        fontSp: Float,
        lineSpacingDp: Float,
    ) {
        rich.removeAllViews()
        if (text.isNotBlank() && MathRenderer.containsFormula(text)) {
            plain.visibility = View.GONE
            plain.text = ""
            val view = MathRenderer.buildParagraph(this, text, false, fontSp, lineSpacingDp, colorRes)
            // 公式 Span 没有文字层，读屏仍需要原始 TeX
            view.contentDescription = text
            rich.addView(view)
            rich.visibility = View.VISIBLE
            return
        }
        rich.visibility = View.GONE
        plain.visibility = if (text.isBlank()) View.GONE else View.VISIBLE
        plain.text = text
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    override fun onDestroy() {
        aiJob?.cancel()
        scope.cancel()
        super.onDestroy()
    }

    abstract class SimpleTextWatcher : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
    }

    companion object {
        const val EXTRA_RECORD_ID = "grading_record_id"
        const val EXTRA_INDEX = "grading_index"
        const val EXTRA_PENDING_ONLY = "grading_pending_only"

        fun intent(context: Context, recordId: Long, index: Int = 0, pendingOnly: Boolean = false): Intent =
            Intent(context, GradingActivity::class.java)
                .putExtra(EXTRA_RECORD_ID, recordId)
                .putExtra(EXTRA_INDEX, index)
                .putExtra(EXTRA_PENDING_ONLY, pendingOnly)
    }
}
