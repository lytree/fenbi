package com.lytree.qbank.data.ai

import java.net.MalformedURLException
import java.net.URL

/**
 * AI 配置。[apiKey] 仅用于 UI 输入/内存传递，不参与普通设置持久化；
 * [apiKeyRef] 只表示密文是否存在的逻辑引用。真正密钥由 [AiSettingsStore]
 * 加密保存并在请求时读取。toString 永远不会输出 apiKey。
 */
data class AiSettings(
    val baseUrl: String = "",
    val model: String = "",
    val apiKey: String? = null,
    val timeoutSec: Int = DEFAULT_TIMEOUT_SEC,
    val wifiOnly: Boolean = false,
    val sendMaterialByDefault: Boolean = false,
    val apiKeyRef: String? = null,
    /** 用户已明确确认向 HTTP 明文地址发送题目和密钥；默认不允许。 */
    val allowInsecureHttp: Boolean = false,
    /** server=中心服务端统一网关；direct=自定义 OpenAI 兼容端点。 */
    val source: String = SOURCE_DIRECT
) {
    val useServerGateway: Boolean get() = source == SOURCE_SERVER
    val hasApiKey: Boolean
        get() = !apiKey.isNullOrBlank() || !apiKeyRef.isNullOrBlank()

    /** 仅检查配置格式；密钥是否真的可解密在请求时由 store 检查。 */
    fun validateForRequest(requireApiKey: Boolean = true) {
        if (useServerGateway) {
            // 网关地址来自云同步会话，模型与密钥由服务端配置；端上无需第三方 Key。
            if (source != SOURCE_SERVER) throw AiInvalidSettings("未知 AI 接入方式")
            return
        }
        if (baseUrl.isBlank()) throw AiInvalidSettings("请填写接口基础地址")
        if (model.isBlank()) throw AiInvalidSettings("请填写模型名")
        if (timeoutSec !in MIN_TIMEOUT_SEC..MAX_TIMEOUT_SEC) {
            throw AiInvalidSettings("请求超时需在 $MIN_TIMEOUT_SEC–$MAX_TIMEOUT_SEC 秒之间")
        }
        if (requireApiKey && !hasApiKey) throw AiNotConfigured("请先填写并保存 API Key")

        val url = try {
            URL(baseUrl.trim())
        } catch (_: MalformedURLException) {
            throw AiInvalidSettings("接口地址格式不正确")
        }
        if (url.protocol != "https" && url.protocol != "http") {
            throw AiInvalidSettings("接口地址仅支持 HTTP/HTTPS")
        }
        if (url.userInfo != null) {
            throw AiInvalidSettings("接口地址不能包含用户名或密码")
        }
        if (!url.query.isNullOrBlank() || !url.ref.isNullOrBlank()) {
            throw AiInvalidSettings("接口基础地址不能包含查询参数或片段")
        }
        if (url.protocol == "http" && !allowInsecureHttp) {
            throw AiInvalidSettings("HTTP 明文地址存在泄露风险，请明确确认后再使用")
        }
    }

    /** 规范化后的 Responses 端点；已以 /responses 结尾时不重复添加。 */
    fun responsesEndpoint(): String {
        validateForRequest(requireApiKey = false)
        val trimmed = baseUrl.trim().trimEnd('/')
        return if (trimmed.endsWith("/responses", ignoreCase = true)) {
            trimmed
        } else {
            "$trimmed/responses"
        }
    }

    override fun toString(): String =
        "AiSettings(baseUrl=$baseUrl, model=$model, apiKey=${if (apiKey.isNullOrEmpty()) "<none>" else "<redacted>"}, " +
            "timeoutSec=$timeoutSec, wifiOnly=$wifiOnly, sendMaterialByDefault=$sendMaterialByDefault, " +
            "hasStoredKey=${!apiKeyRef.isNullOrBlank()}, allowInsecureHttp=$allowInsecureHttp)"

    companion object {
        const val DEFAULT_TIMEOUT_SEC = 60
        const val MIN_TIMEOUT_SEC = 1
        const val MAX_TIMEOUT_SEC = 300
        const val KEY_REFERENCE = "android-keystore:default"
        const val SOURCE_DIRECT = "direct"
        const val SOURCE_SERVER = "server"
    }
}
