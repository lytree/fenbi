package com.lytree.qbank.data.cloud

import android.content.Context
import com.lytree.qbank.data.db.*
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Host lifecycle/capability adapter for the separate M5 entity. Never uses alternate owner/source cache. */
object ContrastSyncCoordinator {
    private val mutex=Mutex()
    fun available(context:Context):Boolean {
        val db=QBankDb.get(context)
        val owner=StudyStore.currentOwner(context)
        return owner.cloud && db.syncState("contrast_cap:"+owner.key)=="true" &&
            db.syncState("contrast_denied:"+owner.key)!="true"
    }
    fun canOpen(context:Context):Boolean {
        val owner=StudyStore.currentOwner(context)
        val db=QBankDb.get(context)
        if(!owner.cloud || db.syncState("contrast_denied:"+owner.key)=="true")return false
        return available(context)||ContrastStore(db.readableDatabase).history(owner).isNotEmpty()
    }
    suspend fun sync(context:Context,session:CloudSync.Session):ContrastSyncEngine.Report?=mutex.withLock{
        withContext(Dispatchers.IO){
            if(session.accountId==null||CloudSync.load(context)!=session)return@withContext null
            val owner=StudyStore.cloudOwner(session)
            val db=QBankDb.get(context)
            try {
                val result=ContrastSyncEngine(ContrastStore(db.writableDatabase),
                    status={s,c->CloudSync.syncStatus(s,c).also{check(CloudSync.load(context)==session);StudyRestoreGuard.verify(db,owner,it)}},
                    push={s,items,key,device->StudyWriteGate.local(context,s);CloudSync.push(s,items,key,device)},
                    pull={s,c->CloudSync.studyEntityChanges(s,ContrastWireContract.ENTITY,c).also{check(CloudSync.load(context)==session);StudyRestoreGuard.page(db,owner,c,it)}}).sync(session,
                    LearningClientIdentity.current(context,session).id){CloudSync.load(context)==session}
                check(CloudSync.load(context)==session)
                db.setSyncState("contrast_cap:"+owner.key,result.supported.toString())
                if(result.catalogRefreshed)db.setSyncState("contrast_denied:"+owner.key,"false")
                result
            }catch(e:CloudSync.CloudSyncException){
                if(CloudSync.load(context)==session && e.httpStatus in listOf(401,403)){
                    db.setSyncState("contrast_denied:"+owner.key,"true")
                    db.setSyncState("contrast_cap:"+owner.key,"false")
                }
                throw e
            }
        }
    }
}
