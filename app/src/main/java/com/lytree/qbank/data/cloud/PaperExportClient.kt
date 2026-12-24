package com.lytree.qbank.data.cloud

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * 整卷导出（A4 PDF）的端侧客户端（docs/25 §4.4、Task 8）。
 *
 * 只做「创建任务 → 轮询 → 下载到私有缓存」，不解析 PDF，也不改造日常答题页。
 * 产物落在 `cacheDir/print/<mode>/`，教师版永远不会进公共下载目录。
 */
object PaperExportClient {

    private const val CONNECT_TIMEOUT = 10_000
    private const val READ_TIMEOUT = 60_000
    private const val POLL_INTERVAL_MS = 800L
    private const val MAX_POLLS = 150
    private const val MAX_PDF_BYTES = 100L * 1024 * 1024

    /** 答案模式与 docs/25 §4.6 一致。 */
    enum class Mode(val code: String, val label: String, val description: String) {
        STUDENT("student", "学生版", "只有题干、材料与选项，可直接发学生"),
        PRACTICE("practice", "练习解析版", "题干加答案解析，不含评分要点"),
        TEACHER("teacher", "教师版", "题干、答案解析与评分要点齐全"),
    }

    data class Job(
        val id: String,
        val status: String,
        val mode: String,
        val pageCount: Int,
        val errorCode: String?,
    ) {
        val ready: Boolean get() = status == "ready"
        val failed: Boolean get() = status == "failed"
    }

    class ExportException(message: String, val code: String? = null) : Exception(message)

    /**
     * 生成并下载 PDF；返回本地文件。
     *
     * @param onProgress 文案进度（创建 / 排版中 / 下载），UI 线程调用
     */
    suspend fun exportPdf(
        context: Context,
        session: CloudSync.Session,
        paperGid: String,
        mode: Mode,
        onProgress: (String) -> Unit = {},
    ): File = withContext(Dispatchers.IO) {
        require(paperGid.isNotBlank()) { "这份试卷没有服务端 id，无法导出" }
        val gid = URLEncoder.encode(paperGid, "UTF-8")
        onProgress("正在创建导出任务…")
        var job = create(session, gid, mode.code)
        if (job.failed) throw ExportException(failMessage(job), job.errorCode)

        onProgress("正在排版 A4 卷面…")
        var polls = 0
        while (!job.ready && !job.failed && polls < MAX_POLLS) {
            delay(POLL_INTERVAL_MS)
            job = get(session, gid, job.id)
            polls++
        }
        if (job.failed) throw ExportException(failMessage(job), job.errorCode)
        if (!job.ready) throw ExportException("排版超时，请稍后重试", "EXPORT_NOT_READY")

        onProgress("正在下载 PDF…")
        val target = File(dir(context, mode), "$paperGid-${job.id.take(8)}.pdf")
        download(session, gid, job.id, target)
        target
    }

    /** 清理某一种模式的旧产物；切账号或内容变化后不必保留。 */
    fun clear(context: Context, mode: Mode? = null) {
        runCatching {
            val root = File(context.cacheDir, "print")
            if (mode == null) root.deleteRecursively() else dir(context, mode).deleteRecursively()
        }
    }

    fun sizeBytes(context: Context): Long = runCatching {
        File(context.cacheDir, "print").walkTopDown().filter { it.isFile }.sumOf { it.length() }
    }.getOrDefault(0L)

    private fun dir(context: Context, mode: Mode) = File(context.cacheDir, "print/${mode.code}")

    private fun failMessage(job: Job): String = when (job.errorCode) {
        "RENDERER_UNAVAILABLE" -> "服务端排版工具不可用，导出暂时关闭"
        "CONTENT_CHANGED" -> "试卷内容已变化，请重新导出"
        "EXPORT_NOT_READY" -> "排版尚未完成，请稍后重试"
        else -> "导出失败（${job.errorCode ?: job.status}）"
    }

    private fun create(session: CloudSync.Session, gid: String, mode: String): Job =
        parse(send("${session.baseUrl}/v1/papers/$gid/exports?mode=$mode", "POST", session.token))

    private fun get(session: CloudSync.Session, gid: String, id: String): Job =
        parse(send("${session.baseUrl}/v1/papers/$gid/exports/$id", "GET", session.token))

    private fun parse(json: JSONObject) = Job(
        id = json.optString("id"),
        status = json.optString("status", "queued"),
        mode = json.optString("mode", "student"),
        pageCount = json.optInt("pageCount", 0),
        errorCode = json.optString("errorCode").takeIf { it.isNotBlank() && it != "null" },
    )

    private fun send(url: String, method: String, token: String): JSONObject {
        val conn = open(url, method, token)
        return try {
            if (method == "POST") {
                // 服务端只从 query 读 mode，不需要请求体；发一个空体即可
                conn.doOutput = true
                conn.outputStream.close()
            }
            JSONObject(readText(conn))
        } finally {
            conn.disconnect()
        }
    }

    private fun download(session: CloudSync.Session, gid: String, id: String, target: File) {
        val conn = open("${session.baseUrl}/v1/papers/$gid/exports/$id/pdf", "GET", session.token)
        try {
            if (conn.responseCode !in 200..299) {
                val body = conn.errorStream?.bufferedReader()?.use { it.readText() }.orEmpty()
                val code = runCatching {
                    JSONObject(body).optJSONObject("error")?.optString("code")
                }.getOrNull()
                throw ExportException("下载失败（${conn.responseCode}）", code)
            }
            target.parentFile?.mkdirs()
            val tmp = File(target.parentFile, "${target.name}.tmp")
            var written = 0L
            conn.inputStream.use { input ->
                tmp.outputStream().use { output ->
                    val buffer = ByteArray(128 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n <= 0) break
                        written += n
                        if (written > MAX_PDF_BYTES) {
                            tmp.delete()
                            throw ExportException("导出的 PDF 超出体积上限")
                        }
                        output.write(buffer, 0, n)
                    }
                }
            }
            if (written <= 0) {
                tmp.delete()
                throw ExportException("下载到的 PDF 为空")
            }
            if (!tmp.renameTo(target)) {
                target.delete()
                if (!tmp.renameTo(target)) {
                    tmp.delete()
                    throw ExportException("无法写入 PDF 缓存")
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun open(url: String, method: String, token: String): HttpURLConnection {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = CONNECT_TIMEOUT
        conn.readTimeout = READ_TIMEOUT
        conn.setRequestProperty("accept", "application/json")
        if (token.isNotBlank()) conn.setRequestProperty("authorization", "Bearer $token")
        return conn
    }

    private fun readText(conn: HttpURLConnection): String {
        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
        if (code !in 200..299) {
            val error = runCatching { JSONObject(text).optJSONObject("error") }.getOrNull()
            throw ExportException(
                error?.optString("message")?.takeIf { it.isNotBlank() } ?: "导出服务返回 $code",
                error?.optString("code"),
            )
        }
        return text
    }
}
