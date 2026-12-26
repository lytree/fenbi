package com.lytree.qbank.engine

import com.lytree.qbank.data.ai.AiException
import com.lytree.qbank.data.ai.AiGradingRequest
import com.lytree.qbank.data.ai.AiSuggestion
import com.lytree.qbank.data.ai.AiReportMode
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.GradingSpec
import com.lytree.qbank.data.model.ResponseSpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlin.coroutines.CoroutineContext

/** 批量初评只包含尚未确认、尚无 AI 建议且可构造合法请求的主观题。 */
object AiBatchPlanner {
    data class Item(
        val result: AnswerResult,
        val request: AiGradingRequest
    )

    data class Plan(
        val items: List<Item>,
        val skipped: List<Pair<Long, String>>
    ) {
        val requestCount: Int get() = items.size
    }

    fun plan(results: List<AnswerResult>, includeSharedMaterial: Boolean, mode: AiReportMode = AiReportMode.STANDARD, modeFor: (AnswerResult) -> AiReportMode = { mode }): Plan {
        val items = ArrayList<Item>()
        val skipped = ArrayList<Pair<Long, String>>()
        results.filter { result ->
            (result.pendingReview || result.pending) && result.reviewStatus != "confirmed" &&
                (result.aiSuggestionJson.isNullOrBlank() || runCatching {
                    val existing = AiSuggestion.fromStoredJson(result.aiSuggestionJson!!)
                    existing.fullScore != result.full ||
                        (existing.holistic != null && existing.answerFingerprint != AiSuggestion.answerFingerprint(result.userAnswer))
                }.getOrDefault(true))
        }.forEach { result ->
            val q = result.question
            if (!GradingWorkspace.needsReview(result)) {
                skipped += q.id to "未作答或无有效原稿"
                return@forEach
            }
            val request = try {
                AiGradingRequest.fromQuestion(
                    question = q,
                    userAnswer = result.userAnswer,
                    gradingSpec = GradingSpec.fromJson(q.gradingJson),
                    responseSpec = ResponseSpec.fromJson(q.responseJson),
                    includeSharedMaterial = includeSharedMaterial,
                    reportMode = modeFor(result)
                ).copy(fullScore = result.full).also { it.validate() }
            } catch (e: AiException) {
                skipped += q.id to (e.message ?: "缺少可评分内容")
                return@forEach
            } catch (e: Exception) {
                skipped += q.id to "评分规格无效"
                return@forEach
            }
            items += Item(result, request)
        }
        return Plan(items, skipped)
    }
}

/** 一次只执行一个请求；独立记录失败项、不自动重试，取消后不再发送下一题。 */
class AiBatchRunner(
    private val coroutineContext: CoroutineContext,
    private val request: suspend (AiGradingRequest) -> AiSuggestion,
    private val saveSuggestion: suspend (AiBatchPlanner.Item, AiSuggestion) -> Unit
) {
    data class Report(
        val succeeded: Int,
        val failedQuestionId: Long?,
        val error: AiException?,
        val failures: List<Pair<Long, AiException?>> = emptyList()
    ) {
        val stopped: Boolean get() = failedQuestionId != null
    }

    suspend fun run(
        plan: AiBatchPlanner.Plan,
        onProgress: suspend (done: Int, total: Int, questionId: Long) -> Unit = { _, _, _ -> }
    ): Report {
        var done = 0
        val failures = mutableListOf<Pair<Long, AiException?>>()
        plan.items.forEach { item ->
            coroutineContext.ensureActive()
            try {
                val suggestion = request(item.request)
                coroutineContext.ensureActive()
                saveSuggestion(item, suggestion)
                done++
                onProgress(done, plan.items.size, item.result.question.id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: AiException) {
                failures += item.result.question.id to e
            } catch (e: Exception) {
                failures += item.result.question.id to null
            }
        }
        return Report(done, failures.firstOrNull()?.first, failures.firstOrNull()?.second, failures)
    }
}
