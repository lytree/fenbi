package com.lytree.qbank.data.media

import android.content.Context
import com.lytree.qbank.data.cloud.CloudSync
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

/**
 * 服务端图片（`/v1/files/{id}`）的本地缓存（docs/25 §7、Task 7）。
 *
 * 题库里的配图在服务端是媒体记录，端上必须落成真实文件才能交给 [com.lytree.qbank.ui.render.ImageLoader]。
 * 这里只做三件事：按 id 下载、原子落盘、按 id 查本地文件；**不碰**用户的本地图片、
 * 作答记录或数据库，单个资源失败也不影响其他资源。
 */
object MediaCache {

    private const val VERSION = "v1"
    private const val MAX_BYTES = 24L * 1024 * 1024
    private const val CONNECT_TIMEOUT = 10_000
    private const val READ_TIMEOUT = 30_000

    private val mutex = Mutex()
    private val inFlight = ConcurrentHashMap.newKeySet<String>()
    private val failed = ConcurrentHashMap.newKeySet<String>()

    /** 与服务端 `RenderingEndpoints.LocalFileId` 同一套识别规则。 */
    fun fileIdOf(reference: String?): String? {
        if (reference.isNullOrBlank() || reference.length > 2048) return null
        val path = runCatching {
            if (reference.startsWith("http://") || reference.startsWith("https://")) {
                URL(reference).path
            } else {
                reference
            }
        }.getOrNull() ?: reference
        val at = path.indexOf("/v1/files/", ignoreCase = true)
        if (at < 0) return null
        val id = path.substring(at + "/v1/files/".length).split('/', '?', '#').first()
        return id.takeIf { it.isNotEmpty() && it.length <= 128 }
    }

    fun cachedFile(context: Context, fileId: String): File? {
        if (!isSafeFileId(fileId)) return null
        val file = File(dir(context), fileId)
        return file.takeIf { it.isFile && it.length() > 0 }
    }

    /** 已经下载过就直接返回；未登录或失败返回 null，由 ImageLoader 显示原有错误态。 */
    suspend fun ensureOne(context: Context, fileId: String): File? {
        cachedFile(context, fileId)?.let { return it }
        if (!isSafeFileId(fileId) || fileId in failed) return null
        val session = CloudSync.load(context) ?: return null
        val claimed = mutex.withLock { inFlight.add(fileId) }
        if (!claimed) return cachedFile(context, fileId)
        return try {
            download(context, session, fileId)
        } finally {
            mutex.withLock { inFlight.remove(fileId) }
        }
    }

    /**
     * 批量预取；返回成功数量。单个 404 / 超时不中断整批，也不会删除已下载的文件。
     */
    suspend fun ensure(
        context: Context,
        fileIds: Collection<String>,
        onProgress: (done: Int, total: Int) -> Unit = { _, _ -> },
    ): Int = withContext(Dispatchers.IO) {
        val unique = fileIds.filter(::isSafeFileId).distinct()
        if (unique.isEmpty()) return@withContext 0
        val session = CloudSync.load(context) ?: return@withContext 0
        var done = 0
        for (id in unique) {
            if (cachedFile(context, id) == null && id !in failed) {
                val claimed = mutex.withLock { inFlight.add(id) }
                if (claimed) {
                    try {
                        download(context, session, id)
                    } finally {
                        mutex.withLock { inFlight.remove(id) }
                    }
                }
            }
            done++
            onProgress(done, unique.size)
        }
        unique.count { cachedFile(context, it) != null }
    }

    fun clear(context: Context) {
        synchronized(this) { failed.clear() }
        runCatching { root(context).deleteRecursively() }
    }

    /** 按引用回收单个媒体文件；只删缓存目录内的安全文件名。 */
    fun remove(context: Context, fileId: String) {
        if (!isSafeFileId(fileId)) return
        runCatching { File(dir(context), fileId).delete() }
        synchronized(this) { failed.remove(fileId) }
    }

    fun sizeBytes(context: Context): Long = runCatching {
        root(context).walkTopDown().filter { it.isFile }.sumOf { it.length() }
    }.getOrDefault(0L)

    // ---------------------------------------------------------------- 下载

    private fun download(context: Context, session: CloudSync.Session, fileId: String): File? {
        val conn = runCatching {
            (URL("${session.baseUrl}/v1/files/$fileId").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = CONNECT_TIMEOUT
                readTimeout = READ_TIMEOUT
                setRequestProperty("authorization", "Bearer ${session.token}")
            }
        }.getOrNull() ?: return null
        return try {
            if (conn.responseCode !in 200..299) {
                failed.add(fileId)
                return null
            }
            val declared = conn.getHeaderField("content-length")?.toLongOrNull() ?: -1L
            if (declared > MAX_BYTES) {
                failed.add(fileId)
                return null
            }
            val target = File(dir(context).apply { mkdirs() }, fileId)
            val tmp = File(target.parentFile, "$fileId.tmp")
            var written = 0L
            conn.inputStream.use { input ->
                tmp.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n <= 0) break
                        written += n
                        if (written > MAX_BYTES) {
                            tmp.delete()
                            failed.add(fileId)
                            return null
                        }
                        output.write(buffer, 0, n)
                    }
                }
            }
            if (written <= 0 || (declared > 0 && declared != written)) {
                tmp.delete()
                failed.add(fileId)
                return null
            }
            if (!tmp.renameTo(target)) {
                target.delete()
                if (!tmp.renameTo(target)) {
                    tmp.delete()
                    failed.add(fileId)
                    return null
                }
            }
            target.takeIf { it.isFile && it.length() > 0 }
        } catch (_: Exception) {
            failed.add(fileId)
            null
        } finally {
            conn.disconnect()
        }
    }

    private fun root(context: Context) = File(context.filesDir, "media-cache/$VERSION")

    private fun dir(context: Context): File = root(context)

    /** 文件 id 只允许安全字符，杜绝 `..` 之类的路径穿越。 */
    internal fun isSafeFileId(id: String): Boolean =
        id.isNotEmpty() && id.length <= 128 &&
            id.all { it.isLetterOrDigit() || it == '-' || it == '_' || it == '.' } &&
            !id.contains("..")
}
