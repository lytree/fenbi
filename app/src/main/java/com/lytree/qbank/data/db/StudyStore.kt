package com.lytree.qbank.data.db

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.StudyContract
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Independent namespace and cursor. The legacy record store and its sync cursor are untouched. */
class StudyStore(private val sql: SQLiteDatabase) {
    data class Owner(val key: String, val cloud: Boolean)
    data class Row(val gid: String, val payload: JSONObject, val rev: Int, val state: String, val deleted: Boolean)
    data class Batch(val key: String, val items: JSONArray)

    companion object {
        fun createSchema(db: SQLiteDatabase) {
            db.execSQL("""CREATE TABLE IF NOT EXISTS study_sessions(
                owner TEXT NOT NULL, gid TEXT NOT NULL, payload TEXT NOT NULL, rev INTEGER NOT NULL,
                updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
                state TEXT NOT NULL, PRIMARY KEY(owner,gid))""")
            db.execSQL("""CREATE INDEX IF NOT EXISTS idx_study_sessions_owner ON study_sessions(owner,deleted,updated_at)""")
            db.execSQL("""CREATE TABLE IF NOT EXISTS study_outbox(
                owner TEXT NOT NULL, gid TEXT NOT NULL, payload TEXT NOT NULL, base_rev INTEGER NOT NULL,
                batch_id TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'pending', error_code TEXT NOT NULL DEFAULT '',
                PRIMARY KEY(owner,gid))""")
            db.execSQL("""CREATE TABLE IF NOT EXISTS study_cursors(owner TEXT PRIMARY KEY, cursor INTEGER NOT NULL)""")
            createLegacySchema(db)
        }

        fun createLegacySchema(db: SQLiteDatabase) {
            db.execSQL("""CREATE TABLE IF NOT EXISTS study_legacy_imports(
                source_key TEXT PRIMARY KEY, owner TEXT NOT NULL, gid TEXT NOT NULL)""")
        }
        fun cloudOwner(session: CloudSync.Session) = Owner("cloud:${session.baseUrl.trimEnd('/')}\n${requireNotNull(session.accountId).also { require(it.isNotBlank()) }}", true)

        @Synchronized fun currentOwner(context: Context): Owner {
            // Even an expired token belongs to the same account, so offline work never falls into a new guest space.
            val identity = CloudSync.savedStudyIdentity(context)
            val confirmed = identity?.accountId
            if (identity != null && confirmed != null) return Owner("cloud:${identity.baseUrl.trimEnd('/')}\n$confirmed",true)
            val prefs = context.getSharedPreferences("study_install", Context.MODE_PRIVATE)
            val id = prefs.getString("id", null) ?: UUID.randomUUID().toString().also {
                check(prefs.edit().putString("id", it).commit())
            }
            // Unverified pre-M1 sessions are saved in the explicit local space, not a new account.
            // They remain visible on logout and won't be uploaded when /me later resolves the account.
            return Owner("local:$id",false)
        }
    }

    private inline fun <T> transaction(block: () -> T): T {
        sql.beginTransaction()
        try {
            val result = block()
            sql.setTransactionSuccessful()
            return result
        } finally { sql.endTransaction() }
    }

    /** One atomic SQLite commit of the immutable completed result and its durable outbox. */
    fun complete(owner: Owner, gid: String, payload: JSONObject) = transaction { completeInTx(owner,gid,payload) }

    private fun completeInTx(owner:Owner,gid:String,payload:JSONObject) {
        require(StudyContract.isGid(gid) && StudyContract.validPayload(payload) && !payload.has("deletedAt"))
        val old = row(owner, gid)
        if (old != null) {
            check(!old.deleted && StudyContract.equivalent(old.payload, payload)) { "同一场次内容冲突" }
        } else {
            put(owner, gid, payload, 0, payload.getLong("finishedAt"), false, if (owner.cloud) "pending" else "local-only")
            if (owner.cloud) enqueue(owner, gid, payload, 0)
        }
    }

    fun legacyClaimOwner(sourceKey:String):String?=sql.rawQuery("SELECT owner FROM study_legacy_imports WHERE source_key=?",arrayOf(sourceKey))
        .use{ if(it.moveToFirst())it.getString(0) else null }

    /** Record the installation-specific source mapping and result together. Repeat/interrupted imports never duplicate a session. */
    fun claimLegacy(owner:Owner,sourceKey:String,gid:String,payload:JSONObject):Boolean=transaction {
        if(legacyClaimOwner(sourceKey)!=null)return@transaction false
        completeInTx(owner,gid,payload)
        sql.insertOrThrow("study_legacy_imports",null,ContentValues().apply{
            put("source_key",sourceKey);put("owner",owner.key);put("gid",gid)
        })
        true
    }
    fun requestDelete(owner: Owner, gid: String, now: Long): Boolean = transaction {
        val old = row(owner, gid) ?: return@transaction false
        if (old.deleted) return@transaction false
        // A cloud creation must be acknowledged before the delete can name its confirmed revision.
        if (owner.cloud && (old.rev <= 0 || old.state != "synced")) return@transaction false
        val tomb = JSONObject().put("schemaVersion", 1).put("deletedAt", now)
        put(owner, gid, tomb, old.rev, now, true, if (owner.cloud) "pending" else "local-only")
        if (owner.cloud) enqueue(owner, gid, tomb, old.rev)
        true
    }

    private fun enqueue(owner: Owner, gid: String, payload: JSONObject, rev: Int) {
        sql.insertOrThrow("study_outbox", null, ContentValues().apply {
            put("owner", owner.key); put("gid", gid); put("payload", payload.toString()); put("base_rev", rev)
        })
    }

    private fun put(owner: Owner, gid: String, payload: JSONObject, rev: Int, updatedAt: Long, deleted: Boolean, state: String) {
        sql.insertWithOnConflict("study_sessions", null, ContentValues().apply {
            put("owner", owner.key); put("gid", gid); put("payload", payload.toString()); put("rev", rev)
            put("updated_at", updatedAt); put("deleted", if (deleted) 1 else 0); put("state", state)
        }, SQLiteDatabase.CONFLICT_REPLACE).also { check(it != -1L) }
    }

    fun row(owner: Owner, gid: String): Row? = sql.rawQuery(
        "SELECT gid,payload,rev,state,deleted FROM study_sessions WHERE owner=? AND gid=?", arrayOf(owner.key,gid)
    ).use { c -> if (c.moveToFirst()) Row(c.getString(0),JSONObject(c.getString(1)),c.getInt(2),c.getString(3),c.getInt(4)!=0) else null }

    fun rows(owner: Owner): List<Row> = sql.rawQuery(
        "SELECT gid,payload,rev,state,deleted FROM study_sessions WHERE owner=? AND deleted=0 ORDER BY updated_at,gid",
        arrayOf(owner.key)
    ).use { c -> buildList { while(c.moveToNext()) add(Row(c.getString(0),JSONObject(c.getString(1)),c.getInt(2),c.getString(3),false)) } }

    fun pendingCount(owner: Owner): Int = sql.rawQuery(
        "SELECT COUNT(*) FROM study_outbox WHERE owner=?",arrayOf(owner.key)
    ).use { it.moveToFirst(); it.getInt(0) }

    fun retryableCount(owner: Owner): Int = sql.rawQuery(
        "SELECT COUNT(*) FROM study_outbox WHERE owner=? AND state='pending'",arrayOf(owner.key)
    ).use { it.moveToFirst(); it.getInt(0) }

    /** SQLite prefilters the broad time window; caller evaluates the original historical zone timeline exactly.
     * Legacy SQLite builds without JSON1 fall back to the existing full query (not a time approximation). */
    fun rowsInFinishedRange(owner:Owner,min:Long,max:Long,fresh:Boolean):List<Row> = try {
        sql.rawQuery("""SELECT gid,payload,rev,state,deleted FROM study_sessions
            WHERE owner=? AND deleted=0 AND (CAST(? AS INTEGER)=0 OR state<>'synced')
            AND CAST(json_extract(payload,'$.finishedAt') AS INTEGER)>=CAST(? AS INTEGER)
            AND CAST(json_extract(payload,'$.finishedAt') AS INTEGER)<CAST(? AS INTEGER)
            ORDER BY updated_at,gid""",arrayOf(owner.key,if(fresh)"1"else"0",min.toString(),max.toString()))
            .use{c->buildList{while(c.moveToNext())add(Row(c.getString(0),JSONObject(c.getString(1)),c.getInt(2),c.getString(3),false))}}
    } catch(_:android.database.sqlite.SQLiteException) {
        rows(owner).filter{(!fresh||it.state!="synced")&&it.payload.getLong("finishedAt") in min until max}
    }
    fun cursor(owner: Owner): Long = sql.rawQuery("SELECT cursor FROM study_cursors WHERE owner=?",arrayOf(owner.key))
        .use { if(it.moveToFirst()) it.getLong(0) else 0L }

    /** Preserve all already-issued batches exactly. New replay batches wait for an acknowledged root
     * and explicit server capability; ordinary sessions and tombstones remain independently retryable. */
    fun nextBatch(owner: Owner, allowReplay:Boolean=true): Batch? = transaction {
        require(owner.cloud)
        data class Pending(val gid:String,val payload:JSONObject,val rev:Int,val batch:String)
        fun Pending.replay()=payload.optString("mode")=="replay" && !payload.has("deletedAt")
        val pending=sql.rawQuery("SELECT gid,payload,base_rev,batch_id FROM study_outbox WHERE owner=? AND state='pending' ORDER BY gid",
            arrayOf(owner.key)).use { c -> buildList {
                while(c.moveToNext())add(Pending(c.getString(0),JSONObject(c.getString(1)),c.getInt(2),c.getString(3)))
            }}
        val existing=pending.filter{it.batch.isNotEmpty()}.groupBy{it.batch}.entries.sortedBy{it.key}.firstOrNull{
            allowReplay || it.value.none{p->p.replay()}
        }
        val batchId=existing?.key?:UUID.randomUUID().toString()
        val selected=existing?.value?:run {
            val eligible=ArrayList<Pending>()
            var replayBatch:Boolean?=null
            for(p in pending) {
                if(p.batch.isNotBlank())continue
                val replay=p.replay()
                if(replay&&!allowReplay)continue
                if(replay) {
                    val source=row(owner,p.payload.optString("sourceGid"))
                    if(source==null || source.deleted || source.state in setOf("rejected","conflict")) {
                        val reason=if(source?.deleted==true)"SOURCE_DELETED" else if(source==null)"SOURCE_MISSING" else "SOURCE_UNCONFIRMED"
                        sql.execSQL("UPDATE study_outbox SET state='rejected',error_code=? WHERE owner=? AND gid=?",arrayOf(reason,owner.key,p.gid))
                        sql.execSQL("UPDATE study_sessions SET state='rejected' WHERE owner=? AND gid=?",arrayOf(owner.key,p.gid))
                        continue
                    }
                    if(source.rev<=0 || source.state!="synced")continue
                }
                if(replayBatch!=null && replayBatch!=replay)continue
                replayBatch=replay
                eligible.add(p)
                if(eligible.size==20)break
            }
            for(p in eligible)sql.execSQL("UPDATE study_outbox SET batch_id=? WHERE owner=? AND gid=?",arrayOf(batchId,owner.key,p.gid))
            eligible
        }
        if(selected.isEmpty())return@transaction null
        val items=JSONArray().apply {
            for(p in selected)put(JSONObject().put("entity",StudyContract.ENTITY)
                .put("gid",p.gid).put("op","upsert").put("baseRev",p.rev).put("payload",p.payload))
        }
        Batch(batchId,items)
    }
    /** Permanent HTTP rejection: retain exact original batch id/payload for diagnostics, stop retries. */
    fun rejectBatch(owner: Owner, batch: Batch, error: String) = transaction {
        sql.execSQL("UPDATE study_outbox SET state='rejected',error_code=? WHERE owner=? AND batch_id=?",
            arrayOf(error.take(80),owner.key,batch.key))
        sql.execSQL("""UPDATE study_sessions SET state='rejected' WHERE owner=? AND gid IN
            (SELECT gid FROM study_outbox WHERE owner=? AND batch_id=?)""",arrayOf(owner.key,owner.key,batch.key))
    }

    fun issueDetails(owner: Owner): List<String> = sql.rawQuery(
        "SELECT gid,state,error_code FROM study_outbox WHERE owner=? AND state<>'pending' ORDER BY gid LIMIT 10",
        arrayOf(owner.key)).use { c -> buildList {
        while(c.moveToNext()) add(c.getString(0).take(8)+": "+c.getString(1)+" "+c.getString(2).filter { it.isLetterOrDigit() || it=='_' || it=='-' }.take(80))
    } }

    fun acknowledge(owner: Owner, batch: Batch, results: List<CloudSync.PushOutcome>) = transaction {
        // Malformed/partial responses must preserve the complete original batch for replay.
        require(results.size == batch.items.length() && results.map { it.index }.toSet() == (0 until batch.items.length()).toSet())
        for (outcome in results) {
            val gid = batch.items.getJSONObject(outcome.index).getString("gid")
            require(outcome.status in setOf("applied","merged","conflict","rejected"))
            val old = row(owner,gid) ?: error("Study outbox lost")
            if(outcome.status in setOf("applied","merged")) {
                require(outcome.rev > 0)
                sql.execSQL("UPDATE study_sessions SET rev=?,state='synced' WHERE owner=? AND gid=?",arrayOf(outcome.rev,owner.key,gid))
                check(sql.delete("study_outbox","owner=? AND gid=? AND batch_id=?",arrayOf(owner.key,gid,batch.key))==1)
            } else {
                val state = if(outcome.status=="conflict") "conflict" else "rejected"
                // Keep immutable original payload for user recovery; do not log server/user content.
                val code = outcome.error?.optString("code")?.take(80).orEmpty()
                sql.execSQL("UPDATE study_outbox SET state=?,error_code=? WHERE owner=? AND gid=? AND batch_id=?",
                    arrayOf(state,code,owner.key,gid,batch.key))
                sql.execSQL("UPDATE study_sessions SET state=? WHERE owner=? AND gid=?",arrayOf(state,owner.key,gid))
                // A confirmed server tombstone takes precedence over an offline stale creation.
                val remote = outcome.serverPayload
                if (remote != null && remote.has("deletedAt") && StudyContract.validPayload(remote) && outcome.serverRev > old.rev) {
                    put(owner,gid,remote,outcome.serverRev,remote.getLong("deletedAt"),true,state)
                }
            }
        }
    }

    /** An entire validated page and its cursor are committed together, including retained tombstones. */
    fun applyPage(owner: Owner, from: Long, page: CloudSync.ChangesPage) = transaction {
        require(cursor(owner) == from && page.nextCursor >= from)
        require(!page.hasMore || page.nextCursor > from)
        var seq = from
        for(change in page.changes) {
            require(change.seq > seq && change.seq <= page.nextCursor && change.entity == StudyContract.ENTITY &&
                StudyContract.isGid(change.gid) && change.rev > 0 && change.op == "upsert")
            seq = change.seq
            val payload = requireNotNull(change.payload)
            require(StudyContract.validPayload(payload))
            val old = row(owner, change.gid)
            val deleted = payload.has("deletedAt")
            if(old != null && old.rev >= change.rev) continue
            if(old?.deleted == true && !deleted) continue
            if(old != null && old.state in setOf("pending","conflict","rejected")) {
                if(deleted) {
                    sql.execSQL("UPDATE study_outbox SET state='conflict',error_code='REMOTE_DELETED',batch_id='' WHERE owner=? AND gid=?",
                        arrayOf(owner.key,change.gid))
                    put(owner,change.gid,payload,change.rev,change.updatedAt,true,"conflict")
                } else if (!StudyContract.equivalent(old.payload,payload)) {
                    // Preserve local conflicting draft/outbox; never silently replace immutable content.
                    sql.execSQL("UPDATE study_outbox SET state='conflict',error_code='CONTENT_CONFLICT',batch_id='' WHERE owner=? AND gid=?",
                        arrayOf(owner.key,change.gid))
                    sql.execSQL("UPDATE study_sessions SET state='conflict' WHERE owner=? AND gid=?",arrayOf(owner.key,change.gid))
                }
                continue
            }
            put(owner,change.gid,payload,change.rev,change.updatedAt,deleted,"synced")
        }
        require(page.nextCursor == seq)
        sql.insertWithOnConflict("study_cursors",null,ContentValues().apply {
            put("owner",owner.key); put("cursor",page.nextCursor)
        },SQLiteDatabase.CONFLICT_REPLACE).also { check(it != -1L) }
    }
}
