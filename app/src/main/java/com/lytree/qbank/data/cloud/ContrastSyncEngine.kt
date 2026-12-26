package com.lytree.qbank.data.cloud

import com.lytree.qbank.data.db.ContrastStore
import com.lytree.qbank.data.db.StudyStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject

/**
 * M5 independently negotiated sync. No lifecycle registration here: host integration must
 * invoke this only for confirmed accounts and provide an owner-current guard.
 */
class ContrastSyncEngine(
    private val store:ContrastStore,
    private val status:suspend (CloudSync.Session,Long)->JSONObject=CloudSync::syncStatus,
    private val push:suspend (CloudSync.Session,JSONArray,String,String)->List<CloudSync.PushOutcome> =
        { session,items,key,device->CloudSync.push(session,items,key,device) },
    private val pull:suspend (CloudSync.Session,Long)->CloudSync.ChangesPage =
        { session,cursor->CloudSync.studyEntityChanges(session,ContrastWireContract.ENTITY,cursor) },
    private val catalog:suspend (CloudSync.Session)->JSONObject=CloudSync::contrastGroups,
    private val utcMillis:()->Long=System::currentTimeMillis,
) {
    data class Report(val supported:Boolean,val pushed:Int,val pulled:Int,val pending:Int,val catalogRefreshed:Boolean)
    private val mutex=Mutex()

    suspend fun sync(session:CloudSync.Session,deviceId:String,current:()->Boolean={true}):Report=mutex.withLock {
        val owner=StudyStore.cloudOwner(session)
        fun active(){if(!current())throw CancellationException("Contrast owner changed")}
        active()
        val capability=status(session,store.cursor(owner))
        active()
        if(!ContrastWireContract.supports(capability))return@withLock Report(false,0,0,store.pendingCount(owner),false)
        var pushed=0
        var pulled=0
        for(i in 0 until 100) {
            active()
            val batch=store.nextBatch(owner)?:break
            val results=try {
                push(session,batch.items,batch.key,deviceId)
            } catch(e:CloudSync.CloudSyncException) {
                active()
                // An old/now-disabled host does not consume a queued batch or its fixed key.
                if(e.httpStatus==503||e.code=="FEATURE_DISABLED")return@withLock Report(false,pushed,pulled,store.pendingCount(owner),false)
                if(e.httpStatus in listOf(400,404,409,413,422)){
                    store.rejectBatch(owner,batch,e.code?:"HTTP_${e.httpStatus}")
                    continue
                }
                throw e
            }
            active()
            if(store.acknowledge(owner,batch,results)&&results.single().status=="applied")pushed++
        }
        var more=true
        repeat(100){
            if(more){
                active()
                val from=store.cursor(owner)
                val page=try { pull(session,from) } catch(e:CloudSync.CloudSyncException) {
                    active()
                    if(e.httpStatus==503||e.code=="FEATURE_DISABLED")return@withLock Report(false,pushed,pulled,store.pendingCount(owner),false)
                    throw e
                }
                active()
                store.applyPage(owner,from,page)
                pulled+=page.changes.size
                more=page.hasMore
            }
        }
        check(!more){"辨析增量尚未拉完"}
        active()
        val refreshed=try {
            val raw=catalog(session)
            active()
            store.cacheCatalog(owner,raw,utcMillis())
        } catch(e:CancellationException){throw e}
        catch(e:CloudSync.CloudSyncException){
            active()
            if(e.httpStatus in listOf(401,403))throw e
            if(e.httpStatus==503||e.code=="FEATURE_DISABLED")return@withLock Report(false,pushed,pulled,store.pendingCount(owner),false)
            // Network/capability/invalid current content does not clear a valid same-owner cache.
            false
        } catch(_:Exception) {
            active()
            false
        }
        active()
        Report(true,pushed,pulled,store.pendingCount(owner),refreshed)
    }
}
