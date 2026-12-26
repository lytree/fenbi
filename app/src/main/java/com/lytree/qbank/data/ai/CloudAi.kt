package com.lytree.qbank.data.ai

import android.content.Context
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.model.Question
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL

/**
 * 中心服务端统一 AI 网关。
 *
 * 客户端只持有云同步登录令牌；第三方 AI 的地址、模型与密钥都由服务端配置，
 * 不再读取或保存端上的第三方 API Key。已同步题可按 gid 读取，未同步题发送题面快照。
 */
class CloudAi(private val context: Context) {

    data class Message(val role: String, val content: String)

    data class Status(val configured: Boolean, val model: String)

    suspend fun status(): Status = withContext(Dispatchers.IO) {
        val session = requireSession()
        val json = requestJson(session, "GET", "/v1/ai/status", null, timeoutSec = 15)
        Status(
            configured = json.optBoolean("configured", false),
            model = json.optString("model"),
        )
    }

    suspend fun explain(
        question: Question,
        history: List<Message> = emptyList(),
        followUp: String? = null,
    ): String = withContext(Dispatchers.IO) {
        val session = requireSession()
        val payload = JSONObject().apply {
            // 已同步题优先由服务端按 gid 读取；本地/未同步题发送当前题面快照。
            if (question.gid.isNotBlank()) put("questionGid", question.gid)
            put("question", questionSnapshot(question))
            if (!followUp.isNullOrBlank()) put("followUp", followUp)
            if (history.isNotEmpty()) {
                put("history", JSONArray().apply {
                    history.forEach { message ->
                        put(JSONObject().put("role", message.role).put("content", message.content))
                    }
                })
            }
            put("timeoutSec", 90)
        }
        val json = requestJson(session, "POST", "/v1/ai/explain", payload, timeoutSec = 100)
        val text = json.optString("text").trim()
        if (text.isEmpty()) throw AiInvalidResponse("AI 没有返回可读内容")
        text
    }

    // The own-account gateway preview is read-only wrt the external model; no fallback to
    // the old endpoint. A grant is bound to exact body, login and provider; never logged.
    class GradePreview internal constructor(
        val targetService: String,
        val model: String,
        val reportMode: AiReportMode,
        internal val token: String,
        internal val expiresAt: Long,
        internal val session: CloudSync.Session,
        internal val body: String,
        internal val used: java.util.concurrent.atomic.AtomicBoolean = java.util.concurrent.atomic.AtomicBoolean(false)
    )

    private fun gradeBody(request: AiGradingRequest, questionGid: String, recordGid: String, baseRev: Int): JSONObject = JSONObject().apply {
        if (questionGid.isNotBlank()) put("questionGid", questionGid)
        if (recordGid.isNotBlank()) put("recordGid", recordGid)
        if (baseRev > 0) put("baseRev", baseRev)
        put("text", request.userAnswer)
        put("timeoutSec", 60)
        put("request", request.userPayloadJson())
    }

    suspend fun previewGrade(request: AiGradingRequest, questionGid: String = "", recordGid: String = "", baseRev: Int = 0): GradePreview = withContext(Dispatchers.IO) {
        request.validate()
        if (request.requestVersion != 3) throw AiInvalidRequest("旧版批改不再支持外发，请人工评分")
        val session = requireSession()
        val body = gradeBody(request, questionGid, recordGid, baseRev)
        val json = try {
            requestJson(session, "POST", "/v1/ai/grade/preview", body, timeoutSec = 20)
        } catch (e: AiInvalidRequest) {
            throw AiInvalidRequest("中心尚不支持新版整题批改预览，未向模型发送；仍可人工评分")
        }
        val target = json.optString("targetService")
        val model = json.optString("model")
        val token = json.optString("previewToken")
        val expires = json.optLong("expiresAt")
        if (target.isBlank() || model.isBlank() || token.isBlank() || expires <= System.currentTimeMillis() ||
            json.optString("reportMode") != request.reportMode.code)
            throw AiInvalidResponse("中心未提供完整外发预览；未发送模型请求")
        GradePreview(target, model, request.reportMode, token, expires, session, body.toString())
    }

    suspend fun grade(
        request: AiGradingRequest,
        questionGid: String = "",
        preview: GradePreview? = null,
        recordGid: String = "", baseRev: Int = 0,
    ): AiSuggestion = withContext(Dispatchers.IO) {
        request.validate()
        val session = requireSession()
        val payload = gradeBody(request, questionGid, recordGid, baseRev)
        val grant = preview ?: throw AiInvalidRequest("请先逐次确认外发预览")
        if (request.requestVersion != 3 || session != grant.session || payload.toString() != grant.body ||
            grant.expiresAt <= System.currentTimeMillis() || !grant.used.compareAndSet(false, true))
            throw AiInvalidRequest("外发预览已变化、过期或使用，请重新确认")
        payload.put("previewToken", grant.token)
        val startedAt = System.currentTimeMillis()
        val json = requestJson(session, "POST", "/v1/ai/grade", payload, timeoutSec = 70)
        val raw = json.optString("content").takeIf { it.isNotBlank() }
            ?: throw AiInvalidResponse("服务端没有返回可解析的 AI 评分内容")
        AiSuggestion.fromModelJson(
            raw, request, requestedAt = startedAt,
            respondedAt = System.currentTimeMillis(),
            responseId = json.optString("requestId").takeIf { it.isNotBlank() },
        ).copy(model = grant.model)
    }

    class RecordGradePreview internal constructor(
        val targetService: String, val model: String, val reportMode: AiReportMode, val imageCount: Int,
        val materialCount: Int?, val evidenceSource: String, val imagePageOrders: List<Int>,
        internal val session: CloudSync.Session, internal val path: String, internal val body: String,
        internal val token: String, internal val expiresAt: Long,
        internal val used: java.util.concurrent.atomic.AtomicBoolean = java.util.concurrent.atomic.AtomicBoolean(false)
    )

    private fun recordPath(record: String, question: String): String {
        fun part(s: String): String {
            if (!s.matches(Regex("[A-Za-z0-9._:-]{1,160}"))) throw AiInvalidRequest("答卷或题目标识无效")
            return s.replace(":", "%3A")
        }
        return "/v1/records/${part(record)}/questions/${part(question)}/ai-suggestion"
    }

    suspend fun previewRecordGrade(record: String, question: String, serverRev: Int,
        includeMaterial: Boolean, mode: AiReportMode?): RecordGradePreview = withContext(Dispatchers.IO) {
        if (serverRev <= 0) throw AiInvalidRequest("请先同步该答卷")
        val session = requireSession()
        val path = recordPath(record, question)
        val body = JSONObject().put("baseRev", serverRev).put("includeMaterial", includeMaterial)
        if (mode != null) body.put("reportMode", mode.code)
        val json = requestJson(session, "POST", path + "/preview", body, timeoutSec = 20)
        val target = json.optString("targetService")
        val model = json.optString("model")
        val token = json.optString("previewToken")
        val expires = json.optLong("expiresAt")
        val actualMode = AiReportMode.parse(json.optString("reportMode"))
        val imageCount = json.optInt("imageCount", -1)
        if (target.isBlank() || model.isBlank() || token.isBlank() || actualMode == null ||
            mode != null && actualMode != mode || imageCount !in 0..40 || expires <= System.currentTimeMillis())
            throw AiInvalidResponse("中心未提供完整答卷批改预览")
        val materialCount = json.optInt("materialCount", -1).takeIf { it >= 0 }
        val evidenceSource = json.optString("evidenceSource").takeIf { it in setOf("snapshot", "current") }.orEmpty()
        val order = json.optJSONArray("imagePageOrders")?.let { rows -> (0 until rows.length()).map { rows.getInt(it) } }.orEmpty()
        if (order.isNotEmpty() && (order.size != imageCount || order.distinct().size != order.size || order.any { it !in 1..40 }))
            throw AiInvalidResponse("中心原稿页序预览无效")
        RecordGradePreview(target, model, actualMode, imageCount, materialCount, evidenceSource, order, session, path, body.toString(), token, expires)
    }

    suspend fun gradeRecord(preview: RecordGradePreview): JSONObject = withContext(Dispatchers.IO) {
        val session = requireSession()
        if (session != preview.session || preview.expiresAt <= System.currentTimeMillis() ||
            !preview.used.compareAndSet(false, true)) throw AiInvalidRequest("答卷预览已变化、过期或使用，请重新确认")
        val body = JSONObject(preview.body).put("previewToken", preview.token)
        val json = requestJson(session, "POST", preview.path, body, timeoutSec = 90)
        json.optJSONObject("answer") ?: throw AiInvalidResponse("中心未返回评分建议记录，请同步核对")
    }

    suspend fun confirmRecordScore(record: String, question: String, rev: Int, score: Double): JSONObject = withContext(Dispatchers.IO) {
        if (rev <= 0 || !score.isFinite() || score < 0) throw AiInvalidRequest("评分修订或分值无效")
        val path = recordPath(record, question).removeSuffix("/ai-suggestion") + "/self-grade"
        val json = requestJson(requireSession(), "POST", path, JSONObject().put("baseRev", rev).put("score", score), timeoutSec = 25)
        json.optJSONObject("answer") ?: throw AiInvalidResponse("中心未返回确认分，请同步核对")
    }


    /** Read-only record summary refresh after explicit human confirmation. */
    suspend fun recordHeader(record: String, question: String): JSONObject = withContext(Dispatchers.IO) {
        val path = recordPath(record, question).substringBefore("/questions/") + "?snapshotOnly=true"
        requestJson(requireSession(), "GET", path, null, timeoutSec = 25)
    }

    private fun questionSnapshot(question: Question): JSONObject = JSONObject().apply {
        put("type", question.type.code)
        put("stem", question.stem)
        put("options", JSONArray().apply {
            question.options.forEach { option ->
                put(JSONObject().put("key", option.key).put("text", option.text))
            }
        })
        put("answer", question.answer)
        put("analysis", question.analysis)
        put("knowledge", question.knowledge)
        put("material", question.material)
    }

    private fun requireSession(): CloudSync.Session {
        return CloudSync.load(context) ?: throw AiNotConfigured(
            "请先在「设置 → 云同步」登录中心服务端；AI 由服务端统一接入",
        )
    }

    private suspend fun requestJson(
        session: CloudSync.Session,
        method: String,
        path: String,
        payload: JSONObject?,
        timeoutSec: Int,
    ): JSONObject {
        currentCoroutineContext().ensureActive()
        val connection = (URL("${session.baseUrl}$path").openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 15_000
            readTimeout = timeoutSec * 1000
            doOutput = payload != null
            instanceFollowRedirects = false
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Authorization", "Bearer ${session.token}")
        }
        val cancellation = currentCoroutineContext()[Job]?.invokeOnCompletion { connection.disconnect() }
        try {
            if (payload != null) {
                connection.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val raw = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (status !in 200..299) {
                val envelope = runCatching { JSONObject(raw) }.getOrNull()
                val error = envelope?.optJSONObject("error")
                val code = error?.optString("code").orEmpty()
                val message = error?.optString("message").orEmpty()
                throw when {
                    status == 503 && code == "AI_NOT_CONFIGURED" -> AiNotConfigured(
                        message.ifBlank { "服务端尚未配置 AI，请联系管理员设置 AI:BaseUrl / AI:ApiKey" },
                    )
                    status == 401 -> AiUnauthorized("登录已失效，请在设置中重新登录中心服务端")
                    status == 403 -> AiForbidden(message.ifBlank { "当前账号无权使用 AI" })
                    status == 429 -> AiRateLimited(
                        connection.getHeaderField("Retry-After")?.toLongOrNull(),
                        message.ifBlank { "AI 请求过于频繁，请稍后手动重试" },
                    )
                    status == 404 -> AiInvalidRequest(message.ifBlank { "服务端题库中找不到这道题，请先同步" })
                    status == 409 && code == "REVISION_CONFLICT" -> AiRevisionConflict(error?.optJSONObject("latest") ?: envelope?.optJSONObject("latest"))
                    status == 504 -> AiTimeout()
                    status in 500..599 -> AiServerError(status, message.ifBlank { null }
                        ?: "AI 服务暂时不可用（$status），请稍后手动重试")
                    else -> AiHttpError(status, message.ifBlank { "AI 请求失败（HTTP $status）" })
                }
            }
            return runCatching { JSONObject(raw) }.getOrElse {
                throw AiInvalidResponse("服务端返回的不是合法 JSON")
            }
        } catch (e: AiException) {
            throw e
        } catch (e: SocketTimeoutException) {
            throw AiTimeout()
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw AiNetworkError(cause = e)
        } finally {
            cancellation?.dispose()
            connection.disconnect()
        }
    }
}
