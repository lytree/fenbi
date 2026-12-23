package com.lytree.qbank.engine

import com.lytree.qbank.data.ai.AiException
import com.lytree.qbank.data.ai.AiGradingRequest
import com.lytree.qbank.data.ai.AiSuggestion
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

    fun plan(results: List<AnswerResult>, includeSharedMaterial: Boolean): Plan {
        val items = ArrayList<Item>()
        val skipped = ArrayList<Pair<Long, String>>()
        results.filter { it.pendingReview && (it.aiSuggestionJson.isNullOrBlank() || runCatching { AiSuggestion.fromStoredJson(it.aiSuggestionJson!!) }.isFailure) }.forEach { result ->
            val q = result.question
            val request = try {
                AiGradingRequest.fromQuestion(
                    question = q,
                    userAnswer = result.userAnswer,
                    gradingSpec = GradingSpec.fromJson(q.gradingJson),
                    responseSpec = ResponseSpec.fromJson(q.responseJson),
                    includeSharedMaterial = includeSharedMaterial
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

/** 一次只执行一个请求；失败即停止，取消后不再发送下一题，已保存建议不回滚。 */
class AiBatchRunner(
    private val coroutineContext: CoroutineContext,
    private val request: suspend (AiGradingRequest) -> AiSuggestion,
    private val saveSuggestion: suspend (AiBatchPlanner.Item, AiSuggestion) -> Unit
) {
    data class Report(
        val succeeded: Int,
        val failedQuestionId: Long?,
        val error: AiException?
    ) {
        val stopped: Boolean get() = failedQuestionId != null
    }

    suspend fun run(
        plan: AiBatchPlanner.Plan,
        onProgress: suspend (done: Int, total: Int, questionId: Long) -> Unit = { _, _, _ -> }
    ): Report {
        var done = 0
        plan.items.forEachIndexed { index, item ->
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
                return Report(done, item.result.question.id, e)
            } catch (e: Exception) {
                return Report(done, item.result.question.id, null)
            }
        }
        return Report(done, null, null)
    }
}
