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

    /** 初评请求本身已含完整评分快照；服务端只负责转发，建议不会自动成为最终分。 */
    suspend fun grade(
        request: AiGradingRequest,
        questionGid: String = "",
    ): AiSuggestion = withContext(Dispatchers.IO) {
        request.validate()
        val session = requireSession()
        val payload = JSONObject().apply {
            if (questionGid.isNotBlank()) put("questionGid", questionGid)
            put("text", request.userAnswer)
            put("timeoutSec", 60)
            // 让服务端按 Android 的严格评分 JSON 协议输出，避免维度/满分口径漂移。
            put("request", request.userPayloadJson())
        }
        val startedAt = System.currentTimeMillis()
        val json = requestJson(session, "POST", "/v1/ai/grade", payload, timeoutSec = 70)
        val raw = json.optString("content").takeIf { it.isNotBlank() }
            ?: throw AiInvalidResponse("服务端没有返回可解析的 AI 评分内容")
        AiSuggestion.fromModelJson(
            raw,
            request,
            requestedAt = startedAt,
            respondedAt = System.currentTimeMillis(),
            responseId = json.optString("requestId").takeIf { it.isNotBlank() },
        )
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
                val error = runCatching { JSONObject(raw).optJSONObject("error") }.getOrNull()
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
