package com.lytree.qbank.data.cloud

import android.content.Context
import com.lytree.qbank.data.db.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject

/** M4 independent cursors. The existing ordinary record and draft channel remains authoritative. */
object PaceSyncCoordinator {
    private val mutex=Mutex()
    fun available(context:Context):Boolean {
        val owner=StudyStore.currentOwner(context)
        return owner.cloud && QBankDb.get(context).syncState("pace_cap:"+owner.key)=="true"
    }
    suspend fun sync(context:Context,session:CloudSync.Session)=mutex.withLock {
        withContext(Dispatchers.IO) {
            if(session.accountId==null||CloudSync.load(context)!=session)return@withContext
            val owner=StudyStore.cloudOwner(session)
            val db=QBankDb.get(context)
            val store=PaceStore(db.writableDatabase)
            fun active(){check(CloudSync.load(context)==session)}
            val cap=CloudSync.syncStatus(session,0)
            active()
            StudyRestoreGuard.verify(db,owner,cap)
            val supported=PaceStore.supported(cap)
            db.setSyncState("pace_cap:"+owner.key,supported.toString())
            if(!supported)return@withContext
            // Never attach a different account's local record. The existing legacy record lock is authoritative.
            if(db.syncState("recordSyncOwner")=="${session.baseUrl}\n${session.identifier}") {
                for(d in store.pending(owner.key)) {
                    active()
                    val parent=db.recordById(d.recordId)
                    if(parent==null){store.parentDeleted(owner.key,d.recordId);continue}
                    if(!parent.isDone)continue
                    val gid=db.gidOf("record",d.recordId)?:continue
                    if(db.syncRevOf("record",gid)<=0)continue
                    // Wait for all ordinary header/item/answer writes, not just the header.
                    val pending=db.readableDatabase.rawQuery("SELECT 1 FROM change_log WHERE local_id=? AND pushed=0 AND entity IN ('record','record_item','record_answer') LIMIT 1",
                        arrayOf(d.recordId.toString())).use{it.moveToFirst()}
                    if(pending)continue
                    val prepared=store.prepareResult(owner.key,d.recordId,gid)?:continue
                    val item=JSONObject().put("entity",PaceStore.RESULT).put("gid",prepared.checkpoint.resultGid)
                        .put("op","upsert").put("baseRev",0).put("payload",prepared.payload)
                    StudyWriteGate.local(context,session)
                    val result=CloudSync.push(session,JSONArray().put(item),prepared.key,
                        LearningClientIdentity.current(context,session).id).single()
                    active()
                    store.outcome(owner.key,prepared,result)
                }
            }
            for(entity in listOf(PaceStore.PROFILE,PaceStore.RESULT)) {
                var more=true
                repeat(100){
                    if(more){
                        active()
                        val from=store.cursor(owner.key,entity)
                        val page=CloudSync.studyEntityChanges(session,entity,from)
                        active()
                        StudyRestoreGuard.page(db,owner,from,page)
                        store.applyPage(owner.key,entity,from,page)
                        more=page.hasMore
                    }
                }
                check(!more){"控时增量尚未拉完"}
            }
        }
    }
}
