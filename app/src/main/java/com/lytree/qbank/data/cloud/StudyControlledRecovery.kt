package com.lytree.qbank.data.cloud

import android.content.Context
import com.lytree.qbank.data.db.*
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.UUID

/** Explicit user-controlled recovery. No network writes except a read-only receipt lookup. */
internal object StudyControlledRecovery {
    private val mutex=Mutex()
    data class Center(val generation:String,val heads:Map<String,Long>)
    data class Check(val owner:StudyStore.Owner,val previous:String?,val local:Map<String,Long>,val center:Center,val blockers:List<String>)
    data class Backup(val owner:StudyStore.Owner,val center:Center?,val file:File,val digest:String)
    data class Receipt(val entity:String,val key:String,val status:String)
    fun center(status:JSONObject):Center {
        val f=status.getJSONObject("studyFeatures")
        require(f.optBoolean("controlledRecovery")&&f.optBoolean("entityFilter")){"当前中心尚未开放受控重拉"}
        val generation=f.getString("restoreGeneration")
        require(StudyContract.isGid(generation))
        val heads=f.getJSONObject("entityHeads")
        return Center(generation,StudyRecoveryStore.entities.associateWith{e->
            require(heads.has(e));requireNotNull(heads.getString(e).toLongOrNull()).also{require(it>=0)}
        })
    }
    private fun session(context:Context):Pair<CloudSync.Session,StudyStore.Owner> {
        val session=CloudSync.load(context)?:error("请先确认当前账号")
        val owner=StudyStore.cloudOwner(session)
        check(StudyStore.currentOwner(context)==owner)
        return session to owner
    }
    private fun current(context:Context,session:CloudSync.Session,owner:StudyStore.Owner)=
        CloudSync.load(context)==session&&StudyStore.currentOwner(context)==owner
    suspend fun inspect(context:Context):Check=withContext(Dispatchers.IO){
        val(s,o)=session(context)
        val store=StudyRecoveryStore(QBankDb.get(context).readableDatabase,o)
        check(store.paused())
        val c=center(CloudSync.syncStatus(s,0))
        check(current(context,s,o))
        Check(o,store.generation(),store.cursors(),c,store.blockers())
    }
    suspend fun backup(context:Context,check:Check?):Backup=mutex.withLock{withContext(Dispatchers.IO){
        val o=StudyStore.currentOwner(context)
        require(o.cloud)
        val s=if(check!=null)session(context).first else null
        fun active()=StudyStore.currentOwner(context)==o&&(s==null||current(context,s,o))
        require(check==null||o==check.owner)
        val store=StudyRecoveryStore(QBankDb.get(context).writableDatabase,o)
        check(store.paused())
        if(check!=null)require(center(CloudSync.syncStatus(requireNotNull(s),0))==check.center){"中心已改变，请重新核对"}
        check(active())
        val raw=store.snapshot()
        val digest=StudyRecoveryStore.sha(raw)
        val directory=File(context.filesDir,"study-recovery").apply{check(isDirectory||mkdirs())}
        val target=File(directory,"study-recovery-${UUID.randomUUID()}.json")
        val tmp=File.createTempFile("protect-",".partial",directory)
        try{
            FileOutputStream(tmp).use{it.write(raw.toByteArray(Charsets.UTF_8));it.fd.sync()}
            check(active())
            check(tmp.renameTo(target))
            check(StudyRecoveryStore.sha(target.readText(Charsets.UTF_8))==digest)
            store.markProtectedBackup(target.name)
            Backup(o,check?.center,target,digest)
        }finally{if(tmp.exists())tmp.delete()}
    }}
    /** Survives process restart; old backups are export-only and never authorize a new cutover. */
    suspend fun previousBackup(context:Context):Backup?=withContext(Dispatchers.IO){
        val owner=StudyStore.currentOwner(context)
        if(!owner.cloud)return@withContext null
        val name=QBankDb.get(context).syncState("study_recovery_backup:"+owner.key)?:return@withContext null
        if(!name.matches(Regex("study-recovery-[0-9a-f-]{36}[.]json")))return@withContext null
        val dir=File(context.filesDir,"study-recovery").canonicalFile
        val file=File(dir,name).canonicalFile
        if(file.parentFile!=dir||!file.isFile||file.length()>80L*1024*1024)return@withContext null
        val raw=file.readText(Charsets.UTF_8)
        if(JSONObject(raw).optString("owner")!=owner.key||StudyStore.currentOwner(context)!=owner)return@withContext null
        Backup(owner,null,file,StudyRecoveryStore.sha(raw))
    }
    suspend fun receipts(context:Context,check:Check):List<Receipt> =mutex.withLock{withContext(Dispatchers.IO){
        val(s,o)=session(context)
        require(o==check.owner)
        check(center(CloudSync.syncStatus(s,0))==check.center)
        val store=StudyRecoveryStore(QBankDb.get(context).readableDatabase,o)
        check(store.paused())
        val batches=store.fixedBatches()
        val results=ArrayList<Receipt>()
        for(batch in batches){
            check(current(context,s,o))
            val r=CloudSync.recoveryReceipt(s,check.center.generation,batch.key,batch.hash)
            val status=r.getString("status")
            require(status in setOf("matched","missing","mismatch","generation_changed"))
            if(status!="generation_changed")require(r.getString("restoreGeneration")==check.center.generation)
            if(status=="matched")require(r.optJSONObject("response")!=null)
            results.add(Receipt(batch.entity,batch.key,status))
        }
        check(current(context,s,o))
        check(center(CloudSync.syncStatus(s,0))==check.center)
        results
    }}

    /** Strict, pinned full read. All temporary changes are in an unshared SQLite instance. */
    suspend fun recover(context:Context,backup:Backup,confirmed:Boolean,progress:(String)->Unit={}):Center=mutex.withLock{withContext(Dispatchers.IO){
        require(confirmed)
        val(s,o)=session(context)
        require(o==backup.owner)
        val db=QBankDb.get(context)
        val store=StudyRecoveryStore(db.writableDatabase,o)
        fun active(){check(current(context,s,o)&&store.paused()){"账号或恢复状态已改变"}}
        active()
        val root=File(context.filesDir,"study-recovery").canonicalFile
        require(backup.file.canonicalFile.parentFile==root&&backup.file.isFile&&backup.file.length()<=80L*1024*1024)
        require(StudyRecoveryStore.sha(backup.file.readText(Charsets.UTF_8))==backup.digest)
        require(StudyRecoveryStore.sha(store.snapshot())==backup.digest){"保护备份后本机数据变更，请重新备份"}
        require(store.blockers().isEmpty()){"存在旧代际待发或未确认草稿，保留原状态"}
        val start=center(CloudSync.syncStatus(s,0))
        require(start==backup.center){"中心已改变，请重新核对"}
        StudyRecoveryStore.Stage(o).use{stage->
            for(entity in StudyRecoveryStore.entities){
                var cursor=0L
                var count=0
                val head=start.heads.getValue(entity)
                do{
                    coroutineContext.ensureActive();active()
                    require(++count<=1000){"学习流超出安全页数限制"}
                    val page=CloudSync.studyEntityChanges(s,entity,cursor,start.generation,head)
                    active()
                    require(page.restoreGeneration==start.generation&&page.headCursor==head&&!page.cursorAhead&&!page.resetRequired)
                    require(page.nextCursor in cursor..head&&(!page.hasMore||page.nextCursor>cursor))
                    require(page.changes.all{it.entity==entity&&it.seq<=head})
                    stage.apply(entity,cursor,page)
                    cursor=page.nextCursor
                    progress("$entity $cursor / $head")
                }while(page.hasMore)
                require(cursor==head){"学习流不完整"}
            }
            stage.validateCalc()
            for(result in stage.activePaceResults()){
                coroutineContext.ensureActive();active()
                stage.validateProfile(result)
                val gid=result.getString("recordGid")
                val parent=CloudSync.studyExportRecord(s,gid)
                require(parent.getString("gid")==gid&&parent.getString("status")=="done"){"控时父记录不存在"}
                val map=result.getJSONArray("questionMap")
                val wanted=(0 until map.length()).associate{val row=map.getJSONObject(it);row.getInt("position") to row.getString("questionGid")}
                val selected=parent.optJSONObject("selectionJson")?.optJSONArray("questionGids")
                if(selected!=null){
                    val expected=(0 until selected.length()).associateWith{selected.getString(it)}
                    require(wanted==expected){"控时父题序不一致"}
                }else{
                    val rows=parent.optJSONArray("items")?.takeIf{it.length()>0}?:parent.getJSONArray("answers")
                    val expected=(0 until rows.length()).associate{val row=rows.getJSONObject(it);row.getInt("position") to row.getString("questionGid")}
                    require(wanted==expected){"控时父题序不一致"}
                }
            }
            coroutineContext.ensureActive();active()
            require(center(CloudSync.syncStatus(s,0))==start){"恢复期间中心产生变化"}
            coroutineContext.ensureActive();active()
            val job=coroutineContext[Job]
            synchronized(StudyRestoreGuard){
                store.commit(stage,start.heads,start.generation,backup.digest,{current(context,s,o)&&job?.isActive!=false})
            }
            progress("学习镜像已安全切换")
            start
        }
    }}
}