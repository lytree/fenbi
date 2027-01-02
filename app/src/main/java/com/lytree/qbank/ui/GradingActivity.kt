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
import com.lytree.qbank.data.ai.AiReportMode
import com.lytree.qbank.data.ai.AiReportModeStore
import com.lytree.qbank.data.ai.AiCenterReportModeStore
import com.lytree.qbank.data.ai.AiSettings
import com.lytree.qbank.data.ai.CloudAi
import com.lytree.qbank.data.ai.PrivateAnswerPagesClient
import com.lytree.qbank.data.ai.AiInvalidRequest
import com.lytree.qbank.data.ai.AiRevisionConflict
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
    private var recordGid = ""
    private var writingSnapshotCompatible=false
    private var results: List<AnswerResult> = emptyList()
    private var allResults: List<AnswerResult> = emptyList()
    private var index = 0
    private val drafts = HashMap<Long, GradingDraft>()
    private val remoteConfirmBases = HashMap<Long, Int>()
    private var bindingInputs = false
    private var aiJob: Job? = null
    private var applyingAi: AiSuggestion? = null
    private var temporaryMode: AiReportMode? = null
    private var modeBankId = ""
    private var modePaperGid = ""
    private var centerModes: AiCenterReportModeStore.Snapshot? = null
    private val centerModeStore by lazy { AiCenterReportModeStore(this) }
    private val modeStore by lazy { AiReportModeStore(this) }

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
        b.btnAiReportMode.setOnClickListener { if (ready() && aiJob?.isActive != true) chooseReportMode() }
        b.btnViewPrivatePages.setOnClickListener { if (ready()) viewPrivatePages(current()) }
        b.btnConfirmBatch.setOnClickListener { confirmBatchScores() }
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
            if (record == null || record.status != "done" || isFinishing || isDestroyed) {
                Toast.makeText(this@GradingActivity, "评分记录不存在", Toast.LENGTH_SHORT).show()
                finish()
                return@launch
            }
            recordGid = record.gid
            writingSnapshotCompatible=record.hasQuestionSnapshot||record.contentFingerprint.isNotBlank()
            modeBankId = withContext(Dispatchers.IO) {
                if (record.paperId < 0) (-record.paperId).toString() else QBankDb.get(this@GradingActivity)
                    .getPaper(record.paperId, includeDisabled = true)?.setId?.takeIf { it > 0 }?.toString().orEmpty()
            }
            modePaperGid=withContext(Dispatchers.IO) { QBankDb.get(this@GradingActivity).gidOf("paper",record.paperId).orEmpty() }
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
            refreshCenterModes()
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
        b.btnAiReportMode.text = modeLabel(r)
        b.tvProgress.text = "第 ${index + 1}/${results.size} 题 · 题号 ${q.id}"
        val confirmed = r.reviewStatus == ReviewStatus.CONFIRMED.code && r.selfEarned != null
        b.tvStatus.text = when {
            confirmed -> "已确认 ${GradingDraft.fmt(r.selfEarned ?: 0.0)}/${GradingDraft.fmt(r.full)}；可修改或撤回"
            GradingWorkspace.needsReview(r) -> "待人工确认；未确认前总分按暂计显示"
            else -> "参考答案如下，请人工判定"
        }
        com.lytree.qbank.ui.exam.WritingWordReview.describe(q,r.userAnswer,writingSnapshotCompatible)?.let{b.tvStatus.append("\n"+it)}
        bindMathText(
            plain = b.tvStem,
            rich = b.stemRich,
            text = q.stem.ifBlank { q.material.take(800) },
            colorRes = R.color.fb_text_title,
            fontSp = 16f,
            lineSpacingDp = 4f,
        )
        b.btnViewPrivatePages.visibility = if (r.serverRev > 0 && recordGid.isNotBlank()) View.VISIBLE else View.GONE
        b.tvMyAnswer.text = (com.lytree.qbank.ui.exam.TranslationSentences.readable(q,r.userAnswer)?:r.userAnswer).ifBlank { if (r.serverRev > 0) "（无文字；如有照片，请核对中心原稿）" else "（没有文字作答）" }
        val reference = buildString {
            if (q.answer.isNotBlank()) append("参考答案：\n").append(q.answer)
            if (q.keywords.isNotBlank()) append("\n评分要点（仅参考）：").append(q.keywords)
            GradingSpec.fromJson(q.gradingJson)?.rubric.orEmpty().forEach {
                append("\n").append(it.text).append("（仅供参考）")
            }
            if (isBlank()) append("未提供参考答案或评分要点，可直接人工评分或请求整题建议。")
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
            runCatching { AiSuggestion.fromStoredJson(it) }.getOrNull()?.takeIf { report -> report.fullScore == r.full && (report.holistic == null || report.answerFingerprint == AiSuggestion.answerFingerprint(r.userAnswer)) }
        }
        b.tvAiSuggestion.visibility = if (applyingAi == null) View.GONE else View.VISIBLE
        applyingAi?.let { ai ->
            val holistic = ai.holistic
            if (holistic != null) {
                b.tvAiSuggestion.text = buildString {
                    append("AI 整题建议：").append(GradingDraft.fmt(ai.suggestedScore))
                        .append("/").append(GradingDraft.fmt(ai.fullScore))
                        .append(" · ").append(holistic.mode.label).append("\n模型：").append(ai.model)
                        .append("\n评分理由：").append(ai.reason)
                    fun list(title: String, points: List<String>) {
                        if (points.isNotEmpty()) append("\n").append(title).append("：\n").append(points.joinToString("\n") { "• $it" })
                    }
                    if (holistic.overallEvaluation.isNotBlank()) append("\n综合评价：").append(holistic.overallEvaluation)
                    list("得分依据", holistic.scoringBasis)
                    list("扣分原因", holistic.deductionReasons)
                    list("改进建议", holistic.improvementSuggestions)
                    list("原文证据", holistic.evidenceReferences)
                    list("具体示例", holistic.examples)
                    if (holistic.sampleAnswer.isNotBlank()) append("\nAI 生成示范答案（非官方标准）：\n").append(holistic.sampleAnswer)
                    append("\n\n仅供参考，未计入最终分。")
                }
                return@let
            }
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
        b.btnApplyAi.visibility = if (applyingAi != null && !confirmed) View.VISIBLE else View.GONE
        b.btnAiRequest.isEnabled = aiJob?.isActive != true && GradingWorkspace.needsReview(r)
        b.btnAiRequest.text = if (aiJob?.isActive == true) "AI 请求中…" else if (applyingAi == null) "批改本题" else "重新批改本题"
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
        b.btnWithdraw.visibility = if (confirmed && r.userAnswer.isNotBlank() && !(r.serverRev > 0 && AiSettingsStore(this).load().useServerGateway)) View.VISIBLE else View.GONE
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


    private fun viewPrivatePages(r: AnswerResult) {
        if (r.serverRev <= 0 || recordGid.isBlank()) return
        scope.launch {
            try {
                val client = PrivateAnswerPagesClient(this@GradingActivity)
                val manifest = client.manifest(recordGid, r.question.gid)
                if (manifest == null || manifest.pages.isEmpty()) {
                    FbDialog.alert(this@GradingActivity, "未找到已关联的原稿页。旧记录或中心未开放原稿功能，也可能尚未收齐。")
                    return@launch
                }
                if (manifest.frozenAt <= 0 || manifest.frozenAnswerRev <= 0) {
                    FbDialog.alert(this@GradingActivity, "原稿尚未冻结，不能作为历史答卷查看。")
                    return@launch
                }
                fun showIndex() {
                    FbDialog.list(this@GradingActivity, "历史答卷原稿",
                        manifest.pages.map { "第 ${it.order} 页（${it.mime}）" }.toTypedArray(),
                        message = if (manifest.missing.isEmpty()) "已冻结 ${manifest.pages.size}/${manifest.expected} 页"
                        else "缺页：${manifest.missing.joinToString("、")}；不会以不完整原稿自动批改") { picked ->
                        scope.launch {
                            try {
                                val bitmap = client.page(manifest, manifest.pages[picked])
                                if (isDestroyed || isFinishing) { bitmap.recycle(); return@launch }
                                val image = android.widget.ImageView(this@GradingActivity).apply {
                                    adjustViewBounds = true
                                    scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
                                    setImageBitmap(bitmap)
                                    contentDescription = "历史答卷第 ${manifest.pages[picked].order} 页"
                                }
                                val dialog = androidx.appcompat.app.AlertDialog.Builder(this@GradingActivity)
                                    .setTitle(image.contentDescription).setView(image)
                                    .setPositiveButton("关闭", null).setNeutralButton("返回页目录") { _, _ -> showIndex() }.create()
                                dialog.setOnDismissListener { image.setImageDrawable(null); bitmap.recycle() }
                                dialog.show()
                            } catch (_: Exception) {
                                FbDialog.alert(this@GradingActivity, "原稿无法读取或校验不一致，请刷新后重试。")
                            }
                        }
                    }
                }
                showIndex()
            } catch (_: Exception) {
                FbDialog.alert(this@GradingActivity, "无法核对中心原稿，原稿内容未外发。")
            }
        }
    }

    private suspend fun mirrorRemoteAnswer(r: AnswerResult, answer: org.json.JSONObject, explicitConfirmation: Boolean = false): AnswerResult {
        val rev = answer.optInt("rev")
        if (rev <= 0 || answer.optString("recordGid") != recordGid ||
            answer.optString("questionGid") != r.question.gid) throw AiInvalidRequest("中心返回记录不一致，请重新同步")
        return withContext(Dispatchers.IO) {
            val db = QBankDb.get(this@GradingActivity)
            val current = db.getRecord(recordId)?.results?.firstOrNull { it.question.id == r.question.id }
                ?: throw AiInvalidRequest("本机答卷已变化")
            if (current.answerRev != r.answerRev && current.serverRev < rev)
                throw AiInvalidRequest("本机修订发生改变，中心结果已保留，请重新同步核对")
            val raw = answer.opt("aiSuggestionJson")?.takeUnless { it == org.json.JSONObject.NULL }?.toString()
            val selfEarned = (answer.opt("selfEarned") as? Number)?.toDouble()
            val success = db.applyRemoteRecordAnswer(recordGid, r.question.gid,
                earned = (answer.opt("earned") as? Number)?.toDouble(),
                correct = answer.optBoolean("correct"), partial = answer.optBoolean("partial"),
                pending = answer.optBoolean("pending"), pendingReview = answer.optBoolean("pendingReview"),
                reviewStatus = answer.optString("reviewStatus"), selfEarned = selfEarned,
                aiSuggestionJson = raw, rev = rev, updatedAt = answer.optLong("updatedAt"),
                gradingSource = answer.optString("gradingSource"), gradingVersion = answer.optString("gradingVersion"),
                gradedAt = answer.optLong("gradedAt"), comment = answer.optString("comment"),
                selfEarnedProvided = answer.has("selfEarned"), confirmedLocalRev = if (explicitConfirmation) r.answerRev else null)
            if (!success) throw AiInvalidRequest("中心结果已保存，本机同步失败")
            db.getRecord(recordId)?.results?.firstOrNull { it.question.id == r.question.id }
                ?: throw AiInvalidRequest("中心结果已保存，请重新同步")
        }
    }

    private suspend fun persistPreparedSuggestion(r: AnswerResult, suggestion: AiSuggestion, prepared: PreparedAi): AnswerResult {
        if (prepared.remoteAnswer != null) {
            val mirrored = mirrorRemoteAnswer(r, prepared.remoteAnswer!!)
            if (mirrored.aiSuggestionJson.isNullOrBlank() ||
                runCatching { AiSuggestion.fromStoredJson(mirrored.aiSuggestionJson!!) }.getOrNull()?.suggestedScore != suggestion.suggestedScore)
                throw AiInvalidRequest("中心报告已保存，本机存在修订差异，请同步核对")
            return mirrored
        }
        val json = suggestion.toJsonString()
        withContext(Dispatchers.IO) {
            if (!QBankDb.get(this@GradingActivity).saveAiSuggestion(recordId, r.question.id, json, suggestion.respondedAt, r.answerRev))
                throw AiInvalidRequest("答卷或版本已变化，请重新核对")
        }
        return r.copy(aiSuggestionJson = json, answerRev = r.answerRev + 1)
    }

    private suspend fun confirmScore(r: AnswerResult, score: Double, showConflict: Boolean = true): com.lytree.qbank.data.model.ExamRecord? {
        return try {
            if (r.userAnswer.isBlank() || r.serverRev > 0 && recordGid.isNotBlank() && AiSettingsStore(this).load().useServerGateway) {
                if (r.userAnswer.isBlank()) {
                val manifest = PrivateAnswerPagesClient(this@GradingActivity).manifest(recordGid, r.question.gid)
                if (manifest == null || manifest.pages.isEmpty() || manifest.frozenAt <= 0 || manifest.frozenAnswerRev <= 0)
                    throw AiInvalidRequest("中心未确认有效原稿，不能提交纯图分数")
                }
                val baseRev = remoteConfirmBases[r.question.id] ?: r.serverRev
                val response = CloudAi(this@GradingActivity).confirmRecordScore(recordGid, r.question.gid, baseRev, score)
                val result = mirrorRemoteAnswer(r, response, explicitConfirmation = true)
                remoteConfirmBases.remove(r.question.id)
                if (result.selfEarned != score || result.reviewStatus != ReviewStatus.CONFIRMED.code)
                    throw AiInvalidRequest("中心结果已保存，本机修订存在差异，请同步核对")
                // Read only the center report; never push old local outbox while resolving a grade.
                try {
                    val header = CloudAi(this@GradingActivity).recordHeader(recordGid, r.question.gid)
                    val saved = withContext(Dispatchers.IO) {
                        QBankDb.get(this@GradingActivity).mirrorRemoteGradingHeader(recordId, header)
                    }
                    if (!saved) Toast.makeText(this@GradingActivity, "中心已确认，其他题修订存在差异，总分待核对", Toast.LENGTH_LONG).show()
                } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) {
                    Toast.makeText(this@GradingActivity, "中心已确认，记录总分待同步", Toast.LENGTH_LONG).show()
                }
                withContext(Dispatchers.IO) { QBankDb.get(this@GradingActivity).getRecord(recordId) }
            } else withContext(Dispatchers.IO) {
                QBankDb.get(this@GradingActivity).confirmSubjectiveScore(recordId, r.question.id, score, expectedRev = r.answerRev)
            }
        } catch (e: AiRevisionConflict) {
            if (showConflict) showRevisionConflict(r, score, e.latest)
            null
        } catch (e: AiException) {
            Toast.makeText(this@GradingActivity, e.message, Toast.LENGTH_LONG).show()
            null
        }
    }


    private fun showRevisionConflict(r: AnswerResult, score: Double, latest: org.json.JSONObject?) {
        if (latest == null || latest.optString("recordGid") != recordGid ||
            latest.optString("questionGid") != r.question.gid || latest.optInt("rev") <= 0) {
            FbDialog.alert(this, "中心成绩或作答已更新。当前输入 ${GradingDraft.fmt(score)} 分仍保留，请刷新后重新核对。")
            return
        }
        val confirmed = (latest.opt("selfEarned") as? Number)?.toDouble()?.let { GradingDraft.fmt(it) } ?: "未确认"
        val suggestion = runCatching { AiSuggestion.fromStoredJson(latest.opt("aiSuggestionJson")?.toString().orEmpty()) }.getOrNull()
        val base = latest.getInt("rev")
        FbDialog.confirm(this, title = "成绩修订冲突",
            message = "你的草稿：${GradingDraft.fmt(score)} 分\n中心当前人工分：$confirmed\n" +
                "中心建议：${suggestion?.let { GradingDraft.fmt(it.suggestedScore) + " 分：" + it.reason } ?: "无有效建议"}\n" +
                "中心修订：$base\n\n只核对版本，不会自动覆盖成绩。选择以中心修订复核后，可修改草稿并再次明确确认。",
            okText = "以中心修订复核", cancelText = "保留草稿", onOk = {
                remoteConfirmBases[r.question.id] = base
                if (ready() && current().question.id == r.question.id) {
                    b.tvError.visibility = View.VISIBLE
                    b.tvError.text = "已选中心修订 $base 作为复核依据，尚未保存"
                }
            })
    }

    private fun showLocalConflict(r: AnswerResult, scoreText: String) {
        scope.launch {
            val updated = withContext(Dispatchers.IO) {
                QBankDb.get(this@GradingActivity).getRecord(recordId)
            } ?: return@launch
            val latest = updated.results.firstOrNull { it.question.id == r.question.id } ?: return@launch
            if (latest.answerRev == r.answerRev) return@launch
            val latestGrade = latest.selfEarned?.let { GradingDraft.fmt(it) } ?: "未确认"
            FbDialog.confirm(this@GradingActivity, title = "本机修订冲突",
                message = "你的草稿：$scoreText 分\n最新确认分：$latestGrade\n修订：${latest.answerRev}\n\n选择复核只更新依据，草稿仍保留，不会自动提交。",
                okText = "以最新修订复核", cancelText = "保留草稿", onOk = {
                    allResults = updated.results
                    results = results.map { if (it.question.id == r.question.id) latest else it }
                    if (ready() && current().question.id == r.question.id) {
                        render()
                        b.tvError.text = "已载入最新修订，草稿未提交"
                        b.tvError.visibility = View.VISIBLE
                    }
                })
        }
    }

    private fun currentModes()=centerModes?.takeIf{it.session==com.lytree.qbank.data.cloud.CloudSync.load(this)}
    private fun modeFor(result: AnswerResult): AiReportMode = currentModes()?.resolve(temporaryMode,result.question.subject)
        ?:modeStore.resolve(temporaryMode,modeBankId,result.question.subject)
    private fun modeLabel(r:AnswerResult)="本次报告：${modeFor(r).label}"+when {temporaryMode!=null->"（临时）";currentModes()!=null->"（中心配置）";else->"（本机配置）"}
    private fun refreshCenterModes(){scope.launch{
        if(com.lytree.qbank.data.cloud.CloudSync.load(this@GradingActivity)==null)return@launch
        centerModes=try{centerModeStore.load(modePaperGid,allResults.map{it.question.subject}.toSet(),recordGid)}catch(e:kotlinx.coroutines.CancellationException){throw e}catch(_:Exception){null}
        if(ready()&&!isFinishing)b.btnAiReportMode.text=modeLabel(current())
    }}

    private fun chooseReportMode() {
        val r = current()
        val center=currentModes()
        val scopes = buildList {
            add("temporary" to "本次请求（不保存）")
            if(center!=null){
                if(center.library.isNotBlank()) add("library" to "中心题库默认")
                if(r.question.subject in center.subjects) add("subject" to "中心科目：${r.question.subject}")
                add("global" to "中心全局默认")
            }else{
                if (modeBankId.isNotBlank()) add("bank" to "本机题库（导入组，非中心题库）")
                if (r.question.subject.isNotBlank()) add("subject" to "本机科目：${r.question.subject}")
                add("global" to "本机全局默认")
            }
        }
        FbDialog.list(this, "设置报告档位", scopes.map { it.second }.toTypedArray()) { index ->
            val scope = scopes[index].first
            val modes = listOf<AiReportMode?>(null) + AiReportMode.entries
            FbDialog.list(this, scopes[index].second, modes.map { it?.label ?: "继承默认" }.toTypedArray()) { pick ->
                val mode = modes[pick]
                if(scope=="temporary")temporaryMode=mode
                else if(center!=null){
                    this.scope.launch{
                        try{centerModes=centerModeStore.save(center,scope,r.question.subject,mode);Toast.makeText(this@GradingActivity,"中心档位已同步",Toast.LENGTH_SHORT).show()}
                        catch(e:kotlinx.coroutines.CancellationException){throw e}
                        catch(e:Exception){Toast.makeText(this@GradingActivity,e.message?:"中心档位保存未确认，未覆盖本机",Toast.LENGTH_LONG).show();refreshCenterModes()}
                        if(ready())b.btnAiReportMode.text=modeLabel(current())
                    }
                } else when(scope){"bank"->modeStore.set(scope,modeBankId,mode);"subject"->modeStore.set(scope,r.question.subject,mode);else->modeStore.set(scope,"",mode)}
                b.btnAiReportMode.text=modeLabel(current())
            }
        }
    }
    private class PreparedAi(
        val settings: AiSettings,
        val preview: CloudAi.GradePreview? = null,
        val questionGid: String,
        val recordGid: String,
        val baseRev: Int,
        val keyFingerprint: String? = null,
        val recordPreview: CloudAi.RecordGradePreview? = null
    ) {
        var remoteAnswer: org.json.JSONObject? = null
        val destination: String get() = recordPreview?.targetService ?: preview?.targetService ?: settings.responsesEndpoint()
        val model: String get() = recordPreview?.model ?: preview?.model ?: settings.model
        fun scopeDescription(request: AiGradingRequest): String {
            val count = recordPreview?.materialCount ?: if (request.material == null) 0 else 1
            val images = recordPreview?.imageCount ?: 0
            val order = recordPreview?.imagePageOrders.orEmpty()
            val source = when (recordPreview?.evidenceSource) { "current" -> "；当前题面（无历史快照，请核对）"; "snapshot" -> "；历史题面"; else -> "" }
            return "$count 份材料、$images 图片" + (if (order.isNotEmpty()) "（页序：${order.joinToString("、")}）" else "") + source
        }
    }

    private suspend fun prepareAi(request: AiGradingRequest, result: AnswerResult, settings: AiSettings): PreparedAi {
        settings.validateForRequest()
        if (result.serverRev > 0 && recordGid.isNotBlank()) {
            if (settings.useServerGateway) {
                if (withContext(Dispatchers.IO) { QBankDb.get(this@GradingActivity).hasUnsyncedAnswerRevision(recordId,result.question.id,result.answerRev,result.serverRev) }) throw AiInvalidRequest("本机答卷或评分仍有尚未同步的修订，请先核对后批改")
                val remote = CloudAi(this).previewRecordGrade(recordGid, result.question.gid, result.serverRev,
                    request.material != null, temporaryMode)
                return PreparedAi(settings, questionGid = result.question.gid, recordGid = recordGid,
                    baseRev = result.answerRev, recordPreview = remote)
            }
            if (com.lytree.qbank.data.cloud.CloudSync.load(this) == null) throw AiInvalidRequest("请先登录中心核对已同步答卷是否含图片，不能直接丢图代评")
            val manifest = PrivateAnswerPagesClient(this).manifest(recordGid, result.question.gid)
            if (manifest != null && (manifest.pages.isNotEmpty() || manifest.missing.isNotEmpty()))
                throw AiInvalidRequest("该答卷包含图片或缺页，不能只评文字；请核对原稿并选择支持图片的中心模型")
        }
        request.validate()
        val keyFingerprint = if (settings.useServerGateway) null else withContext(Dispatchers.IO) {
            AiSettingsStore(this@GradingActivity).loadApiKey()?.let { AiSuggestion.answerFingerprint(it) }
                ?: throw com.lytree.qbank.data.ai.AiNotConfigured()
        }
        return PreparedAi(settings,
            if (settings.useServerGateway) CloudAi(this).previewGrade(request, result.question.gid, recordGid, result.answerRev) else null,
            result.question.gid, recordGid, result.answerRev, keyFingerprint)
    }

    private suspend fun invokePrepared(request: AiGradingRequest, prepared: PreparedAi): AiSuggestion {
        val store = AiSettingsStore(this)
        val currentSettings = withContext(Dispatchers.IO) { store.load() }
        if (prepared.settings != currentSettings) throw AiInvalidRequest("AI 目标配置已变化，请重新确认")
        prepared.recordPreview?.let { remote ->
            val answer = CloudAi(this).gradeRecord(remote)
            val raw = answer.opt("aiSuggestionJson")?.toString().orEmpty()
            val suggestion = AiSuggestion.fromStoredJson(raw)
            prepared.remoteAnswer = answer
            return suggestion
        }
        if (prepared.settings.useServerGateway) return CloudAi(this).grade(request, prepared.questionGid, prepared.preview, prepared.recordGid, prepared.baseRev)
        val key = withContext(Dispatchers.IO) { store.loadApiKey() }
        if (key.isNullOrBlank()) throw com.lytree.qbank.data.ai.AiNotConfigured()
        if (AiSuggestion.answerFingerprint(key) != prepared.keyFingerprint) throw AiInvalidRequest("AI 密钥已变化，请重新确认")
        return AiGradingClient(this, prepared.settings, key).request(request)
    }

    private suspend fun ensureCurrent(result: AnswerResult) {
        val record = withContext(Dispatchers.IO) { QBankDb.get(this@GradingActivity).getRecord(recordId) }
        val latest = record?.results?.firstOrNull { it.question.id == result.question.id }
        if (record?.status != "done" || latest == null || latest.answerRev != result.answerRev ||
            !GradingWorkspace.needsReview(latest) || latest.userAnswer != result.userAnswer || latest.question != result.question ||
            latest.reviewStatus == ReviewStatus.CONFIRMED.code) throw AiInvalidRequest("作答或版本已改变，请重新核对")
    }

    private fun requestAi() {
        val r = current()
        if (!GradingWorkspace.needsReview(r) || aiJob?.isActive == true) return
        val q = r.question
        val request = AiGradingRequest.fromQuestion(
            question = q, userAnswer = r.userAnswer,
            gradingSpec = GradingSpec.fromJson(q.gradingJson),
            responseSpec = ResponseSpec.fromJson(q.responseJson),
            includeSharedMaterial = b.checkIncludeMaterial.isChecked,
            reportMode = modeFor(r)
        ).copy(fullScore = r.full)
        aiJob = scope.launch {
            try {
                ensureCurrent(r)
                val settings = withContext(Dispatchers.IO) { AiSettingsStore(this@GradingActivity).load() }
                val prepared = prepareAi(request, r, settings)
                FbDialog.confirm(
                    context = this@GradingActivity,
                    title = "确认本次外发？",
                    message = "目标：${prepared.destination}\n模型：${prepared.model}\n报告：${prepared.recordPreview?.reportMode?.label ?: request.reportMode.label}；1 题、${prepared.scopeDescription(request)}。AI 结果只作为建议。\n\n" +
                        request.previewText(),
                    okText = "确认发送", cancelText = "取消",
                    onOk = { executeAi(r, request, prepared) },
                )
            } catch (e: AiException) {
                Toast.makeText(this@GradingActivity, e.message, Toast.LENGTH_LONG).show()
            }
        }
    }
    private fun executeAi(r: AnswerResult, request: AiGradingRequest, prepared: PreparedAi) {
        if (aiJob?.isActive == true) return
        val questionId = r.question.id
        collectScoreInput()
        b.btnAiRequest.isEnabled = false
        b.btnAiRequest.text = "AI 请求中…"
        aiJob = scope.launch {
            try {
                ensureCurrent(r)
                val suggestion = invokePrepared(request, prepared)
                if (isFinishing || isDestroyed) return@launch
                val updated = persistPreparedSuggestion(r, suggestion, prepared)
                results = results.map { if (it.question.id == questionId) updated else it }
                allResults = allResults.map { if (it.question.id == questionId) updated else it }
                Toast.makeText(this@GradingActivity, "AI 建议已填入参考区，请人工核对", Toast.LENGTH_SHORT).show()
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
            } finally {
                aiJob = null
                if (ready() && !isFinishing && !isDestroyed) { collectScoreInput(); render() }
            }
        }
    }

    private fun confirmBatchAi() {
        if (aiJob?.isActive == true) return
        val plan = com.lytree.qbank.engine.AiBatchPlanner.plan(
            allResults.ifEmpty { results }, b.checkIncludeMaterial.isChecked, modeFor = ::modeFor
        )
        if (plan.requestCount == 0) {
            Toast.makeText(this, "没有符合条件的待复核题或已有建议", Toast.LENGTH_LONG).show()
            return
        }
        aiJob = scope.launch {
            try {
                val settings = withContext(Dispatchers.IO) { AiSettingsStore(this@GradingActivity).load() }
                val prepared = java.util.IdentityHashMap<AiGradingRequest, PreparedAi>()
                for (item in plan.items) {
                    ensureCurrent(item.result)
                    prepared[item.request] = prepareAi(item.request, item.result, settings)
                }
                val targets = prepared.values.map { "${it.destination} · ${it.model}" }.distinct()
                if (targets.size != 1) throw AiInvalidRequest("批次目标发生变化，请重新确认")
                FbDialog.confirm(
                    context = this@GradingActivity,
                    title = "批量外发确认",
                    message = buildString {
                        append("目标：").append(targets.single())
                        append("\n档位：").append(plan.items.groupingBy { prepared.getValue(it.request).recordPreview?.reportMode?.label ?: it.request.reportMode.label }.eachCount().entries.joinToString("、") { "${it.key} ${it.value} 题" })
                        append("\n").append(plan.items.size).append(" 题文字、")
                        append(plan.items.sumOf { prepared.getValue(it.request).recordPreview?.materialCount ?: if(it.request.material != null) 1 else 0 }).append(" 份材料、").append(prepared.values.sumOf { it.recordPreview?.imageCount ?: 0 }).append(" 图片。")
                        append("\n失败项单独列出，不自动重试；成功项仍保留。结果仅为建议。")
                        if (plan.skipped.isNotEmpty()) append("\n跳过：").append(plan.skipped.joinToString("、") { "${it.first} ${it.second}" })
                        plan.items.forEach { item ->
                            append("\n\n题号 ").append(item.result.question.id).append(" · ").append(prepared.getValue(item.request).scopeDescription(item.request)).append("\n").append(item.request.previewText())
                        }
                    },
                    okText = "确认开始", cancelText = "取消",
                    onOk = { executeBatchAi(plan, prepared) },
                )
            } catch (e: AiException) {
                Toast.makeText(this@GradingActivity, e.message, Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun confirmBatchScores() {
        if (aiJob?.isActive == true) return
        val items = allResults.filter(GradingWorkspace::needsReview)
            .mapNotNull { result ->
                val suggestion = runCatching { AiSuggestion.fromStoredJson(result.aiSuggestionJson.orEmpty()) }.getOrNull()
                if (suggestion == null || suggestion.fullScore != result.full ||
                    suggestion.holistic != null && suggestion.answerFingerprint != AiSuggestion.answerFingerprint(result.userAnswer)) null
                else result to suggestion
            }
        if (items.isEmpty()) {
            Toast.makeText(this, "没有可确认的有效 AI 建议", Toast.LENGTH_SHORT).show()
            return
        }
        FbDialog.confirm(
            context = this,
            title = "核对本批建议并确认",
            message = items.joinToString("\n") { (r, s) -> "题号 ${r.question.id}：${GradingDraft.fmt(s.suggestedScore)}/${GradingDraft.fmt(r.full)}" } +
                "\n\n仅确认以上建议分。无建议、已确认、版本冲突的题会跳过；需要改分的题请单独确认。",
            okText = "确认以上分数", cancelText = "取消",
            onOk = {
                setSaving(true)
                scope.launch {
                    var done = 0
                    val failed = mutableListOf<Long>()
                    try {
                        for ((r, suggestion) in items) {
                            val updated = confirmScore(r, suggestion.suggestedScore, showConflict = false)
                            if (updated != null) { done++; drafts.remove(r.question.id) } else failed += r.question.id
                        }
                        Toast.makeText(this@GradingActivity,
                            "确认 $done 题；冲突或失效：${failed.joinToString("、").ifBlank { "无" }}",
                            Toast.LENGTH_LONG).show()
                        load()
                    } finally { setSaving(false) }
                }
            },
        )
    }
    private fun executeBatchAi(plan: com.lytree.qbank.engine.AiBatchPlanner.Plan, prepared: java.util.IdentityHashMap<AiGradingRequest, PreparedAi>) {
        if (aiJob?.isActive == true) return
        if (ready()) collectScoreInput()
        b.btnAiBatch.text = "取消批量初评"
        b.tvAiBatchProgress.visibility = View.VISIBLE
        b.tvAiBatchProgress.text = "准备请求 0/${plan.requestCount}"
        aiJob = scope.launch {
            try {
                val runner = com.lytree.qbank.engine.AiBatchRunner(
                    coroutineContext = coroutineContext,
                    request = { request ->
                        val item = plan.items.first { it.request === request }
                        ensureCurrent(item.result)
                        invokePrepared(request, prepared.getValue(request))
                    },
                    saveSuggestion = { item, suggestion ->
                        val updated = persistPreparedSuggestion(item.result, suggestion, prepared.getValue(item.request))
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
                        "已完成 ${report.succeeded} 题；失败 ${report.failures.map { it.first }.joinToString("、")}：$reason。可核对后重试失败题",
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
                    b.btnAiBatch.text = "批改所有待复核题"
                }
                aiJob = null
                if (ready() && !isFinishing && !isDestroyed) { collectScoreInput(); render() }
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
            val updated = confirmScore(r, d.score() ?: return@launch)
            setSaving(false)
            if (updated == null) {
                if (r.serverRev <= 0 || !AiSettingsStore(this@GradingActivity).load().useServerGateway) showLocalConflict(r, d.scoreText)
                Toast.makeText(this@GradingActivity, "保存未完成，评分草稿仍保留", Toast.LENGTH_SHORT).show()
                return@launch
            }
            allResults = updated.results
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
                QBankDb.get(this@GradingActivity).confirmSubjectiveScore(recordId, r.question.id, null, expectedRev = r.answerRev)
            }
            setSaving(false)
            if (updated != null) {
                allResults = updated.results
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
        b.btnConfirmBatch.isEnabled = !saving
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
