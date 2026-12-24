package com.lytree.qbank.data.formula

import com.lytree.qbank.data.cloud.CloudSync
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * 公式渲染与 SVG 下载的端侧客户端（docs/25 §4.4）。
 *
 * 复用 [CloudSync.Session] 的 Bearer 令牌，不引新 HTTP 依赖；所有网络都在 IO 线程。
 * 一次最多 128 条（服务端硬上限），超出由调用方分批。
 */
object FormulaClient {

    private const val BATCH_LIMIT = 128
    private const val CONNECT_TIMEOUT = 10_000
    private const val READ_TIMEOUT = 20_000
    private const val MAX_SVG_BYTES = 2 * 1024 * 1024

    /** 批量渲染；单条失败只会体现在该条的 `status/errorCode` 上，不影响整批。 */
    suspend fun render(
        session: CloudSync.Session,
        requests: List<FormulaRequest>,
    ): List<FormulaAsset> = withContext(Dispatchers.IO) {
        if (requests.isEmpty()) return@withContext emptyList()
        val out = ArrayList<FormulaAsset>(requests.size)
        for (chunk in requests.distinctBy { it.key }.chunked(BATCH_LIMIT)) {
            out.addAll(renderChunk(session, chunk))
        }
        out
    }

    private fun renderChunk(session: CloudSync.Session, requests: List<FormulaRequest>): List<FormulaAsset> {
        val items = JSONArray()
        requests.forEach { request ->
            items.put(
                JSONObject()
                    .put("tex", request.tex)
                    .put("display", request.display)
                    .put("theme", request.theme)
            )
        }
        val body = JSONObject().put("items", items).toString()
        val conn = open("${session.baseUrl}/v1/rendering/formulas", "POST", session.token)
        return try {
            conn.doOutput = true
            conn.setRequestProperty("content-type", "application/json; charset=utf-8")
            conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val json = JSONObject(readText(conn))
            val array = json.optJSONArray("items") ?: JSONArray()
            (0 until array.length()).mapNotNull { i ->
                array.optJSONObject(i)?.let(FormulaAsset::fromJson)
            }
        } finally {
            conn.disconnect()
        }
    }

    /** 下载单个 SVG；非 200、空体或超过 2 MB 都返回 null，由调用方保留回退方案。 */
    suspend fun downloadSvg(session: CloudSync.Session, asset: FormulaAsset): ByteArray? =
        withContext(Dispatchers.IO) {
            if (!FormulaKey.isValid(asset.key)) return@withContext null
            val conn = open("${session.baseUrl}/v1/rendering/formulas/${asset.key}", "GET", session.token)
            try {
                conn.setRequestProperty("accept", "image/svg+xml")
                if (conn.responseCode !in 200..299) return@withContext null
                val bytes = conn.inputStream.use { it.readBytes() }
                if (bytes.isEmpty() || bytes.size > MAX_SVG_BYTES) null else bytes
            } catch (_: Exception) {
                null
            } finally {
                conn.disconnect()
            }
        }

    private fun open(url: String, method: String, token: String): HttpURLConnection {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = CONNECT_TIMEOUT
        conn.readTimeout = READ_TIMEOUT
        if (token.isNotBlank()) conn.setRequestProperty("authorization", "Bearer $token")
        return conn
    }

    private fun readText(conn: HttpURLConnection): String {
        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
        if (code !in 200..299) {
            val message = runCatching {
                JSONObject(text).optJSONObject("error")?.optString("message")
            }.getOrNull()
            throw CloudSync.CloudSyncException(
                message?.takeIf { it.isNotBlank() } ?: "渲染服务返回 $code",
                code = runCatching {
                    JSONObject(text).optJSONObject("error")?.optString("code")
                }.getOrNull(),
            )
        }
        return text
    }
}
