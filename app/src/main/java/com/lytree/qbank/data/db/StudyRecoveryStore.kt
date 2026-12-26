package com.lytree.qbank.data.db

import android.content.ContentValues
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.StudyContract
import com.lytree.qbank.ui.study.PlanState
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/** Recovery only touches owner-scoped learning mirrors; pending data, ordinary records and cursors are never replaced. */
internal class StudyRecoveryStore(private val sql:SQLiteDatabase,private val owner:StudyStore.Owner) {
    companion object {
        val entities=listOf("calc_session","study_plan","pace_profile","pace_result","contrast_session")
        private val mirror=listOf("study_sessions","study_cursors","pace_entities","pace_cursors","contrast_sessions","contrast_cursors")
        private val protect=mirror+listOf("study_outbox","pace_drafts","contrast_outbox","contrast_conflicts","contrast_catalogs","contrast_catalog_versions","study_legacy_imports")
        fun sha(value:String)=MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8)).joinToString(""){"%02x".format(it)}
    }
    private val key=owner.key
    private fun state(name:String)=sql.rawQuery("SELECT value FROM sync_state WHERE key=?",arrayOf(name+":"+key)).use{if(it.moveToFirst())it.getString(0)else null}
    private fun set(name:String,value:String){
        check(sql.insertWithOnConflict("sync_state",null,ContentValues().apply{put("key",name+":"+key);put("value",value)},SQLiteDatabase.CONFLICT_REPLACE)!=-1L)
    }
    fun generation()=state("study_generation")
    fun paused()=state("study_restore_pause")=="true"
    fun cursors():Map<String,Long> {
        val pace=PaceStore(sql)
        return linkedMapOf("calc_session" to StudyStore(sql).cursor(owner),"study_plan" to PlanState(state("study_plan")).cursor,
            "pace_profile" to pace.cursor(key,"pace_profile"),"pace_result" to pace.cursor(key,"pace_result"),"contrast_session" to ContrastStore(sql).cursor(owner))
    }
    private fun rows(table:String,where:String="owner=?",args:Array<String> = arrayOf(key)):List<JSONObject> {
        require(table in protect)
        return sql.rawQuery("SELECT * FROM $table WHERE $where ORDER BY rowid",args).use{c->buildList{
            while(c.moveToNext()){
                val row=JSONObject()
                for(i in 0 until c.columnCount)row.put(c.getColumnName(i),when(c.getType(i)){
                    Cursor.FIELD_TYPE_NULL->JSONObject.NULL
                    Cursor.FIELD_TYPE_INTEGER->c.getLong(i)
                    Cursor.FIELD_TYPE_FLOAT->c.getDouble(i)
                    Cursor.FIELD_TYPE_STRING->c.getString(i)
                    else->error("Unsupported recovery field")
                })
                add(row)
            }
        }}
    }
    private fun count(table:String,condition:String="1=1"):Int {
        require(table in protect)
        return sql.rawQuery("SELECT COUNT(*) FROM $table WHERE owner=? AND ($condition)",arrayOf(key)).use{it.moveToFirst();it.getInt(0)}
    }
    fun blockers():List<String> = buildList {
        for(t in listOf("study_outbox","contrast_outbox","contrast_conflicts")){
            val n=count(t);if(n>0)add("$t: $n")
        }
        val drafts=count("pace_drafts","state<>'synced'");if(drafts>0)add("控时尚未确认草稿/待发: $drafts")
        val calc=count("study_sessions","state<>'synced'");if(calc>0)add("速算尚未确认: $calc")
        val contrast=count("contrast_sessions","state<>'synced'");if(contrast>0)add("辨析尚未确认: $contrast")
        // Ordinary change_log has no durable per-batch body/key; never unlock a same-center unconfirmed legacy queue.
        val hasOrdinary=sql.rawQuery("SELECT 1 FROM sqlite_master WHERE type='table' AND name='change_log'",null).use{it.moveToFirst()}
        if(hasOrdinary){
            val bound=sql.rawQuery("SELECT value FROM sync_state WHERE key='recordSyncOwner'",null).use{if(it.moveToFirst())it.getString(0)else null}
            val host=owner.key.removePrefix("cloud:").substringBefore("\n")
            if(bound==null||bound.substringBefore("\n").trimEnd('/')==host){
                val pending=sql.rawQuery("SELECT COUNT(*) FROM change_log WHERE pushed=0 AND entity IN ('record','record_item','record_answer','draft_answer','review_event','review_preference','record_tombstone')",null).use{it.moveToFirst();it.getInt(0)}
                if(pending>0)add("普通作答待确认 $pending 项（保留原队列，须另做记录核对）")
            }
        }
        val planRaw=state("study_plan")
        val plan=PlanState(planRaw)
        if(plan.pending!=null||plan.draft!=null||plan.remote!=null||plan.issue.isNotBlank())add("计划待发或冲突")
        if(planRaw!=null&&runCatching{JSONObject(planRaw)}.isFailure)add("计划本机数据不可读")
    }
    /** Raw rows preserve fixed batch key + payload with their original string representation. */
    fun snapshot():String {
        if(sql.inTransaction())return snapshotLocked()
        sql.beginTransaction()
        try{val snapshot=snapshotLocked();sql.setTransactionSuccessful();return snapshot}finally{sql.endTransaction()}
    }
    private fun snapshotLocked():String {
        val root=JSONObject().put("schemaVersion",1).put("owner",key)
            .put("generation",generation()?:JSONObject.NULL).put("paused",paused()).put("cursors",JSONObject(cursors()))
            .put("plan",state("study_plan")?:JSONObject.NULL)
        var bytes=0L
        val tables=JSONObject()
        for(table in protect) {
            val items=JSONArray()
            for(row in rows(table)) {
                bytes+=row.toString().toByteArray(Charsets.UTF_8).size
                require(bytes<=64L*1024*1024){"学习保护备份超出64MiB安全上限"}
                items.put(row)
            }
            tables.put(table,items)
        }
        return root.put("tables",tables).toString()
    }
    data class Batch(val entity:String,val key:String,val items:String) {
        val hash:String get()=sha(items)
    }
    /** Never call nextBatch: it may assign keys/reject or mutate pending rows. */
    fun fixedBatches():List<Batch> {
        fun item(entity:String,gid:String,base:Int,raw:String)=JSONObject().put("entity",entity)
            .put("gid",gid).put("op","upsert").put("baseRev",base).put("payload",JSONObject(raw))
        val result=ArrayList<Batch>()
        val calc=rows("study_outbox").filter{it.optString("batch_id").isNotBlank()}.groupBy{it.getString("batch_id")}
        calc.forEach{(batch,items)->
            val arr=JSONArray()
            items.sortedBy{it.getString("gid")}.forEach{r->arr.put(item("calc_session",r.getString("gid"),r.getInt("base_rev"),r.getString("payload")))}
            result.add(Batch("calc_session",batch,arr.toString()))
        }
        rows("contrast_outbox").filter{it.optString("batch_key").isNotBlank()}.forEach{r->
            result.add(Batch("contrast_session",r.getString("batch_key"),JSONArray().put(item("contrast_session",r.getString("gid"),r.getInt("base_rev"),r.getString("payload"))).toString()))
        }
        rows("pace_drafts").filter{it.optString("batch_key").isNotBlank()&&!it.isNull("payload")&&it.optString("payload").isNotBlank()&&it.optString("state")!="synced"}.forEach{r->
            result.add(Batch("pace_result",r.getString("batch_key"),JSONArray().put(item("pace_result",r.getString("result_gid"),0,r.getString("payload"))).toString()))
        }
        val plan=PlanState(state("study_plan"))
        plan.pending?.let{id->result.add(Batch("study_plan",id,plan.batch().toString()))}
        return result
    }

    class Stage(val owner:StudyStore.Owner):AutoCloseable {
        val db:SQLiteDatabase=SQLiteDatabase.create(null)
        val plan=PlanState(null)
        private val calc:StudyStore
        private val pace:PaceStore
        private val contrast:ContrastStore
        private var bytes=0L
        private val revisions=hashMapOf<Pair<String,String>,Int>()
        private val profiles=hashMapOf<Pair<String,Int>,JSONObject>()
        init { StudyStore.createSchema(db);PaceStore.createSchema(db);ContrastStore.createSchema(db)
            calc=StudyStore(db);pace=PaceStore(db);contrast=ContrastStore(db) }
        fun apply(entity:String,from:Long,page:CloudSync.ChangesPage) {
            for(c in page.changes){
                val key=c.entity to c.gid
                require(c.rev>(revisions[key]?:0)){"同一学习项目修订顺序不合法"}
                revisions[key]=c.rev
                if(entity=="pace_profile"&&c.payload?.has("deletedAt")==false)profiles[c.gid to c.rev]=requireNotNull(c.payload)
                bytes+=requireNotNull(c.payload).toString().toByteArray(Charsets.UTF_8).size
                require(bytes<=64L*1024*1024){"暂存学习记录超出64MiB安全上限"}
            }
            when(entity) {
                "calc_session"->calc.applyPage(owner,from,page)
                "study_plan"->plan.applyPage(page)
                "pace_profile","pace_result"->pace.applyPage(owner.key,entity,from,page)
                "contrast_session"->contrast.applyPage(owner,from,page)
                else->error("Unknown stream")
            }
        }
        fun heads()=mapOf("calc_session" to calc.cursor(owner),"study_plan" to plan.cursor,
            "pace_profile" to pace.cursor(owner.key,"pace_profile"),"pace_result" to pace.cursor(owner.key,"pace_result"),"contrast_session" to contrast.cursor(owner))
        /** Replay must name a known root. Tombstoned roots may remain as historical references; live roots must validate exact frozen item. */
        fun validateCalc() {
            for(r in calc.rows(owner)){
                val p=r.payload
                if(p.optString("mode")!="replay")continue
                val source=p.getString("sourceGid")
                val root=calc.row(owner,source)?:error("缺少速算根场次")
                if(root.deleted)continue
                require(root.payload.optString("mode")!="replay")
                val rootItems=root.payload.getJSONArray("items")
                val originals=(0 until rootItems.length()).associate{rootItems.getJSONObject(it).getString("itemId") to rootItems.getJSONObject(it)}
                val seen=hashSetOf<String>()
                val items=p.getJSONArray("items")
                for(i in 0 until items.length()){
                    val item=items.getJSONObject(i);val origin=item.getString("originItemId")
                    require(seen.add(origin))
                    val old=originals[origin]?:error("缺少原始速算题")
                    require(listOf("prompt","parameters","targetMs").all{StudyContract.equivalent(old.opt(it),item.opt(it))})
                }
            }
        }
        fun validateProfile(result:JSONObject) {
            val snap=result.getJSONObject("profileSnapshot")
            if(!snap.isNull("profileGid")){
                val original=profiles[snap.getString("profileGid") to snap.getInt("profileRev")]?:error("缺少控时模板历史修订")
                require(listOf("name","warningSec","sections").all{StudyContract.equivalent(original.opt(it),snap.opt(it))})
            }
        }
        fun activePaceResults():List<JSONObject> = db.rawQuery("SELECT payload FROM pace_entities WHERE owner=? AND entity='pace_result' AND deleted=0 ORDER BY gid",arrayOf(owner.key)).use{c->buildList{while(c.moveToNext())add(JSONObject(c.getString(0)))}}
        override fun close(){db.close()}
    }
    private fun insertRow(table:String,row:JSONObject){
        val values=ContentValues()
        row.keys().forEach{column->when(val value=row.get(column)){
            JSONObject.NULL->values.putNull(column)
            is Int->values.put(column,value)
            is Long->values.put(column,value)
            is Double->values.put(column,value)
            is String->values.put(column,value)
            else->error("Unsupported recovery row")
        }}
        check(sql.insertOrThrow(table,null,values)!=-1L)
    }
    fun markProtectedBackup(path:String){set("study_recovery_backup",path)}
    /** A failure anywhere rolls back every replaced mirror and pause flag, including owner changed at commit. */
    fun commit(stage:Stage,head:Map<String,Long>,generation:String,backupDigest:String,current:()->Boolean,hook:()->Unit={}){
        require(stage.owner==owner&&StudyContract.isGid(generation)&&stage.heads()==head)
        sql.beginTransaction()
        try {
            check(current()&&paused()&&blockers().isEmpty())
            check(sha(snapshot())==backupDigest){"保护备份后本机数据已改变"}
            for(table in mirror){
                sql.delete(table,"owner=?",arrayOf(key))
                val staging=StudyRecoveryStore(stage.db,owner)
                for(row in staging.rows(table))insertRow(table,row)
                hook()
            }
            // Previous current catalog is not trusted for new generation; original cached versions and drafts remain protected.
            sql.delete("contrast_catalogs","owner=?",arrayOf(key))
            set("contrast_cap","false")
            set("pace_cap","false")
            set("study_plan",stage.plan.serialize())
            set("study_generation",generation)
            set("study_recovery_cutover",generation)
            check(current())
            set("study_restore_pause","false")
            sql.setTransactionSuccessful()
        }finally{sql.endTransaction()}
    }
}