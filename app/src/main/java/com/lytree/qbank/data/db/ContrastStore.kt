package com.lytree.qbank.data.db

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.ContrastWireContract
import com.lytree.qbank.data.cloud.StudyContract
import com.lytree.qbank.engine.*
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.UUID

/** M5 additive SQLite namespace. No ordinary record, pace, plan, or M1 data is modified. */
class ContrastStore(private val sql:SQLiteDatabase) {
    companion object {
        const val ENTITY=ContrastWireContract.ENTITY
        fun createSchema(db:SQLiteDatabase) {
            db.execSQL("""CREATE TABLE IF NOT EXISTS contrast_sessions(
                owner TEXT NOT NULL, entity TEXT NOT NULL, gid TEXT NOT NULL, payload TEXT NOT NULL,
                rev INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
                state TEXT NOT NULL, PRIMARY KEY(owner,entity,gid))""")
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_contrast_sessions_owner ON contrast_sessions(owner,entity,deleted,updated_at)")
            db.execSQL("""CREATE TABLE IF NOT EXISTS contrast_outbox(
                owner TEXT NOT NULL, entity TEXT NOT NULL, gid TEXT NOT NULL, payload TEXT NOT NULL,
                base_rev INTEGER NOT NULL, batch_key TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
                error_code TEXT NOT NULL DEFAULT '', PRIMARY KEY(owner,entity,gid), UNIQUE(owner,entity,batch_key))""")
            db.execSQL("""CREATE TABLE IF NOT EXISTS contrast_cursors(owner TEXT NOT NULL,entity TEXT NOT NULL,
                cursor INTEGER NOT NULL,PRIMARY KEY(owner,entity))""")
            db.execSQL("""CREATE TABLE IF NOT EXISTS contrast_conflicts(owner TEXT NOT NULL,entity TEXT NOT NULL,
                gid TEXT NOT NULL, server_rev INTEGER NOT NULL, server_payload TEXT, error_code TEXT NOT NULL,
                PRIMARY KEY(owner,entity,gid))""")
            db.execSQL("""CREATE TABLE IF NOT EXISTS contrast_catalogs(owner TEXT PRIMARY KEY,
                source TEXT NOT NULL, content_rev INTEGER NOT NULL, status TEXT NOT NULL,
                payload TEXT NOT NULL, updated_at INTEGER NOT NULL)""")
            db.execSQL("""CREATE TABLE IF NOT EXISTS contrast_catalog_versions(owner TEXT NOT NULL,
                source TEXT NOT NULL,group_gid TEXT NOT NULL,content_rev INTEGER NOT NULL,content_hash TEXT NOT NULL,
                learning_group TEXT NOT NULL, PRIMARY KEY(owner,source,group_gid,content_rev,content_hash))""")
        }
    }

    data class Row(val gid:String,val payloadJson:String,val rev:Int,val state:String,val deleted:Boolean,
        val updatedAt:Long) { val payload:JSONObject get()=JSONObject(payloadJson) }
    data class Batch(val owner:String,val gid:String,val payloadJson:String,val baseRev:Int,val key:String) {
        val items:JSONArray get()=JSONArray().put(JSONObject().put("entity",ENTITY).put("gid",gid)
            .put("op","upsert").put("baseRev",baseRev).put("payload",JSONObject(payloadJson)))
    }
    data class Conflict(val gid:String,val serverRev:Int,val serverPayload:JSONObject?,val errorCode:String)
    private data class Pending(val batch:Batch,val state:String,val error:String)

    private inline fun <T> tx(block:()->T):T {
        sql.beginTransaction()
        try { val result=block();sql.setTransactionSuccessful();return result }finally{sql.endTransaction()}
    }
    private fun id(gid:String):String {
        require(StudyContract.isGid(gid));return gid.lowercase(Locale.ROOT)
    }
    private fun partition(owner:StudyStore.Owner,gid:String)=arrayOf(owner.key,ENTITY,id(gid))
    private fun read(c:android.database.Cursor)=Row(c.getString(0),c.getString(1),c.getInt(2),c.getString(3),c.getInt(4)!=0,c.getLong(5))
    fun row(owner:StudyStore.Owner,gid:String):Row?=sql.rawQuery(
        "SELECT gid,payload,rev,state,deleted,updated_at FROM contrast_sessions WHERE owner=? AND entity=? AND gid=?",
        partition(owner,gid)).use { if(it.moveToFirst())read(it)else null }
    fun rows(owner:StudyStore.Owner):List<Row> = sql.rawQuery(
        "SELECT gid,payload,rev,state,deleted,updated_at FROM contrast_sessions WHERE owner=? AND entity=? AND deleted=0 ORDER BY updated_at,gid",
        arrayOf(owner.key,ENTITY)).use { c->buildList { while(c.moveToNext()) add(read(c)) } }
    fun rowsInFinishedRange(owner:StudyStore.Owner,min:Long,max:Long,fresh:Boolean):List<Row> = try {
        sql.rawQuery("""SELECT gid,payload,rev,state,deleted,updated_at FROM contrast_sessions
            WHERE owner=? AND entity=? AND deleted=0 AND state IN ('pending','synced','local-only')
            AND (CAST(? AS INTEGER)=0 OR state<>'synced')
            AND CAST(json_extract(payload,'$.finishedAt') AS INTEGER)>=CAST(? AS INTEGER)
            AND CAST(json_extract(payload,'$.finishedAt') AS INTEGER)<CAST(? AS INTEGER)
            ORDER BY updated_at,gid""",arrayOf(owner.key,ENTITY,if(fresh)"1"else"0",min.toString(),max.toString()))
            .use{c->buildList{while(c.moveToNext())add(read(c))}}
    }catch(_:android.database.sqlite.SQLiteException){
        rows(owner).filter{it.state in setOf("pending","synced","local-only")&&(!fresh||it.state!="synced")&&it.payload.getLong("finishedAt") in min until max}
    }
    fun history(owner:StudyStore.Owner):List<ContrastStoredSession> = rows(owner).map { ContrastStoredSession(owner.key,it.gid,it.payloadJson) }
    fun pendingCount(owner:StudyStore.Owner):Int=sql.rawQuery("SELECT COUNT(*) FROM contrast_outbox WHERE owner=? AND entity=?",
        arrayOf(owner.key,ENTITY)).use{it.moveToFirst();it.getInt(0)}
    fun retryableCount(owner:StudyStore.Owner):Int=sql.rawQuery("SELECT COUNT(*) FROM contrast_outbox WHERE owner=? AND entity=? AND state='pending'",
        arrayOf(owner.key,ENTITY)).use{it.moveToFirst();it.getInt(0)}
    fun cursor(owner:StudyStore.Owner):Long=sql.rawQuery("SELECT cursor FROM contrast_cursors WHERE owner=? AND entity=?",
        arrayOf(owner.key,ENTITY)).use{if(it.moveToFirst())it.getLong(0)else 0L}
    private fun pending(owner:StudyStore.Owner,gid:String):Pending?=sql.rawQuery(
        "SELECT payload,base_rev,batch_key,state,error_code FROM contrast_outbox WHERE owner=? AND entity=? AND gid=?",
        partition(owner,gid)).use{if(it.moveToFirst())Pending(Batch(owner.key,id(gid),it.getString(0),it.getInt(1),it.getString(2)),it.getString(3),it.getString(4))else null}
    fun conflict(owner:StudyStore.Owner,gid:String):Conflict?=sql.rawQuery(
        "SELECT server_rev,server_payload,error_code FROM contrast_conflicts WHERE owner=? AND entity=? AND gid=?",
        partition(owner,gid)).use{if(it.moveToFirst())Conflict(id(gid),it.getInt(0),it.getString(1)?.let(::JSONObject),it.getString(2))else null}

    private fun put(owner:StudyStore.Owner,gid:String,raw:String,rev:Int,updatedAt:Long,deleted:Boolean,state:String) {
        check(sql.insertWithOnConflict("contrast_sessions",null,ContentValues().apply {
            put("owner",owner.key);put("entity",ENTITY);put("gid",id(gid));put("payload",raw);put("rev",rev)
            put("updated_at",updatedAt);put("deleted",if(deleted)1 else 0);put("state",state)
        },SQLiteDatabase.CONFLICT_REPLACE)!=-1L)
    }
    private fun enqueue(owner:StudyStore.Owner,gid:String,raw:String,basis:Int) {
        require(owner.cloud)
        sql.insertOrThrow("contrast_outbox",null,ContentValues().apply {
            put("owner",owner.key);put("entity",ENTITY);put("gid",id(gid));put("payload",raw)
            put("base_rev",basis);put("batch_key",UUID.randomUUID().toString())
        })
    }
    private fun mark(owner:StudyStore.Owner,gid:String,state:String,code:String) {
        val reason=code.filter { it.isLetterOrDigit()||it=='_'||it=='-' }.take(80)
        sql.execSQL("UPDATE contrast_outbox SET state=?,error_code=? WHERE owner=? AND entity=? AND gid=?",
            arrayOf(state,reason,owner.key,ENTITY,id(gid)))
        sql.execSQL("UPDATE contrast_sessions SET state=? WHERE owner=? AND entity=? AND gid=?",
            arrayOf(state,owner.key,ENTITY,id(gid)))
    }
    private fun recordConflict(owner:StudyStore.Owner,gid:String,rev:Int,payload:JSONObject?,code:String) {
        check(sql.insertWithOnConflict("contrast_conflicts",null,ContentValues().apply {
            put("owner",owner.key);put("entity",ENTITY);put("gid",id(gid));put("server_rev",rev)
            put("server_payload",payload?.toString());put("error_code",code)
        },SQLiteDatabase.CONFLICT_REPLACE)!=-1L)
    }

    /** Cache the authorized current catalog and retain exact old group/version/hash rows for a frozen session. */
    fun cacheCatalog(owner:StudyStore.Owner,raw:JSONObject,now:Long):Boolean=tx {
        require(owner.key.isNotBlank()&&now>=0)
        val parsed=ContrastCatalogCodec.decode(raw)
        val old=latestCatalog(owner)
        // An account already using workspace must never silently fall back to the legacy source.
        if(old?.optString("source")=="workspace"&&parsed.source=="legacy")return@tx false
        if(old?.optString("source")==parsed.source) {
            if(parsed.status !in listOf("ready","ok","empty") && old.optString("status") in listOf("ready","ok","empty"))return@tx false
            if(parsed.contentRev<old.optLong("contentRev",0))return@tx false
        }
        val rawGroups=raw.getJSONArray("groups")
        val byId=parsed.groups.associateBy { it.groupGid }
        repeat(rawGroups.length()){i->
            val row=rawGroups.getJSONObject(i)
            val group=byId[row.getJSONObject("group").getString("groupGid")]?:return@repeat
            // Retain old snapshots even after this group's current members/version are replaced.
            check(sql.insertWithOnConflict("contrast_catalog_versions",null,ContentValues().apply {
                put("owner",owner.key);put("source",group.source);put("group_gid",id(group.groupGid))
                put("content_rev",group.contentRev);put("content_hash",group.contentHash);put("learning_group",row.toString())
            },SQLiteDatabase.CONFLICT_REPLACE)!=-1L)
        }
        check(sql.insertWithOnConflict("contrast_catalogs",null,ContentValues().apply {
            put("owner",owner.key);put("source",parsed.source);put("content_rev",parsed.contentRev)
            put("status",parsed.status);put("payload",raw.toString());put("updated_at",now)
        },SQLiteDatabase.CONFLICT_REPLACE)!=-1L)
        true
    }
    fun latestCatalog(owner:StudyStore.Owner):JSONObject?=sql.rawQuery("SELECT payload FROM contrast_catalogs WHERE owner=?",arrayOf(owner.key))
        .use { if(it.moveToFirst())JSONObject(it.getString(0))else null }
    fun catalog(owner:StudyStore.Owner):ContrastCatalog?=latestCatalog(owner)?.let(ContrastCatalogCodec::decode)
    private fun cachedGroup(owner:StudyStore.Owner,payload:JSONObject):ContrastGroupSnapshot? {
        val source=payload.getString("source");val rev=payload.getLong("contentRev")
        val group=sql.rawQuery("""SELECT learning_group FROM contrast_catalog_versions
            WHERE owner=? AND source=? AND group_gid=? AND content_rev=? AND content_hash=?""",
            arrayOf(owner.key,source,id(payload.getString("groupGid")),rev.toString(),payload.getString("contentHash")))
            .use { if(it.moveToFirst())JSONObject(it.getString(0))else null }?:return null
        val catalog=JSONObject().put("source",source).put("contentRev",rev).put("status","ready")
            .put("groups",JSONArray().put(group)).put("unmappedCount",0)
        return ContrastCatalogCodec.decode(catalog).groups.singleOrNull()
    }
    /** Client checks exact cached frozen proof+content only. HMAC itself is verified by the trusted server. */
    private fun matchesCached(owner:StudyStore.Owner,payload:JSONObject):Boolean=runCatching {
        if(payload.has("deletedAt"))return true
        val group=cachedGroup(owner,payload)?:return false
        val members=group.members.associateBy { it.wordId }
        val choices=group.choices.associateBy { it.choiceId }
        val items=payload.getJSONArray("items")
        repeat(items.length()) { i->
            val item=items.getJSONObject(i)
            val word=item.getString("wordId")
            val snapshot=item.getJSONObject("snapshot")
            if(word !in members)return false
            when(item.getString("mode")){
                "choice" -> {
                    val choice=choices[snapshot.getString("choiceId")]?:return false
                    if(!StudyContract.equivalent(snapshot,choice.frozenSnapshot())) return false
                }
                "self-assessment" -> {
                    val member=members.getValue(word)
                    val proof=group.memberProofs[word]?:return false
                    if(snapshot.getString("proof")!=proof||snapshot.getString("word")!=member.word||
                        !StudyContract.equivalent(snapshot.getJSONObject("reveal"),member.revealJson()))return false
                }
                else->return false
            }
        }
        true
    }.getOrDefault(false)

    /** Same owner+gid+exact payload is idempotent; different contents never overwrite. */
    fun complete(owner:StudyStore.Owner,completion:ContrastCompletion):ContrastSaveResult=tx {
        if(owner.key!=completion.owner||!StudyContract.isGid(completion.gid))return@tx ContrastSaveResult.CONFLICT
        val p=runCatching { JSONObject(completion.payloadJson) }.getOrNull()?:return@tx ContrastSaveResult.CONFLICT
        if(!ContrastWireContract.valid(p)||p.has("deletedAt"))return@tx ContrastSaveResult.CONFLICT
        val existing=row(owner,completion.gid)
        if(existing!=null) return@tx if(!existing.deleted&&StudyContract.equivalent(existing.payload,p))
            ContrastSaveResult.ALREADY_SAVED else ContrastSaveResult.CONFLICT
        if(!matchesCached(owner,p))return@tx ContrastSaveResult.CONFLICT
        put(owner,completion.gid,completion.payloadJson,0,p.getLong("finishedAt"),false,if(owner.cloud)"pending" else "local-only")
        if(owner.cloud)enqueue(owner,completion.gid,completion.payloadJson,0)
        ContrastSaveResult.SAVED
    }

    /** Delete only a confirmed cloud row; a creation with unknown acknowledgement must first reconcile. */
    fun requestDelete(owner:StudyStore.Owner,gid:String,now:Long):Boolean=tx {
        val old=row(owner,gid)?:return@tx false
        if(old.deleted||now !in 1..253402300799999L)return@tx false
        if(owner.cloud&&(old.rev<=0||old.state!="synced"||pending(owner,gid)!=null))return@tx false
        val tomb=JSONObject().put("schemaVersion",1).put("deletedAt",now).toString()
        put(owner,gid,tomb,old.rev,now,true,if(owner.cloud)"pending" else "local-only")
        if(owner.cloud)enqueue(owner,gid,tomb,old.rev)
        true
    }

    /** One frozen item per batch, same persisted key and payload on every retry. */
    fun nextBatch(owner:StudyStore.Owner):Batch?=tx {
        require(owner.cloud)
        val gids=sql.rawQuery("SELECT gid FROM contrast_outbox WHERE owner=? AND entity=? AND state='pending' ORDER BY gid",
            arrayOf(owner.key,ENTITY)).use { c->buildList { while(c.moveToNext())add(c.getString(0)) } }
        for(gid in gids) {
            val p=pending(owner,gid)?:continue
            val payload=runCatching { JSONObject(p.batch.payloadJson) }.getOrNull()
            if(payload==null||!ContrastWireContract.valid(payload)||(!payload.has("deletedAt")&&!matchesCached(owner,payload))) {
                mark(owner,gid,"rejected","CONTENT_PROOF_MISSING");continue // quarantine; preserve original bytes
            }
            return@tx p.batch
        }
        null
    }

    fun rejectBatch(owner:StudyStore.Owner,batch:Batch,code:String):Boolean=tx {
        if(batch.owner!=owner.key||pending(owner,batch.gid)?.batch!=batch)return@tx false
        mark(owner,batch.gid,"rejected",code);true
    }

    /** Malformed or duplicate acknowledgements cannot delete a different/newer outbox. */
    fun acknowledge(owner:StudyStore.Owner,batch:Batch,outcomes:List<CloudSync.PushOutcome>):Boolean=tx {
        require(batch.owner==owner.key&&outcomes.size==1&&outcomes[0].index==0)
        val current=pending(owner,batch.gid)?:return@tx false
        if(current.batch!=batch||current.state!="pending")return@tx false
        val result=outcomes.single()
        val old=row(owner,batch.gid)?:error("Contrast outbox row missing")
        when(result.status) {
            "applied"->{
                require(result.rev>0&&result.seq>0&&result.rev>=old.rev)
                put(owner,batch.gid,batch.payloadJson,result.rev,old.updatedAt,old.deleted,"synced")
                check(sql.delete("contrast_outbox","owner=? AND entity=? AND gid=? AND batch_key=?",arrayOf(owner.key,ENTITY,batch.gid,batch.key))==1)
                sql.delete("contrast_conflicts","owner=? AND entity=? AND gid=?",partition(owner,batch.gid))
            }
            "conflict","rejected"->{
                val code=result.error?.optString("code")?.filter { it.isLetterOrDigit()||it=='_'||it=='-' }?.take(80)
                    ?.ifBlank{result.status}?:result.status
                val state=if(result.status=="conflict")"conflict" else "rejected"
                val remote=result.serverPayload
                if(remote!=null)require(ContrastWireContract.valid(remote)&&result.serverRev>0)
                mark(owner,batch.gid,state,code)
                recordConflict(owner,batch.gid,result.serverRev,remote,code)
                if(remote?.has("deletedAt")==true&&result.serverRev>old.rev)
                    put(owner,batch.gid,remote.toString(),result.serverRev,remote.getLong("deletedAt"),true,"conflict")
            }
            else->error("Invalid contrast push acknowledgement")
        }
        true
    }

    /** Entire filtered entity page validated and committed atomically with its owner-specific cursor. */
    fun applyPage(owner:StudyStore.Owner,from:Long,page:CloudSync.ChangesPage)=tx {
        require(owner.cloud&&cursor(owner)==from&&page.nextCursor>=from&&(!page.hasMore||page.nextCursor>from))
        var seq=from
        for(c in page.changes) {
            require(c.entity==ENTITY&&c.op=="upsert"&&c.rev>0&&c.seq>seq&&c.seq<=page.nextCursor&&StudyContract.isGid(c.gid))
            val payload=requireNotNull(c.payload)
            require(ContrastWireContract.valid(payload))
            seq=c.seq
            val gid=id(c.gid)
            val old=row(owner,gid)
            val out=pending(owner,gid)
            val deleted=payload.has("deletedAt")
            if(old!=null&&c.rev<old.rev)continue
            if(old!=null&&c.rev==old.rev) {
                // Same confirmed revision is immutable. A pending local delete keeps old rev but
                // the previous active base is allowed to reappear while the tombstone is pending.
                if(old.state=="synced")require(StudyContract.equivalent(old.payload,payload))
                continue
            }
            if(old?.deleted==true&&!deleted&&out==null)error("Confirmed contrast tombstone cannot be resurrected")
            if(out!=null) {
                val local=JSONObject(out.batch.payloadJson)
                if(StudyContract.equivalent(local,payload)) {
                    // An exact returned expanded row is itself confirmation, including lost receipt.
                    put(owner,gid,payload.toString(),c.rev,c.updatedAt,deleted,"synced")
                    check(sql.delete("contrast_outbox","owner=? AND entity=? AND gid=?",partition(owner,gid))==1)
                    sql.delete("contrast_conflicts","owner=? AND entity=? AND gid=?",partition(owner,gid))
                } else {
                    mark(owner,gid,"conflict",if(deleted)"REMOTE_DELETED" else "CONTENT_CONFLICT")
                    recordConflict(owner,gid,c.rev,payload,if(deleted)"REMOTE_DELETED" else "CONTENT_CONFLICT")
                    if(deleted)put(owner,gid,payload.toString(),c.rev,c.updatedAt,true,"conflict")
                }
            } else {
                put(owner,gid,payload.toString(),c.rev,c.updatedAt,deleted,"synced")
            }
        }
        require(seq==page.nextCursor)
        check(sql.insertWithOnConflict("contrast_cursors",null,ContentValues().apply {
            put("owner",owner.key);put("entity",ENTITY);put("cursor",seq)
        },SQLiteDatabase.CONFLICT_REPLACE)!=-1L)
    }
}
