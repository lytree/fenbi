package com.lytree.qbank.data.cloud

import android.content.Context
import android.util.Base64
import com.lytree.qbank.data.db.PaperImport
import com.lytree.qbank.data.model.Option
import com.lytree.qbank.data.model.PaperKind
import com.lytree.qbank.data.model.PaperProfile
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.offline.CatalogPaper
import com.lytree.qbank.data.offline.CatalogSet
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * 中心服务端（docs/20 P3）的端侧客户端：登录、上传备份包、列快照、下载快照。
 *
 * 用 HttpURLConnection，不引新依赖；所有网络都在 IO 线程。
 * 令牌存 SharedPreferences，只用于这台设备；退出登录只清本地令牌，不动服务端数据。
 */
object CloudSync {

    private const val PREFS = "qbank-cloud"
    private const val KEY_BASE = "baseUrl"
    private const val KEY_ID = "identifier"
    private const val KEY_ACCOUNT_ID = "accountId"
    private const val KEY_TOKEN = "token"
    private const val KEY_EXPIRES = "expiresAt"

    private const val CONNECT_TIMEOUT = 15_000
    private const val READ_TIMEOUT = 60_000

    data class Session(
        val baseUrl: String,
        val identifier: String,
        val token: String,
        val expiresAt: Long,
        val accountId: String? = null,
    )

    data class Snapshot(
        val id: String,
        val device: String,
        val bytes: Long,
        val createdAt: Long,
        val versionName: String,
        val papers: Int,
        val questions: Int,
    )

    class CloudSyncException(message: String, val code: String? = null, val httpStatus: Int? = null) : Exception(message)

    /** 服务端变更流里的一条（docs/21 6.1）；payload 只有 expand=true 时才内联。 */
    data class Change(
        val seq: Long,
        val entity: String,
        val gid: String,
        val op: String,
        val rev: Int,
        val updatedAt: Long,
        val payload: JSONObject? = null,
    )

    data class ChangesPage(
        val changes: List<Change>,
        val nextCursor: Long,
        val hasMore: Boolean,
        val headCursor:Long?=null,
        val cursorAhead:Boolean=false,
        val resetRequired:Boolean=false,
        val restoreGeneration:String?=null,
    )

    /** 一页轻量目录版本；不含题目正文。 */
    data class VersionEntry(
        val paperGid: String,
        val contentRev: Int,
        val rev: Int,
        val updatedAt: Long,
        val contentHash: String,
    )

    data class VersionCheck(
        val entries: List<VersionEntry>,
        val etag: String? = null,
        val notModified: Boolean = false,
    )

    /** 下载详情：正文 + 服务端指纹 + 字节大小。 */
    data class FetchedPaper(
        val paper: PaperImport,
        val contentHash: String,
        val sizeBytes: Long,
        val privateEvidence: List<com.lytree.qbank.data.db.PrivateQuestionEvidence.Download> = emptyList(),
    )

    /** 幂等上行的逐条结果（docs/21 6.2）。 */
    data class PushOutcome(
        val index: Int,
        val status: String,
        val rev: Int = 0,
        val seq: Long = 0,
        val serverRev: Int = 0,
        val error: JSONObject? = null,
        /** merged 时服务端保留的值（笔记 / 收藏）。 */
        val value: JSONObject? = null,
        /** conflict 时服务端的当前内容。 */
        val serverPayload: JSONObject? = null,
    )

    // ---------------------------------------------------------------- 本地会话

    fun load(context: Context): Session? {
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).all
        val base = p[KEY_BASE] as? String ?: return null
        val id = p[KEY_ID] as? String ?: return null
        val token = p[KEY_TOKEN] as? String ?: return null
        val expires = p[KEY_EXPIRES] as? Long ?: 0L
        if (token.isBlank() || expires in 1..System.currentTimeMillis()) return null
        return Session(base,id,token,expires,(p[KEY_ACCOUNT_ID] as? String)?.takeIf { it.isNotBlank() })
    }

    /** Identity only; an expired account remains the owner of offline sessions until explicit logout. */
    data class SavedStudyIdentity(val baseUrl: String, val identifier: String, val accountId: String?)
    internal fun savedStudyIdentity(context: Context): SavedStudyIdentity? {
        val snapshot = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).all
        val base = snapshot[KEY_BASE] as? String ?: return null
        val id = snapshot[KEY_ID] as? String ?: return null
        return SavedStudyIdentity(base,id,(snapshot[KEY_ACCOUNT_ID] as? String)?.takeIf { it.isNotBlank() })
    }
    internal fun savedIdentity(context: Context): Pair<String, String>? =
        savedStudyIdentity(context)?.let { it.baseUrl to it.identifier }

    /** Resolve pre-M1 saved sessions only from authenticated /me. No inferred identity and no migration of unclaimed local rows. */
    suspend fun resolveStudyAccount(context: Context, session: Session): Session = withContext(Dispatchers.IO) {
        if (!session.accountId.isNullOrBlank()) return@withContext session
        val me = getJson("${session.baseUrl}/v1/me", session.token)
        val id = me.optString("accountId").takeIf { it.isNotBlank() }
            ?: throw CloudSyncException("服务器未提供稳定账号标识，学习记录暂留本机")
        synchronized(this@CloudSync) {
            check(load(context) == session) { "登录已变更" }
            check(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_ACCOUNT_ID,id).commit())
        }
        val resolved = session.copy(accountId=id)
        RecordSyncCoordinator.request(context)
        resolved
    }

    @Synchronized fun save(context: Context, session: Session) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY_BASE, session.baseUrl)
            .putString(KEY_ID, session.identifier)
            .putString(KEY_ACCOUNT_ID, session.accountId)
            .putString(KEY_TOKEN, session.token)
            .putLong(KEY_EXPIRES, session.expiresAt)
            .apply()
        RecordSyncCoordinator.request(context)
        StudySyncCoordinator.request(context)
    }

    @Synchronized fun clear(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
    }

    /** 允许只填主机名：没有协议时补 http://；末尾斜杠去掉。 */
    internal fun normalizeBaseUrl(raw: String): String? {
        val text = raw.trim().trimEnd('/')
        if (text.isEmpty()) return null
        val withScheme = if (text.startsWith("http://") || text.startsWith("https://")) text else "http://$text"
        return runCatching { URL(withScheme) }.getOrNull()
            ?.takeIf { it.host.isNotBlank() }
            ?.let {
                val port = if (it.port > 0) ":${it.port}" else ""
                "${it.protocol}://${it.host}$port${it.path.trimEnd('/')}"
            }
    }

    // ---------------------------------------------------------------- 网络

    suspend fun login(context: Context, baseUrl: String, identifier: String, password: String): Session =
        withContext(Dispatchers.IO) {
            val base = normalizeBaseUrl(baseUrl)
                ?: throw CloudSyncException("服务地址不对，例：http://192.168.1.10:8787")
            val body = JSONObject()
                .put("identifier", identifier.trim())
                .put("password", password)
                .toString()
            val conn = open("$base/v1/auth/login", "POST", null)
            try {
                conn.doOutput = true
                conn.setRequestProperty("content-type", "application/json; charset=utf-8")
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                val text = readText(conn)
                val json = JSONObject(text)
                val session = Session(
                    baseUrl = base,
                    identifier = json.optString("identifier", identifier.trim()),
                    token = json.getString("accessToken"),
                    expiresAt = json.optLong("expiresAt", System.currentTimeMillis() + 24 * 60 * 60 * 1000),
                    accountId = json.optString("accountId").takeIf { it.isNotBlank() },
                )
                save(context, session)
                session
            } finally {
                conn.disconnect()
            }
        }

    /** 上传现有备份 zip；manifestJson 由 BackupArchive.Manifest 序列化而来。 */
    suspend fun upload(
        session: Session,
        file: File,
        manifestJson: String,
        device: String,
        onProgress: (Float) -> Unit = {},
    ): Snapshot = withContext(Dispatchers.IO) {
        if (!file.isFile || file.length() == 0L) throw CloudSyncException("备份包不存在或为空")
        val conn = open("${session.baseUrl}/v1/backups/files", "POST", session.token)
        try {
            conn.doOutput = true
            conn.setFixedLengthStreamingMode(file.length())
            conn.setRequestProperty("content-type", "application/zip")
            conn.setRequestProperty("x-qbank-device", device)
            conn.setRequestProperty(
                "x-qbank-manifest",
                Base64.encodeToString(manifestJson.toByteArray(Charsets.UTF_8), Base64.NO_WRAP),
            )
            file.inputStream().use { input ->
                conn.outputStream.use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var sent = 0L
                    while (true) {
                        val n = input.read(buffer)
                        if (n <= 0) break
                        output.write(buffer, 0, n)
                        sent += n
                        onProgress((sent.toFloat() / file.length()).coerceIn(0f, 1f))
                    }
                }
            }
            parseSnapshot(JSONObject(readText(conn)))
        } finally {
            conn.disconnect()
        }
    }

    suspend fun deleteSnapshot(session: Session, id: String) {
        require(id.matches(Regex("[a-zA-Z0-9_-]+")))
        withContext(Dispatchers.IO) {
            val conn = open("${session.baseUrl}/v1/backups/files/$id", "DELETE", session.token)
            try {
                readText(conn)
            } finally {
                conn.disconnect()
            }
        }
    }

    suspend fun list(session: Session): List<Snapshot> = withContext(Dispatchers.IO) {
        val conn = open("${session.baseUrl}/v1/backups/files", "GET", session.token)
        try {
            parseSnapshotList(JSONObject(readText(conn)))
        } finally {
            conn.disconnect()
        }
    }

    /** 下载快照到本地文件；调用方再交给 BackupManager.restore。 */
    suspend fun download(
        session: Session,
        snapshotId: String,
        target: File,
        onProgress: (Float) -> Unit = {},
    ): File = withContext(Dispatchers.IO) {        val conn = open("${session.baseUrl}/v1/backups/files/$snapshotId", "GET", session.token)
        try {
            val total = conn.getHeaderField("content-length")?.toLongOrNull() ?: -1L
            target.parentFile?.mkdirs()
            conn.inputStream.use { input ->
                target.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var read = 0L
                    while (true) {
                        val n = input.read(buffer)
                        if (n <= 0) break
                        output.write(buffer, 0, n)
                        read += n
                        if (total > 0) onProgress((read.toFloat() / total).coerceIn(0f, 1f))
                    }
                }
            }
            if (target.length() == 0L) throw CloudSyncException("下载到的备份包为空")
            target
        } finally {
            conn.disconnect()
        }
    }

    // ---------------------------------------------------------------- 增量同步（docs/20 P4）

    /** 拉取增量变更：cursor=0 表示首次同步；返回新游标与是否还有更多。 */
    suspend fun changes(
        session: Session,
        cursor: Long,
        limit: Int = 200,
        expand: Boolean = false,
        scope: String? = null,
    ): ChangesPage = withContext(Dispatchers.IO) {
        val url = "${session.baseUrl}/v1/sync/changes?cursor=$cursor&limit=$limit" +
            (if (expand) "&expand=true" else "") + (if(scope == StudyContract.SCOPE) "&scope=${StudyContract.SCOPE}" else "")
        val json = getJson(url, session.token)
        val array = json.optJSONArray("changes") ?: JSONArray()
        val list = (0 until array.length()).mapNotNull { i ->
            val item = array.optJSONObject(i) ?: return@mapNotNull null
            Change(
                seq = item.optLong("seq", 0),
                entity = item.optString("entity"),
                gid = item.optString("gid"),
                op = item.optString("op", "upsert"),
                rev = item.optInt("rev", 0),
                updatedAt = item.optLong("updatedAt", 0),
                payload = item.optJSONObject("payload"),
            )
        }
        ChangesPage(
            changes = list,
            nextCursor = json.optString("nextCursor").toLongOrNull() ?: cursor,
            hasMore = json.optBoolean("hasMore", false),
            headCursor=json.optString("headCursor").toLongOrNull(),
            cursorAhead=json.optBoolean("cursorAhead"),
            resetRequired=json.optBoolean("resetRequired"),
            restoreGeneration=json.optString("restoreGeneration").takeIf{it.isNotBlank()},
        )
    }

    /**
     * 幂等上行：items 里每条形如
     * `{entity, gid, op, baseRev, clientUpdatedAt, payload}`。
     */
    suspend fun push(
        session: Session,
        items: JSONArray,
        idempotencyKey: String? = null,
        deviceId: String = "",
    ): List<PushOutcome> = withContext(Dispatchers.IO) {
        val body = JSONObject().put("items", items).toString()
        val conn = open("${session.baseUrl}/v1/sync/push", "POST", session.token)
        try {
            conn.doOutput = true
            conn.setRequestProperty("content-type", "application/json; charset=utf-8")
            if (!idempotencyKey.isNullOrBlank()) conn.setRequestProperty("Idempotency-Key", idempotencyKey)
            if (deviceId.isNotBlank()) conn.setRequestProperty("x-qbank-device", deviceId)
            conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val json = JSONObject(readText(conn))
            val array = json.optJSONArray("results") ?: JSONArray()
            (0 until array.length()).mapNotNull { i ->
                val item = array.optJSONObject(i) ?: return@mapNotNull null
                PushOutcome(
                    index = item.optInt("index", i),
                    status = item.optString("status"),
                    rev = item.optInt("rev", 0),
                    seq = item.optLong("seq", 0),
                    serverRev = item.optInt("serverRev", 0),
                    error = item.optJSONObject("error"),
                    value = item.optJSONObject("value"),
                    serverPayload = item.optJSONObject("serverPayload"),
                )
            }
        } finally {
            conn.disconnect()
        }
    }

    /** 同步状态：设置页展示 latestSeq / deviceCursor / pendingConflicts。 */
    suspend fun syncStatus(session: Session, cursor: Long): JSONObject = withContext(Dispatchers.IO) {
        getJson("${session.baseUrl}/v1/sync/status?cursor=$cursor", session.token)
    }

    /**
     * 拉取轻量目录：题库 → 组 → 卷，只带元数据与版本，**不请求任何试卷详情/题目/媒体**。
     *
     * 首次进入题库或刷新目录都只走这一条；用户选中范围后再用 [fetchPaper] 取正文。
     */
    suspend fun pullCatalog(
        session: Session,
        onProgress: (String) -> Unit = {},
    ): List<CatalogSet> = withContext(Dispatchers.IO) {
        onProgress("读取服务端试卷目录…")
        // 不传 libraryGid / setGid 时，学习端接口返回当前账号全部可见的组和试卷。
        val sets = getJson("${session.baseUrl}/v1/sets", session.token).getJSONArray("sets")
        val papers = getJson("${session.baseUrl}/v1/papers", session.token).getJSONArray("papers")
        buildCatalog(sets, papers)
    }

    internal fun buildCatalog(sets: JSONArray, papers: JSONArray): List<CatalogSet> {
        val bySet = (0 until papers.length()).mapNotNull { i ->
            papers.optJSONObject(i)?.let(::toCatalogPaper)
        }.groupBy { it.setGid }
        return (0 until sets.length()).mapNotNull { i ->
            val set = sets.optJSONObject(i) ?: return@mapNotNull null
            toCatalogSet(set, bySet[set.optString("gid")].orEmpty())
        }
    }

    /** 按选择拉取单卷详情；返回正文与校验用指纹，不预取媒体。 */
    suspend fun fetchPaper(session: Session, paperGid: String): FetchedPaper = withContext(Dispatchers.IO) {
        val text = getText("${session.baseUrl}/v1/papers/${url(paperGid)}", session.token, redirects = false)
        val detail = JSONObject(text)
        val questions = detail.optJSONArray("questions") ?: JSONArray()
        val paper = PaperImport(
            name = detail.optString("name", "未命名卷"),
            description = detail.optString("description"),
            durationMin = detail.optInt("durationMin", 0),
            questions = (0 until questions.length()).mapNotNull { q ->
                questions.optJSONObject(q)?.let(::toQuestion)
            },
            profile = PaperProfile.parse(detail.optString("profile")),
            configJson = detail.optString("configJson", "{}").ifBlank { "{}" },
            gid = paperGid,
            sourceKind = PaperKind.parse(detail.optString("sourceKind")),
            examYear = detail.optString("examYear"),
            examRegion = detail.optString("examRegion"),
            contentRev = detail.optInt("contentRev", 0),
            rev = detail.optInt("rev", 0),
            updatedAt = detail.optLong("updatedAt", 0),
            contentHash = detail.optString("contentHash"),
            setGid = detail.optString("setGid"),
            completeDownload = true,
            downloadSizeBytes = text.toByteArray(Charsets.UTF_8).size.toLong(),
        )
        val owner = com.lytree.qbank.data.db.PrivateQuestionEvidence.Owner.of(session)
        val evidence = if (owner != null && detail.optString("gid")==paperGid && detail.opt("published")==true &&
            detail.opt("allowDownload")==true && (detail.opt("disabled")==false || detail.opt("disabled")==0)) {
            (0 until questions.length()).mapNotNull { i ->
                questions.optJSONObject(i)?.let { com.lytree.qbank.data.db.PrivateQuestionEvidence.capture(owner,paperGid,it) }
            }.takeIf { rows -> rows.map { it.question }.distinct().size==rows.size }.orEmpty()
        } else emptyList()
        FetchedPaper(paper, detail.optString("contentHash"), paper.downloadSizeBytes, evidence)
    }

    /** 轻量版本检查：只读目录列；304 时 [VersionCheck.notModified] 为真。 */
    suspend fun fetchVersions(
        session: Session,
        paperGids: Collection<String>,
        etag: String? = null,
    ): VersionCheck = withContext(Dispatchers.IO) {
        val query = paperGids
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()
            .joinToString("") { "&paperGid=${url(it)}" }
        val conn = open("${session.baseUrl}/v1/content/versions?includeHash=true$query", "GET", session.token)
        try {
            if (!etag.isNullOrBlank()) conn.setRequestProperty("if-none-match", etag)
            val code = conn.responseCode
            val responseEtag = conn.getHeaderField("ETag")
            if (code == HttpURLConnection.HTTP_NOT_MODIFIED) {
                return@withContext VersionCheck(emptyList(), responseEtag ?: etag, notModified = true)
            }
            val text = readText(conn)
            val array = JSONObject(text).optJSONArray("papers") ?: JSONArray()
            val entries = (0 until array.length()).mapNotNull { i ->
                val item = array.optJSONObject(i) ?: return@mapNotNull null
                val gid = item.optString("paperGid").ifBlank { item.optString("gid") }
                if (gid.isBlank()) return@mapNotNull null
                VersionEntry(
                    paperGid = gid,
                    contentRev = item.optInt("contentRev", 0),
                    rev = item.optInt("rev", 0),
                    updatedAt = item.optLong("updatedAt", 0),
                    contentHash = item.optString("contentHash"),
                )
            }
            VersionCheck(entries, responseEtag, notModified = false)
        } finally {
            conn.disconnect()
        }
    }

    /**
     * `/v1/sets` 里的一行 → 目录里的组。没 gid 的跳过（服务端不该返回，端上也不能用它落库）。
     *
     * `sortOrder` 是组的位次：全账号统一编号（服务端按它排），不是每个题库从 0 起，
     * 所以端上按这一列全局排序即可还原编辑器里的次序，不用管组属于哪个题库。
     */
    internal fun toCatalogSet(json: JSONObject, papers: List<CatalogPaper>): CatalogSet? {
        val gid = json.optString("gid")
        if (gid.isBlank()) return null
        return CatalogSet(
            gid = gid,
            title = json.optString("title", "未命名组"),
            source = json.optString("source"),
            archived = json.optBoolean("archived", false),
            parentGid = json.optString("parentGid"),
            sortOrder = json.optInt("sortOrder", 0),
            rev = json.optInt("rev", 0),
            contentRev = json.optInt("contentRev", 0),
            updatedAt = json.optLong("updatedAt", 0),
            papers = papers,
        )
    }

    private fun toCatalogPaper(json: JSONObject): CatalogPaper? {
        val gid = json.optString("gid")
        if (gid.isBlank()) return null
        return CatalogPaper(
            gid = gid,
            setGid = json.optString("setGid"),
            name = json.optString("name", "未命名卷"),
            description = json.optString("description"),
            durationMin = json.optInt("durationMin", 0),
            profile = PaperProfile.parse(json.optString("profile")),
            configJson = json.optString("configJson", "{}").ifBlank { "{}" },
            sourceKind = PaperKind.parse(json.optString("sourceKind")),
            examYear = json.optString("examYear"),
            examRegion = json.optString("examRegion"),
            rev = json.optInt("rev", 0),
            contentRev = json.optInt("contentRev", 0),
            updatedAt = json.optLong("updatedAt", 0),
            contentHash = json.optString("contentHash"),
            questionCount = json.optInt("questionCount", 0),
            missingAnswers = json.optInt("missingAnswers", 0),
        )
    }

    internal fun toQuestion(json: JSONObject): Question {
        val optionsJson = json.optJSONArray("options")
        val options = if (optionsJson != null) {
            (0 until optionsJson.length()).mapNotNull { i ->
                optionsJson.optJSONObject(i)?.let(Option::fromJson)
            }
        } else {
            emptyList()
        }
        return Question(
            type = QuestionType.parse(json.optString("type")) ?: QuestionType.SINGLE,
            stem = json.optString("stem"),
            material = json.optString("material"),
            options = options,
            answer = json.optString("answer"),
            analysis = json.optString("analysis"),
            knowledge = json.optString("knowledge"),
            difficulty = json.optInt("difficulty", 0),
            region = json.optString("region"),
            subject = json.optString("subject"),
            source = json.optString("source"),
            year = json.optString("year"),
            score = json.optDouble("score", 1.0),
            keywords = json.optString("keywords"),
            optionLayout = json.optString("optionLayout"),
            responseJson = jsonText(json, "responseJson", "responseSpec"),
            gradingJson = jsonText(json, "gradingJson", "gradingSpec"),
            disabled = json.optBoolean("disabled", false),
            gid = json.optString("gid"),
        )
    }

    /** 服务端可能直接回对象，也可能回字符串；两种都收敛成端上要的 JSON 文本。 */
    private fun jsonText(json: JSONObject, vararg names: String): String {
        for (name in names) {
            if (!json.has(name) || json.isNull(name)) continue
            val value = json.opt(name)
            return when (value) {
                is JSONObject -> value.toString()
                is JSONArray -> value.toString()
                is String -> value
                else -> value?.toString().orEmpty()
            }
        }
        return ""
    }

    private fun url(raw: String): String = java.net.URLEncoder.encode(raw, "UTF-8")

    internal fun changeWorkspace(session: Session, id: String, cursor: Long, action: String) {
        require(action in setOf("archive", "restore", "deleteSpace"))
        val payload = JSONObject().put("action", action).put("workspaceId", id)
            .put("cursor", cursor).put("confirmDelete", action == "deleteSpace")
        val conn = open("${session.baseUrl}/v1/recite/v2/edit", "POST", session.token)
        try {
            conn.doOutput = true
            conn.setRequestProperty("content-type", "application/json; charset=utf-8")
            conn.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            val response = JSONObject(readText(conn))
            check(response.getString("id") == id && response.getLong("cursor") > cursor)
        } finally {
            conn.disconnect()
        }
    }

    internal fun fetchWorkspaces(session: Session, space: String): JSONObject? {
        val query = if (space.isEmpty()) "catalog=1" else "workspaceId=" + android.net.Uri.encode(space)
        val conn = open("${session.baseUrl}/v1/recite/v2/snapshot?$query", "GET", session.token)
        return try {
            when (conn.responseCode) {
                401, 403 -> throw SecurityException("请重新登录或检查工作集权限")
                404 -> null
                else -> JSONObject(readText(conn))
            }
        } finally {
            conn.disconnect()
        }
    }

    internal fun fetchReciteOffline(session: Session): JSONObject {
        val conn = open("${session.baseUrl}/v1/recite/offline", "GET", session.token)
        try {
            if (conn.responseCode != HttpURLConnection.HTTP_NOT_FOUND) return JSONObject(readText(conn))
        } finally {
            conn.disconnect()
        }
        // 已部署的旧版服务端只提供分科接口。
        fun fetch(path: String) = getJson("${session.baseUrl}/v1/$path", session.token)
        return JSONObject().put("library", fetch("library")).put("common", fetch("recite/catalog?subject=common"))
            .put("mindmap", fetch("mindmap")).put("words", fetch("words"))
    }

    fun recordVersions(session: Session): JSONArray =
        getJson("${session.baseUrl}/v1/record-backups", session.token).getJSONArray("versions")

    fun downloadRecords(session: Session, id: String, target: File) {
        require(id.matches(Regex("study-[0-9a-f]{32}"))) { "备份编号无效" }
        val conn = open("${session.baseUrl}/v1/record-backups/$id", "GET", session.token)
        try {
            if (conn.responseCode != 200) throw CloudSyncException("下载备份失败，请刷新版本列表")
            conn.inputStream.use { input -> target.outputStream().use { input.copyTo(it) } }
        } finally {
            conn.disconnect()
        }
    }

    suspend fun registerLearningClient(session: Session, id: String, name: String): JSONObject =
        withContext(Dispatchers.IO) {
            val conn = open("${session.baseUrl}/v1/learning-clients/$id", "PUT", session.token)
            try {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { it.write(JSONObject().put("name", name).put("platform", "android")
                    .toString().toByteArray(Charsets.UTF_8)) }
                if (conn.responseCode == 404) throw CloudSyncException("Server does not support client names", "HTTP_404")
                JSONObject(readText(conn))
            } finally { conn.disconnect() }
        }
    fun uploadRecords(session: Session, file: File, clientId: String = ""): JSONObject {
        val conn = open("${session.baseUrl}/v1/record-backups", "POST", session.token)
        try {
            conn.doOutput = true
            conn.setFixedLengthStreamingMode(file.length())
            if (clientId.isNotBlank()) conn.setRequestProperty("x-qbank-device", clientId)
            conn.setRequestProperty("Content-Type", "application/json")
            file.inputStream().use { input -> conn.outputStream.use { input.copyTo(it) } }
            return JSONObject(readText(conn))
        } finally {
            conn.disconnect()
        }
    }

    suspend fun planChanges(session: Session, cursor:Long): ChangesPage=studyEntityChanges(session,"study_plan",cursor)
    suspend fun studyEntityChanges(session:Session,entity:String,cursor:Long,recoveryGeneration:String?=null,recoveryHead:Long?=null):ChangesPage=withContext(Dispatchers.IO){
        require(entity in setOf("calc_session","study_plan","pace_profile","pace_result","contrast_session"))
        require((recoveryGeneration==null)==(recoveryHead==null))
        val recovery=if(recoveryGeneration!=null){require(StudyContract.isGid(recoveryGeneration)&&recoveryHead!!>=0);"&recoveryGeneration=$recoveryGeneration&recoveryHead=$recoveryHead"}else ""
        val page=getJson("${session.baseUrl}/v1/sync/changes?scope=study-v1&entity=$entity&expand=true&limit=200&cursor=$cursor$recovery",session.token)
        val changes=page.getJSONArray("changes")
        ChangesPage((0 until changes.length()).map { i ->
            val row=changes.getJSONObject(i)
            Change(row.getLong("seq"),row.getString("entity"),row.getString("gid"),row.getString("op"),
                row.getInt("rev"),row.getLong("updatedAt"),row.getJSONObject("payload"))
        },page.getLong("nextCursor"),page.getBoolean("hasMore"),page.optString("headCursor").toLongOrNull(),page.optBoolean("cursorAhead"),page.optBoolean("resetRequired"),page.optString("restoreGeneration").takeIf{it.isNotBlank()})
    }

    suspend fun recoveryReceipt(session:Session,generation:String,key:String,requestHash:String):JSONObject=withContext(Dispatchers.IO){
        require(StudyContract.isGid(generation)&&key.isNotBlank()&&key.length<=200&&requestHash.matches(Regex("[a-f0-9]{64}")))
        val conn=open("${session.baseUrl}/v1/sync/recovery/receipt","POST",session.token)
        try {
            conn.doOutput=true
            conn.setRequestProperty("content-type","application/json; charset=utf-8")
            val body=JSONObject().put("generation",generation).put("key",key).put("requestHash",requestHash).toString()
            conn.outputStream.use{it.write(body.toByteArray(Charsets.UTF_8))}
            JSONObject(readText(conn))
        }finally{conn.disconnect()}
    }

    suspend fun planCursor(session: Session, from:Long):Long {
        var cursor=from
        repeat(100) {
            val page=planChanges(session,cursor)
            for(change in page.changes) check(change.entity=="study_plan" && change.payload?.getInt("schemaVersion")==1)
            if(!page.hasMore)return page.nextCursor
            check(page.nextCursor>cursor)
            cursor=page.nextCursor
        }
        return cursor
    }
    suspend fun studyExportRecord(session:Session,gid:String):JSONObject=withContext(Dispatchers.IO){
        require(gid.isNotBlank()&&gid.length<=256)
        getJson("${session.baseUrl}/v1/records/"+java.net.URLEncoder.encode(gid,"UTF-8"),session.token)
    }
    suspend fun contrastGroups(session:Session):JSONObject=withContext(Dispatchers.IO){
        getJson("${session.baseUrl}/v1/study/contrast/groups",session.token)
    }
    suspend fun planDay(session: Session) = withContext(Dispatchers.IO) {
        getJson("${session.baseUrl}/v1/study/days", session.token).getJSONArray("days").getJSONObject(0)
    }

    private fun getJson(url: String, token: String): JSONObject {
        val conn = open(url, "GET", token)
        try {
            return JSONObject(readText(conn))
        } finally {
            conn.disconnect()
        }
    }

    private fun getText(url: String, token: String, redirects: Boolean = true): String {
        val conn = open(url, "GET", token)
        conn.instanceFollowRedirects = redirects
        try {
            return readText(conn)
        } finally {
            conn.disconnect()
        }
    }

    // ---------------------------------------------------------------- 解析

    internal fun parseSnapshotList(json: JSONObject): List<Snapshot> {
        val array: JSONArray = json.optJSONArray("snapshots") ?: JSONArray()
        return (0 until array.length()).mapNotNull { i ->
            array.optJSONObject(i)?.let(::parseSnapshot)
        }
    }

    private fun parseSnapshot(json: JSONObject): Snapshot {
        val manifest = json.optJSONObject("manifest") ?: JSONObject()
        val counts = manifest.optJSONObject("counts") ?: JSONObject()
        return Snapshot(
            id = json.optString("id", json.optString("snapshotId")),
            device = json.optString("device"),
            bytes = json.optLong("bytes", 0),
            createdAt = json.optLong("createdAt", 0),
            versionName = manifest.optString("versionName"),
            papers = counts.optInt("papers", 0),
            questions = counts.optInt("questions", 0),
        )
    }

    // ---------------------------------------------------------------- HTTP 细节

    private fun open(url: String, method: String, token: String?): HttpURLConnection {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = CONNECT_TIMEOUT
        conn.readTimeout = READ_TIMEOUT
        conn.setRequestProperty("accept", "application/json")
        if (!token.isNullOrBlank()) conn.setRequestProperty("authorization", "Bearer $token")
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
            throw CloudSyncException(
                message?.takeIf { it.isNotBlank() } ?: "服务端返回 $code",
                code = runCatching {
                    JSONObject(text).optJSONObject("error")?.optString("code")
                }.getOrNull()?.takeIf { it.isNotBlank() } ?: "HTTP_$code",
                httpStatus = code,
            )
        }
        return text
    }
}
