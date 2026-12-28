package com.lytree.qbank.data.offline

import android.content.Context
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.LibraryPrefetch
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.db.SetImport
import com.lytree.qbank.data.media.MediaCache
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.SocketTimeoutException
import java.security.MessageDigest

/**
 * 按卷的离线下载仓库：单卷 / 整组 / 多选都展开成卷任务，串行下载、去重、可取消重试。
 *
 * 下载先停在内存里校验结构与哈希，再交给 [QBankDb.installPaperPackage] 在一个事务里安装；
 * 任何一步失败都只把任务标成 failed，旧包与学习数据保持原样。任务写入 `download_tasks`，
 * 进程被杀后由 [resume] 把 downloading / verifying / installing 重新排队。
 */
class PaperDownloadRepository(
    private val context: Context,
    private val db: QBankDb,
    private val autoStart: Boolean = true,
) {

    fun interface PaperFetcher {
        suspend fun fetch(paperGid: String): CloudSync.FetchedPaper

        /** 下载前即时版本；用于比对详情返回的指纹，旧服务端返回 null 时跳过。 */
        suspend fun versionOf(@Suppress("UNUSED_PARAMETER") paperGid: String): CloudSync.VersionEntry? = null
    }

    private val _tasks = MutableStateFlow<List<DownloadTask>>(emptyList())
    val tasks: StateFlow<List<DownloadTask>> = _tasks

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val gate = Mutex()
    private var fetcher: PaperFetcher? = null
    private var worker: Job? = null
    private var runningJob: Job? = null

    @Volatile
    private var runningGid: String? = null

    fun bind(fetcher: PaperFetcher?) {
        this.fetcher = fetcher
    }

    suspend fun refreshTasks(): List<DownloadTask> = withContext(Dispatchers.IO) {
        val list = db.listDownloadTasks()
        _tasks.value = list
        list
    }

    suspend fun enqueuePaper(paperGid: String): DownloadTask? =
        enqueuePapers(listOf(paperGid)).firstOrNull()

    /** 同一份卷重复选择时沿用已有排队任务；已结束的任务重新排队，不会产生第二条记录。 */
    suspend fun enqueuePapers(paperGids: Collection<String>): List<DownloadTask> =
        withContext(Dispatchers.IO) {
            val tasks = distinctPaperGids(paperGids).mapNotNull { db.enqueueDownloadTask(it) }
            publish()
            ensureWorker()
            tasks
        }

    suspend fun enqueueSet(setGid: String): List<DownloadTask> =
        enqueuePapers(db.paperGidsForSetGid(setGid))

    suspend fun cancel(paperGid: String): Boolean = withContext(Dispatchers.IO) {
        val task = db.findDownloadTask(paperGid) ?: return@withContext false
        if (!task.active) return@withContext false
        db.updateDownloadTask(
            task.copy(
                state = DownloadTask.STATE_CANCELLED,
                errorCode = "cancelled",
                errorMessage = "已取消",
            )
        )
        if (runningGid == paperGid) runningJob?.cancel()
        publish()
        true
    }

    suspend fun retry(paperGid: String): Boolean = withContext(Dispatchers.IO) {
        val task = db.findDownloadTask(paperGid) ?: return@withContext false
        db.updateDownloadTask(
            task.copy(
                state = DownloadTask.STATE_QUEUED,
                progress = 0f,
                downloadedBytes = 0,
                errorCode = "",
                errorMessage = "",
            )
        )
        publish()
        ensureWorker()
        true
    }

    suspend fun cancelAll() = withContext(Dispatchers.IO) {
        db.listDownloadTasks().filter { it.active }.forEach { cancel(it.paperGid) }
    }

    suspend fun retryFailed() = withContext(Dispatchers.IO) {
        db.listDownloadTasks().filter { it.state == DownloadTask.STATE_FAILED }
            .forEach { retry(it.paperGid) }
    }

    /** 重启恢复：把中断态改回 queued，再继续跑队列。 */
    suspend fun resume(nextFetcher: PaperFetcher? = this.fetcher): Int = withContext(Dispatchers.IO) {
        if (nextFetcher != null) this@PaperDownloadRepository.fetcher = nextFetcher
        val requeued = db.requeueInterruptedDownloadTasks()
        publish()
        ensureWorker()
        requeued
    }

    fun resumeAsync() {
        scope.launch { resume() }
    }

    /** 默认删除只清正文与离线资源，保留记录、草稿、收藏、笔记与复习事件。 */
    suspend fun deleteDownload(paperGid: String): Boolean = withContext(Dispatchers.IO) {
        val urls = db.offlineResourceUrls(paperGid)
        val task = db.findDownloadTask(paperGid)
        if (task?.active == true) {
            db.updateDownloadTask(task.copy(state = DownloadTask.STATE_CANCELLED))
            if (runningGid == paperGid) runningJob?.cancelAndJoin()
        }
        val removed = db.deletePaperDownload(paperGid)
        if (removed) {
            urls.forEach { url ->
                if (db.offlineResourceReferenceCount(url) == 0) {
                    MediaCache.fileIdOf(url)?.let { MediaCache.remove(context, it) }
                }
            }
        }
        publish()
        removed
    }

    /** 轻量版本检查：只请求目录版本，304 或未变化时返回 0。 */
    suspend fun checkUpdates(
        session: CloudSync.Session,
        paperGids: Collection<String> = db.listDownloadedPaperGids(),
    ): Int = withContext(Dispatchers.IO) {
        val gids = distinctPaperGids(paperGids)
        if (gids.isEmpty()) return@withContext 0
        val check = CloudSync.fetchVersions(session, gids)
        if (check.notModified) return@withContext 0
        var updates = 0
        check.entries.forEach { entry ->
            db.updatePaperRemoteVersions(
                entry.paperGid, entry.contentRev, entry.rev, entry.updatedAt, entry.contentHash,
            )
            val local = db.paperVersionByGid(entry.paperGid) ?: return@forEach
            val remote = ContentVersion(entry.contentRev, entry.rev, entry.updatedAt, entry.contentHash)
            if (hasContentUpdate(remote, local)) updates++
        }
        publish()
        updates
    }

    /** 等到指定卷的任务全部结束；供「全量同步」这种需要串行等待的场景。 */
    suspend fun awaitIdle(paperGids: Collection<String>? = null) {
        val set = paperGids?.toSet()
        _tasks.first { list ->
            list.filter { set == null || it.paperGid in set }.all { it.terminal }
        }
    }

    private suspend fun ensureWorker() {
        if (!autoStart || fetcher == null) return
        gate.withLock {
            if (worker?.isActive == true) return
            worker = scope.launch { loop() }
        }
    }

    private suspend fun loop() {
        while (true) {
            val task = db.nextQueuedDownloadTask() ?: break
            val job = scope.launch { runTask(task) }
            runningJob = job
            job.join()
            runningJob = null
        }
        publish()
    }

    private suspend fun runTask(task: DownloadTask) {
        runningGid = task.paperGid
        var current = task.copy(
            state = DownloadTask.STATE_DOWNLOADING,
            progress = 0f,
            downloadedBytes = 0,
            errorCode = "",
            errorMessage = "",
            attempts = task.attempts + 1,
        )
        db.updateDownloadTask(current)
        publish()
        try {
            val fetch = fetcher ?: throw DownloadFailure("unauthorized", "请先登录服务器")
            val fetched = fetch.fetch(task.paperGid)

            current = current.copy(
                state = DownloadTask.STATE_VERIFYING,
                progress = 0.85f,
                downloadedBytes = fetched.sizeBytes,
                totalBytes = fetched.sizeBytes,
            )
            db.updateDownloadTask(current)
            publish()
            verify(task.paperGid, fetched, fetch)

            current = current.copy(state = DownloadTask.STATE_INSTALLING, progress = 0.95f)
            db.updateDownloadTask(current)
            publish()

            val media = LibraryPrefetch.collectImageIds(
                listOf(SetImport("在线题库", "在线题库", listOf(fetched.paper), gid = fetched.paper.setGid))
            )
            // 先把配图尽力预取到本机，manifest 才能写入真实资源哈希；失败不影响正文安装。
            if (media.isNotEmpty()) {
                runCatching {
                    LibraryPrefetch.prefetch(
                        context,
                        listOf(SetImport("在线题库", "在线题库", listOf(fetched.paper), gid = fetched.paper.setGid)),
                    )
                }
            }
            db.installPaperPackage(
                paper = fetched.paper,
                setTitle = db.catalogSetTitleForPaperGid(task.paperGid),
                manifestJson = manifest(fetched, media),
                mediaUrls = media,
                privateEvidence = fetched.privateEvidence.takeIf { rows ->
                    val current = CloudSync.load(context)?.let { com.lytree.qbank.data.db.PrivateQuestionEvidence.Owner.of(it) }
                    current != null && current == rows.firstOrNull()?.owner && rows.all { it.owner == current }
                }.orEmpty(),
            )

            current = current.copy(
                state = DownloadTask.STATE_DOWNLOADED,
                progress = 1f,
                downloadedBytes = fetched.sizeBytes,
                totalBytes = fetched.sizeBytes,
            )
            db.updateDownloadTask(current)
        } catch (cancelled: CancellationException) {
            db.updateDownloadTask(
                current.copy(
                    state = DownloadTask.STATE_CANCELLED,
                    errorCode = "cancelled",
                    errorMessage = "已取消",
                )
            )
            throw cancelled
        } catch (e: Exception) {
            val failure = e as? DownloadFailure
            db.updateDownloadTask(
                current.copy(
                    state = DownloadTask.STATE_FAILED,
                    errorCode = failure?.code ?: classify(e),
                    errorMessage = failure?.message ?: e.message.orEmpty().ifBlank { "下载失败" },
                )
            )
        } finally {
            runningGid = null
            publish()
        }
    }

    private suspend fun verify(
        paperGid: String,
        fetched: CloudSync.FetchedPaper,
        fetch: PaperFetcher,
    ) {
        if (fetched.paper.questions.isEmpty()) {
            throw DownloadFailure("invalid_payload", "试卷没有可下载的题目")
        }
        if (fetched.paper.questions.any { it.stem.isBlank() }) {
            throw DownloadFailure("invalid_payload", "试卷结构不完整，已保留旧包")
        }
        // 只和「下载前即时版本」比对，避免拿上次目录的旧指纹误伤正常更新。
        val expected = runCatching { fetch.versionOf(paperGid)?.contentHash }.getOrNull().orEmpty()
        if (expected.isNotBlank() && fetched.contentHash.isNotBlank() && expected != fetched.contentHash) {
            throw DownloadFailure("checksum_mismatch", "内容指纹不一致，已保留旧包")
        }
    }

    private fun classify(error: Exception): String = when (error) {
        is CloudSync.CloudSyncException -> error.code ?: "server_unavailable"
        is SocketTimeoutException -> "offline"
        is IOException -> "offline"
        else -> "unknown"
    }

    private fun manifest(fetched: CloudSync.FetchedPaper, media: List<String>): String {
        val paper = fetched.paper
        val resources = JSONArray()
        media.forEach { fileId ->
            val file = MediaCache.cachedFile(context, fileId) ?: return@forEach
            val sha256 = sha256(file)
            if (sha256.isBlank()) return@forEach
            resources.put(JSONObject().apply {
                put("kind", "image")
                put("url", "/v1/files/$fileId")
                put("sha256", sha256)
                put("sizeBytes", file.length())
            })
        }
        return JSONObject().apply {
            put("schemaVersion", 1)
            put("contractVersion", 1)
            put("scope", "paper")
            put("gid", paper.gid)
            put("setGid", paper.setGid)
            put("contentRev", paper.contentRev)
            put("rev", paper.rev)
            put("updatedAt", paper.updatedAt)
            put("contentHash", fetched.contentHash)
            put("questionCount", paper.questions.size)
            put("installedAt", System.currentTimeMillis())
            put("sizeBytes", fetched.sizeBytes)
            put("resources", resources)
        }.toString()
    }

    private fun sha256(file: File): String = runCatching {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        digest.digest().joinToString("") { "%02x".format(it) }
    }.getOrDefault("")

    private fun publish() {
        _tasks.value = db.listDownloadTasks()
    }

    private class DownloadFailure(val code: String, message: String) : Exception(message)
}

/** 进程级单例：界面只拿仓库，不自己维护队列。 */
object PaperDownloads {

    @Volatile
    private var instance: PaperDownloadRepository? = null

    fun repository(context: Context): PaperDownloadRepository {
        instance?.let { return it }
        return synchronized(this) {
            instance ?: PaperDownloadRepository(context.applicationContext, QBankDb.get(context))
                .also { instance = it }
        }
    }

    fun bindSession(context: Context, session: CloudSync.Session?): PaperDownloadRepository {
        val repo = repository(context)
        repo.bind(session?.let { CloudPaperFetcher(it) })
        return repo
    }

    fun resume(context: Context) {
        val session = CloudSync.load(context) ?: return
        bindSession(context, session).resumeAsync()
    }
}

/** 真网络实现：只按卷拉详情，版本检查另走轻量目录接口。 */
class CloudPaperFetcher(private val session: CloudSync.Session) : PaperDownloadRepository.PaperFetcher {
    override suspend fun fetch(paperGid: String): CloudSync.FetchedPaper =
        CloudSync.fetchPaper(session, paperGid)

    override suspend fun versionOf(paperGid: String): CloudSync.VersionEntry? =
        CloudSync.fetchVersions(session, listOf(paperGid)).entries.firstOrNull()
}
