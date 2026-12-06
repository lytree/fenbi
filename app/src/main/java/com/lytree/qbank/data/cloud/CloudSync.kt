package com.lytree.qbank.data.cloud

import android.content.Context
import android.util.Base64
import com.lytree.qbank.data.db.PaperImport
import com.lytree.qbank.data.db.SetImport
import com.lytree.qbank.data.model.Option
import com.lytree.qbank.data.model.PaperProfile
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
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
    private const val KEY_TOKEN = "token"
    private const val KEY_EXPIRES = "expiresAt"
    private const val KEY_ACCOUNT_ID = "accountId"
    private const val KEY_ROLE = "role"
    private const val KEY_DISPLAY_NAME = "displayName"
    private const val KEY_CLASS_ID = "classId"
    private const val KEY_CLASS_NAME = "className"

    private const val CONNECT_TIMEOUT = 15_000
    private const val READ_TIMEOUT = 60_000

    data class Session(
        val baseUrl: String,
        val identifier: String,
        val token: String,
        val expiresAt: Long,
        val accountId: String = "",
        val role: String = "",
        val displayName: String = "",
        val classId: String = "",
        val className: String = "",
    ) {
        val isAdmin: Boolean get() = role == "admin"
        val isStudent: Boolean get() = role == "student"
    }

    data class Snapshot(
        val id: String,
        val device: String,
        val bytes: Long,
        val createdAt: Long,
        val versionName: String,
        val papers: Int,
        val questions: Int,
    )

    class CloudSyncException(message: String, val code: String? = null) : Exception(message)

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
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val base = p.getString(KEY_BASE, null) ?: return null
        val id = p.getString(KEY_ID, null) ?: return null
        val token = p.getString(KEY_TOKEN, null) ?: return null
        val expires = p.getLong(KEY_EXPIRES, 0L)
        if (token.isBlank() || expires in 1..System.currentTimeMillis()) return null
        return Session(
            baseUrl = base,
            identifier = id,
            token = token,
            expiresAt = expires,
            accountId = p.getString(KEY_ACCOUNT_ID, "").orEmpty(),
            role = p.getString(KEY_ROLE, "").orEmpty(),
            displayName = p.getString(KEY_DISPLAY_NAME, "").orEmpty(),
            classId = p.getString(KEY_CLASS_ID, "").orEmpty(),
            className = p.getString(KEY_CLASS_NAME, "").orEmpty(),
        )
    }

    fun save(context: Context, session: Session) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY_BASE, session.baseUrl)
            .putString(KEY_ID, session.identifier)
            .putString(KEY_TOKEN, session.token)
            .putLong(KEY_EXPIRES, session.expiresAt)
            .putString(KEY_ACCOUNT_ID, session.accountId)
            .putString(KEY_ROLE, session.role)
            .putString(KEY_DISPLAY_NAME, session.displayName)
            .putString(KEY_CLASS_ID, session.classId)
            .putString(KEY_CLASS_NAME, session.className)
            .apply()
    }

    /** 退出只清账号/令牌；服务器地址与设备 id 保留，方便下次登录。 */
    fun clear(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .remove(KEY_ID)
            .remove(KEY_TOKEN)
            .remove(KEY_EXPIRES)
            .remove(KEY_ACCOUNT_ID)
            .remove(KEY_ROLE)
            .remove(KEY_DISPLAY_NAME)
            .remove(KEY_CLASS_ID)
            .remove(KEY_CLASS_NAME)
            .apply()
    }

    /** 旧版本只存了 token 时，用 /v1/me 补齐 accountId/role；否则无法安全隔离同步。 */
    suspend fun fetchMe(context: Context, session: Session): Session =
        withContext(Dispatchers.IO) {
            val json = getJson("${session.baseUrl}/v1/me", session.token)
            val updated = session.copy(
                accountId = json.optString("accountId", session.accountId),
                identifier = json.optString("identifier", session.identifier),
                role = json.optString("role", session.role),
                displayName = json.optString("displayName", session.displayName),
                classId = json.optString("classId", session.classId),
                className = json.optString("className", session.className),
            )
            save(context, updated)
            updated
        }

    suspend fun changePassword(session: Session, oldPassword: String, newPassword: String): Unit =
        withContext(Dispatchers.IO) {
            val body = JSONObject()
                .put("oldPassword", oldPassword)
                .put("newPassword", newPassword)
                .toString()
            val conn = open("${session.baseUrl}/v1/auth/password", "POST", session.token)
            try {
                conn.doOutput = true
                conn.setRequestProperty("content-type", "application/json; charset=utf-8")
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                readText(conn)
            } finally {
                conn.disconnect()
            }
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
                    accountId = json.optString("accountId"),
                    role = json.optString("role"),
                    displayName = json.optString("displayName"),
                    classId = json.optString("classId"),
                    className = json.optString("className"),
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
    ): ChangesPage = withContext(Dispatchers.IO) {
        val url = "${session.baseUrl}/v1/sync/changes?cursor=$cursor&limit=$limit" +
            if (expand) "&expand=1" else ""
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
     * 从服务器拉取全部题库内容（题库 → 组 → 卷 → 题），转成端上导入模型。
     *
     * Web 端在服务器上完成题目编辑，手机端只负责把最新内容拉下来做卷。
     * 调用方用 `QBankDb.importSets(replace = true, reuseQuestionIds = true)` 落库，
     * 这样同标题的旧组会被替换，作答记录按题目内容指纹尽量搬迁。
     */
    suspend fun pullLibrary(
        session: Session,
        onProgress: (String) -> Unit = {},
    ): List<SetImport> = withContext(Dispatchers.IO) {
        val libraries = getJson("${session.baseUrl}/v1/libraries", session.token)
            .optJSONArray("libraries") ?: JSONArray()
        val out = ArrayList<SetImport>()
        for (i in 0 until libraries.length()) {
            val library = libraries.optJSONObject(i) ?: continue
            val libraryGid = library.optString("gid")
            if (libraryGid.isBlank()) continue
            onProgress("读取题库「${library.optString("name")}」…")
            val sets = getJson(
                "${session.baseUrl}/v1/sets?libraryGid=${url(libraryGid)}",
                session.token,
            ).optJSONArray("sets") ?: JSONArray()
            for (s in 0 until sets.length()) {
                val set = sets.optJSONObject(s) ?: continue
                val setGid = set.optString("gid")
                if (setGid.isBlank()) continue
                onProgress("读取「${set.optString("title")}」…")
                val papersJson = getJson(
                    "${session.baseUrl}/v1/papers?setGid=${url(setGid)}",
                    session.token,
                ).optJSONArray("papers") ?: JSONArray()
                val papers = ArrayList<PaperImport>()
                for (p in 0 until papersJson.length()) {
                    val paper = papersJson.optJSONObject(p) ?: continue
                    val paperGid = paper.optString("gid")
                    if (paperGid.isBlank()) continue
                    val detail = getJson("${session.baseUrl}/v1/papers/${url(paperGid)}", session.token)
                    val questions = detail.optJSONArray("questions") ?: JSONArray()
                    papers.add(
                        PaperImport(
                            name = detail.optString("name", paper.optString("name", "未命名卷")),
                            description = detail.optString("description"),
                            durationMin = detail.optInt("durationMin", paper.optInt("durationMin", 0)),
                            questions = (0 until questions.length()).mapNotNull { q ->
                                questions.optJSONObject(q)?.let(::toQuestion)
                            },
                            profile = PaperProfile.parse(
                                detail.optString("profile", paper.optString("profile"))
                            ),
                            configJson = detail.optString("configJson", "{}").ifBlank { "{}" },
                            gid = paperGid,
                        )
                    )
                }
                if (papers.isNotEmpty()) {
                    out.add(
                        SetImport(
                            title = set.optString("title", "未命名组"),
                            source = set.optString("source"),
                            papers = papers,
                            gid = setGid,
                        )
                    )
                }
            }
        }
        out
    }

    private fun toQuestion(json: JSONObject): Question {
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

    private fun getJson(url: String, token: String): JSONObject {
        val conn = open(url, "GET", token)
        try {
            return JSONObject(readText(conn))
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
                }.getOrNull(),
            )
        }
        return text
    }
}
