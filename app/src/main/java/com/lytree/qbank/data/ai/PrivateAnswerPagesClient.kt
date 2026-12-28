package com.lytree.qbank.data.ai

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import com.lytree.qbank.data.cloud.CloudSync
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/** Owner-authenticated, non-cached historical photographs. Never use the public media loader. */
class PrivateAnswerPagesClient(private val context: Context) {
    data class Page(val id: String, val order: Int, val sha256: String, val mime: String, val bytes: Int)
    class Manifest internal constructor(
        val revision: Int, val expected: Int, val missing: List<Int>, val frozenAt: Long,
        val frozenAnswerRev: Int, val pages: List<Page>, internal val session: CloudSync.Session,
        internal val path: String
    )
    private fun id(value: String): String {
        if (!value.matches(Regex("[A-Za-z0-9._:-]{1,160}"))) throw AiInvalidRequest("历史原稿标识无效")
        return value.replace(":", "%3A")
    }
    private fun path(record: String, question: String) = "/v1/records/${id(record)}/questions/${id(question)}/private-pages"

    private fun fetch(session: CloudSync.Session, path: String, limit: Int, image: Page? = null): ByteArray? {
        if (CloudSync.load(context) != session) throw AiInvalidRequest("账号已变化")
        val connection = (URL(session.baseUrl + path).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 12000
            readTimeout = 20000
            instanceFollowRedirects = false
            useCaches = false
            setRequestProperty("Authorization", "Bearer ${session.token}")
            setRequestProperty("Cache-Control", "no-store")
            setRequestProperty("Accept", image?.mime ?: "application/json")
        }
        try {
            val status = connection.responseCode
            if (image == null && status == 404) return null
            if (image == null && status == 503) throw AiInvalidRequest("中心原稿状态不可用，不能排除图片作答")
            if (status !in 200..299) throw AiHttpError(status, "无法读取私有原稿（HTTP $status）")
            if (image != null && (connection.contentType.orEmpty().substringBefore(";").trim() != image.mime ||
                    !connection.getHeaderField("Cache-Control").orEmpty().contains("no-store", ignoreCase = true)))
                throw AiInvalidResponse("原稿响应类型或缓存策略不安全")
            val bytes = connection.inputStream.use { input ->
                java.io.ByteArrayOutputStream().use { out ->
                    val buffer = ByteArray(8192)
                    while(true) {
                        val size = input.read(buffer)
                        if (size < 0) break
                        if (out.size() + size > limit) throw AiInvalidResponse("原稿响应过大")
                        out.write(buffer, 0, size)
                    }
                    out.toByteArray()
                }
            }
            if (CloudSync.load(context) != session) throw AiInvalidRequest("账号已变化")
            return bytes
        } finally { connection.disconnect() }
    }

    suspend fun manifest(record: String, question: String): Manifest? = withContext(Dispatchers.IO) {
        val session = CloudSync.load(context) ?: return@withContext null
        val path = path(record, question)
        val raw = fetch(session, path, 64*1024) ?: return@withContext null
        val json = JSONObject(raw.toString(Charsets.UTF_8))
        val arr = json.optJSONArray("pages") ?: throw AiInvalidResponse("原稿目录无效")
        if (arr.length() > 40) throw AiInvalidResponse("原稿目录页数过多")
        val pages = (0 until arr.length()).map { index ->
            val page = arr.getJSONObject(index)
            val pageId = page.getString("pageId")
            if (!pageId.matches(Regex("[A-Za-z0-9_-]{1,160}"))) throw AiInvalidResponse("原稿页标识无效")
            val hash = page.getString("sha256")
            val mime = page.getString("contentType")
            val bytes = page.getInt("byteLength")
            val order = page.getInt("order")
            if (!hash.matches(Regex("[0-9a-f]{64}")) || mime !in setOf("image/jpeg", "image/png") ||
                bytes !in 1..10*1024*1024 || order !in 1..40) throw AiInvalidResponse("原稿页数据无效")
            Page(pageId, order, hash, mime, bytes)
        }.sortedBy { it.order }
        val missingRows = json.optJSONArray("missingPages") ?: throw AiInvalidResponse("原稿缺页状态未知")
        val missing = (0 until missingRows.length()).map { missingRows.getInt(it) }
        val expected = json.optInt("expectedPages")
        if (pages.map { it.id }.distinct().size != pages.size || pages.map { it.order }.distinct().size != pages.size ||
            expected !in 0..40 || missing.any { it !in 1..40 }) throw AiInvalidResponse("原稿目录秩序无效")
        Manifest(json.optInt("revision"), expected, missing,
            json.optLong("frozenAt"), json.optInt("frozenAnswerRev"), pages, session, path)
    }

    suspend fun page(manifest: Manifest, page: Page): Bitmap = withContext(Dispatchers.IO) {
        if (page !in manifest.pages || manifest.frozenAt <= 0 || manifest.frozenAnswerRev <= 0)
            throw AiInvalidRequest("只有冻结后的历史原稿才可查看")
        val raw = fetch(manifest.session, manifest.path + "/" + id(page.id), page.bytes, page)
            ?: throw AiInvalidResponse("原稿页不存在")
        val hash = MessageDigest.getInstance("SHA-256").digest(raw).joinToString("") { "%02x".format(it.toInt() and 0xff) }
        if (raw.size != page.bytes || hash != page.sha256) throw AiInvalidResponse("原稿校验失败")
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(raw, 0, raw.size, bounds)
        if (bounds.outWidth !in 1..20000 || bounds.outHeight !in 1..20000) throw AiInvalidResponse("原稿尺寸无效")
        var sample = 1
        while (bounds.outWidth/sample > 2048 || bounds.outHeight/sample > 2048) sample *= 2
        BitmapFactory.decodeByteArray(raw, 0, raw.size, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: throw AiInvalidResponse("原稿图片无法读取")
    }
}
