package com.lytree.qbank.data.cloud

import android.content.Context
import com.lytree.qbank.data.db.QBankDb
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Durable DB outbox; a single process worker coalesces writes, retries on reconnect/relaunch. */
object RecordSyncCoordinator {
    private val entities = setOf("record", "record_item", "record_answer", "draft_answer",
        "review_event", "review_preference", "record_tombstone")
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val signals = Channel<Unit>(Channel.CONFLATED)
    private val mutex = Mutex()
    private val mutableStatus = MutableStateFlow("自动同步：登录后上传作答记录，失败自动重试")
    val status = mutableStatus.asStateFlow()

    suspend fun <T> exclusive(block: suspend () -> T): T = mutex.withLock { block() }
    suspend fun rename(context: Context, session: CloudSync.Session, name: String): String = exclusive {
        check(CloudSync.load(context) == session) { "登录已变更" }
        StudyWriteGate.verify(context,session)
        val identity = LearningClientIdentity.current(context, session)
        val value = CloudSync.registerLearningClient(session, identity.id, name)
        check(CloudSync.load(context) == session) { "登录已变更" }
        val saved = value.optString("name", name)
        LearningClientIdentity.saveName(context, session, saved)
        saved
    }
    @Volatile private var started = false

    @Synchronized fun start(context: Context) {
        if (started) return
        started = true
        val app = context.applicationContext
        scope.launch {
            for (signal in signals) {
                delay(1200)
                val session = CloudSync.load(app) ?: continue
                try {
                    val report = sync(app, session, pushOnly = true)
                    if (report.errors.isNotEmpty() || QBankDb.get(app).pendingRecordSyncCount() > 0) {
                        delay(30000)
                        if (CloudSync.load(app) == session) signals.trySend(Unit)
                    }
                } catch (e: CancellationException) { throw e }
                catch (e: Exception) {
                    if(e is StudyRestoreGuard.Paused)continue
                    delay(30000)
                    if (CloudSync.load(app) == session) signals.trySend(Unit)
                }
            }
        }
        request(app)
    }

    fun changed(context: Context, entity: String) {
        if (entity in entities) request(context)
    }

    fun request(context: Context) {
        if (CloudSync.load(context) != null && started) signals.trySend(Unit)
    }

    suspend fun sync(context: Context, session: CloudSync.Session, pushOnly: Boolean = false): SyncEngine.Report =
        mutex.withLock {
            mutableStatus.value = "正在同步作答记录…"
            try {
            check(CloudSync.load(context) == session) { "登录已变更，已停止同步" }
            val db = QBankDb.get(context)
            val owner = "${session.baseUrl}\n${session.identifier}"
            // The legacy Android database is a single local account store. Do not upload it to
            // another account just because the user changed login. Migration is explicit.
            val prior = db.syncState("recordSyncOwner")
            check(prior == null || prior == owner) { "本机记录已绑定其他服务器或账号，请使用备份迁移，未自动上传" }
            StudyWriteGate.verify(context,session)
            db.setSyncState("recordSyncOwner", owner)
            val identity = LearningClientIdentity.current(context, session)
            try { CloudSync.registerLearningClient(session, identity.id, identity.name) }
            catch (e: CloudSync.CloudSyncException) {
                if (e.code != "HTTP_404" && e.code != "NOT_FOUND") throw e
                // Older servers still support record sync without client naming.
            }
            check(CloudSync.load(context) == session) { "登录已变更，已停止同步" }
            val report = SyncEngine(db, identity.id,pushTransport={s,items,key,device->
                StudyWriteGate.local(context,s)
                CloudSync.push(s,items,key,device)
            }).sync(session, pushOnly)
            if(PaceSyncCoordinator.available(context))try{PaceSyncCoordinator.sync(context,session)}catch(e:CancellationException){throw e}catch(_:Exception){/* existing records remain confirmed; pace stays queued */}
            val pending = db.pendingRecordSyncCount()
            mutableStatus.value = if (report.errors.isEmpty() && pending == 0)
                "已同步到服务器 · 本次上行 ${report.pushed} 项"
            else "待同步 $pending 项 · ${report.errors.firstOrNull() ?: "将在下一轮继续补传"}"
            report
            } catch (e: Exception) {
                mutableStatus.value = "同步未完成，本机数据已保留：${e.message.orEmpty()}"
                throw e
            }
        }
}