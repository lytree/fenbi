package com.lytree.qbank.data.ai

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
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

/** 仅支持 OpenAI 兼容 Responses API；不实现 Chat Completions。 */
class AiGradingClient(
    private val context: Context,
    private val settings: AiSettings,
    private val apiKey: String,
    private val networkChecker: ((Boolean) -> Unit)? = null
) {
    suspend fun request(
        request: AiGradingRequest,
        requestedAt: Long = System.currentTimeMillis()
    ): AiSuggestion = withContext(Dispatchers.IO) {
        request.validate()
        settings.validateForRequest(requireApiKey = false)
        if (apiKey.isBlank()) throw AiNotConfigured()
        networkChecker?.invoke(settings.wifiOnly) ?: checkNetwork(settings.wifiOnly)
        currentCoroutineContext().ensureActive()

        val endpoint = URL(settings.responsesEndpoint())
        val connection = (endpoint.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = settings.timeoutSec * 1000
            readTimeout = settings.timeoutSec * 1000
            doOutput = true
            instanceFollowRedirects = false
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Authorization", "Bearer ${apiKey.trim()}")
        }
        val cancellation = currentCoroutineContext()[Job]?.invokeOnCompletion { connection.disconnect() }
        try {
            connection.outputStream.use { out ->
                out.write(request.toRequestBody(settings.model).toByteArray(Charsets.UTF_8))
            }
            val status = connection.responseCode
            if (status !in 200..299) throw httpError(status, connection)
            val body = connection.inputStream?.use { it.readBytes().toString(Charsets.UTF_8) }
                ?: throw AiInvalidResponse("AI 服务返回空响应")
            currentCoroutineContext().ensureActive()
            parseResponse(body, request, requestedAt).copy(model = settings.model.trim())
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

    private fun checkNetwork(wifiOnly: Boolean) {
        val manager = context.getSystemService(ConnectivityManager::class.java)
            ?: throw AiNetworkError()
        val network = manager.activeNetwork ?: throw AiNetworkError()
        val capabilities = manager.getNetworkCapabilities(network) ?: throw AiNetworkError()
        if (!capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
            throw AiNetworkError()
        }
        if (wifiOnly && !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)) {
            throw AiWifiRequired()
        }
    }

    private fun httpError(status: Int, connection: HttpURLConnection): AiException {
        val retryAfter = connection.getHeaderField("Retry-After")?.toLongOrNull()
        return when (status) {
            401 -> AiUnauthorized()
            403 -> AiForbidden()
            429 -> AiRateLimited(retryAfterSeconds = retryAfter)
            in 500..599 -> AiServerError(status)
            else -> AiHttpError(status)
        }
    }

    private fun parseResponse(
        raw: String,
        request: AiGradingRequest,
        requestedAt: Long
    ): AiSuggestion {
        val envelope = try {
            JSONObject(raw)
        } catch (_: Exception) {
            throw AiInvalidResponse("AI 服务返回的不是合法 JSON")
        }
        val responseId = envelope.optString("id").takeIf { it.isNotBlank() && it.length <= 300 }
        val modelText = extractOutputText(envelope)
        if (modelText.isBlank()) throw AiInvalidResponse("Responses 中没有可评分的文本输出")
        return AiSuggestion.fromModelJson(
            modelText, request, requestedAt = requestedAt,
            respondedAt = System.currentTimeMillis(), responseId = responseId
        )
    }

    private fun extractOutputText(envelope: JSONObject): String {
        envelope.optString("output_text").takeIf { it.isNotBlank() }?.let { return it }
        val output = envelope.opt("output") as? JSONArray ?: return ""
        val texts = mutableListOf<String>()
        for (i in 0 until output.length()) {
            val item = output.optJSONObject(i) ?: continue
            if (item.optString("type") == "reasoning") continue
            val content = item.opt("content") as? JSONArray ?: continue
            for (j in 0 until content.length()) {
                val part = content.optJSONObject(j) ?: continue
                val type = part.optString("type")
                if (type == "output_text" || type == "text") {
                    part.optString("text").takeIf { it.isNotBlank() }?.let(texts::add)
                }
            }
        }
        return texts.joinToString("\n").trim()
    }
}
