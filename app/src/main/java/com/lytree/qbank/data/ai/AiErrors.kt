package com.lytree.qbank.data.ai

/**
 * AI 流程的可预期失败。message 可以直接展示给用户，且不包含密钥、Authorization
 * 或题目/答案正文。取消不使用该体系：协程取消继续抛出 CancellationException。
 */
sealed class AiException(message: String, cause: Throwable? = null) : Exception(message, cause) {
    /** 稳定的机器可读状态，供 UI 显示固定文案或分支处理。 */
    open val code: String = "ai_error"
}

class AiNotConfigured(
    message: String = "请先填写接口地址、模型和 API Key"
) : AiException(message) {
    override val code: String = "not_configured"
}

class AiInvalidSettings(message: String) : AiException(message) {
    override val code: String = "invalid_settings"
}

class AiInvalidRequest(message: String) : AiException(message) {
    override val code: String = "invalid_request"
}

class AiWifiRequired(
    message: String = "当前设置仅允许在 Wi-Fi 等非计费网络下请求"
) : AiException(message) {
    override val code: String = "wifi_required"
}

class AiUnauthorized(
    message: String = "API Key 无效或已过期（401）"
) : AiException(message) {
    override val code: String = "unauthorized"
}

class AiForbidden(
    message: String = "API Key 无权访问该模型或接口（403）"
) : AiException(message) {
    override val code: String = "forbidden"
}

class AiRateLimited(
    val retryAfterSeconds: Long? = null,
    message: String = "服务端限流（429），请稍后手动重试"
) : AiException(message) {
    override val code: String = "rate_limited"
}

class AiServerError(
    val statusCode: Int,
    message: String = "AI 服务暂时不可用（$statusCode），请稍后手动重试"
) : AiException(message) {
    override val code: String = "server_error"
}

class AiHttpError(
    val statusCode: Int,
    message: String = "AI 请求失败（HTTP $statusCode）"
) : AiException(message) {
    override val code: String = "http_error"
}

/** Latest remote answer metadata is only shown to the same authenticated account. */
class AiRevisionConflict(val latest: org.json.JSONObject?, message: String = "成绩已更新，请重新核对") : AiException(message) {
    override val code: String = "revision_conflict"
}

class AiTimeout(
    message: String = "AI 请求超时，请检查网络或稍后手动重试"
) : AiException(message) {
    override val code: String = "timeout"
}

class AiNetworkError(
    message: String = "网络不可用，请检查连接后重试；仍可使用人工评分",
    cause: Throwable? = null
) : AiException(message, cause) {
    override val code: String = "network_unavailable"
}

class AiInvalidResponse(
    message: String = "AI 返回了无法识别或不符合评分规则的内容"
) : AiException(message) {
    override val code: String = "invalid_response"
}

class AiKeyStorageException(
    message: String = "无法安全读取 API Key，请清除密钥后重新填写",
    cause: Throwable? = null
) : AiException(message, cause) {
    override val code: String = "key_storage_error"
}
