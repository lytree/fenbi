package com.lytree.qbank.data.cloud

import android.app.Activity
import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkRequest
import android.os.Bundle
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.db.StudyStore
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject

/** M1 independently scoped learning updates. Legacy record ownership and cursors are unchanged. */
class StudySyncEngine(
    private val store: StudyStore,
    private val status: suspend (CloudSync.Session,Long)->JSONObject = CloudSync::syncStatus,
    private val push: suspend (CloudSync.Session,JSONArray,String,String)->List<CloudSync.PushOutcome> =
        { session,items,key,device -> CloudSync.push(session,items,key,device) },
    private val pull: suspend (CloudSync.Session,Long)->CloudSync.ChangesPage =
        { session,cursor -> CloudSync.changes(session,cursor,expand=true,scope=StudyContract.SCOPE) }
) {
    data class Report(val supported: Boolean, val pushed: Int, val pulled: Int, val pending: Int)

    suspend fun sync(session: CloudSync.Session, deviceId: String, current: ()->Boolean = { true }): Report {
        val owner = StudyStore.cloudOwner(session)
        fun ensureCurrent() { if (!current()) throw CancellationException("Study owner changed") }
        ensureCurrent()
        val capabilities = status(session,store.cursor(owner))
        ensureCurrent()
        if(!StudyContract.supports(capabilities)) return Report(false,0,0,store.pendingCount(owner))
        val allowReplay=capabilities.optJSONObject("studyFeatures")?.optBoolean("calcReplay")==true
        var pushed=0
        var pulled=0
        for (i in 0 until 100) {
            ensureCurrent()
            val batch = store.nextBatch(owner,allowReplay) ?: break
            val outcomes = try {
                push(session,batch.items,batch.key,deviceId)
            } catch (e: CloudSync.CloudSyncException) {
                ensureCurrent()
                if(e.httpStatus in listOf(400,403,404,409,413,422)) {
                    store.rejectBatch(owner,batch,e.code ?: "HTTP_${e.httpStatus}")
                    continue
                }
                throw e
            }
            ensureCurrent()
            store.acknowledge(owner,batch,outcomes)
            pushed+=outcomes.count { it.status in setOf("applied","merged") }
            if(store.retryableCount(owner)==0) break
        }
        var more = true
        for (i in 0 until 100) {
            if(!more) break
            ensureCurrent()
            val from = store.cursor(owner)
            val page = pull(session,from)
            ensureCurrent()
            store.applyPage(owner,from,page)
            pulled+=page.changes.size
            more=page.hasMore
        }
        check(!more) { "学习同步尚未完整" }
        return Report(true,pushed,pulled,store.pendingCount(owner))
    }
}

object StudySyncCoordinator {
    data class Status(val owner: String?, val message: String)
    private val scope = CoroutineScope(SupervisorJob()+Dispatchers.IO)
    private val signals = Channel<Unit>(Channel.CONFLATED)
    private val mutex = Mutex()
    private val mutableStatus = MutableStateFlow(Status(null,"速算记录仅本机"))
    val status = mutableStatus.asStateFlow()
    @Volatile private var started=false

    @Synchronized fun start(app: Application) {
        if(started) return
        started=true
        app.registerActivityLifecycleCallbacks(object: Application.ActivityLifecycleCallbacks {
            override fun onActivityResumed(activity: Activity) { request(app) }
            override fun onActivityCreated(activity: Activity,savedInstanceState:Bundle?)=Unit
            override fun onActivityStarted(activity:Activity)=Unit
            override fun onActivityPaused(activity:Activity)=Unit
            override fun onActivityStopped(activity:Activity)=Unit
            override fun onActivitySaveInstanceState(activity:Activity,outState:Bundle)=Unit
            override fun onActivityDestroyed(activity:Activity)=Unit
        })
        runCatching {
            val cm=app.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            cm.registerNetworkCallback(NetworkRequest.Builder().build(),object:ConnectivityManager.NetworkCallback(){
                override fun onAvailable(network: Network) { request(app) }
            })
        }
        scope.launch {
            var delayMs=2000L
            for(signal in signals) {
                delay(750)
                val session=CloudSync.load(app) ?: continue
                try {
                    sync(app,session)
                    delayMs=2000L
                } catch(e: CancellationException) {
                    if(!isActive) throw e
                } catch(e:Exception) {
                    if(e is StudyRestoreGuard.Paused)continue
                    val error=e as? CloudSync.CloudSyncException
                    if(error?.code in listOf("HTTP_401","UNAUTHORIZED","AUTH_REQUIRED") ||
                        error?.httpStatus in listOf(400,401,403,404,409,413,422)) continue
                    delay(delayMs)
                    delayMs=(delayMs*2).coerceAtMost(60000)
                    if(CloudSync.load(app)==session) signals.trySend(Unit)
                }
            }
        }
        request(app)
    }

    fun request(context: Context) {
        if(started && CloudSync.load(context)!=null) signals.trySend(Unit)
    }

    fun display(context: Context): String {
        val owner=StudyStore.currentOwner(context)
        val store=StudyStore(QBankDb.get(context).readableDatabase)
        val pending=store.pendingCount(owner)
        if(StudyRestoreGuard.blocked(QBankDb.get(context),owner))return StudyRestoreGuard.MESSAGE
        if(!owner.cloud) return if(CloudSync.savedIdentity(context)!=null)
            "账号身份尚未确认，速算仅存本机空间（退出登录后回看，不自动认领）" else "速算记录仅本机"
        if(CloudSync.load(context)==null) return "登录后继续同步速算 · 待处理 $pending 场"
        val value=mutableStatus.value
        val summary=if(value.owner==owner.key) value.message else "速算尚未同步 · 待处理 $pending 场"
        return summary + store.issueDetails(owner).joinToString(separator="；",prefix="").let { if(it.isBlank()) "" else "\n$it" }
    }

    suspend fun sync(context: Context, session: CloudSync.Session): StudySyncEngine.Report = mutex.withLock {
        check(CloudSync.load(context)==session) { "登录已变更" }
        val resolved=CloudSync.resolveStudyAccount(context,session)
        val owner=StudyStore.cloudOwner(resolved)
        mutableStatus.value=Status(owner.key,"正在同步速算…")
        val store=StudyStore(QBankDb.get(context).writableDatabase)
        try {
            val identity=LearningClientIdentity.current(context,resolved)
            val db=QBankDb.get(context)
            var entityFilter=false
            val report=StudySyncEngine(store,status={s,c->CloudSync.syncStatus(s,c).also{check(CloudSync.load(context)==resolved);StudyRestoreGuard.verify(db,owner,it);entityFilter=it.optJSONObject("studyFeatures")?.optBoolean("entityFilter")==true}},
                push={s,items,key,device->StudyWriteGate.local(context,s);CloudSync.push(s,items,key,device)},
                pull={s,c->(if(entityFilter)CloudSync.studyEntityChanges(s,"calc_session",c) else CloudSync.changes(s,c,expand=true,scope=StudyContract.SCOPE)).also{check(CloudSync.load(context)==resolved);StudyRestoreGuard.page(db,owner,c,it)}})
                .sync(resolved,identity.id){ CloudSync.load(context)==resolved }
            try{PaceSyncCoordinator.sync(context,resolved)}catch(e:CancellationException){throw e}catch(_:Exception){/* independent pace sync will retry */}
            try{ContrastSyncCoordinator.sync(context,resolved)}catch(e:CancellationException){throw e}catch(_:Exception){/* independent contrast sync will retry */}
            mutableStatus.value=Status(owner.key,when {
                !report.supported -> "服务器暂不支持学习同步，速算记录保留本机 · 待处理 ${report.pending} 场"
                report.pending>0 -> "速算同步有冲突或拒绝 · 待处理 ${report.pending} 场"
                else -> "速算已同步 · 上行 ${report.pushed} / 下行 ${report.pulled}"
            })
            report
        } catch(e:Exception) {
            if(CloudSync.load(context)==resolved) mutableStatus.value=Status(owner.key,
                if(e is StudyRestoreGuard.Paused)StudyRestoreGuard.MESSAGE else "速算未同步，记录已保存本机 · 待处理 ${store.pendingCount(owner)} 场")
            throw e
        }
    }
}
