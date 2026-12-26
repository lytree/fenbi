package com.lytree.qbank.data.db

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.StudyContract
import com.lytree.qbank.engine.*
import org.json.JSONObject
import java.util.UUID

/** M4 independent owner/entity partition; local checkpoints never enter the network. */
class PaceStore(private val sql:SQLiteDatabase) {
    data class Remote(val gid:String,val rev:Int,val payload:JSONObject)
    data class Draft(val recordId:Long,val checkpoint:PaceExamCheckpoint,val state:String,
        val key:String,val recordGid:String,val payload:JSONObject?,val error:String="")
    companion object {
        fun createSchema(db:SQLiteDatabase) {
            db.execSQL("""CREATE TABLE IF NOT EXISTS pace_drafts(owner TEXT NOT NULL,record_id INTEGER NOT NULL,
                result_gid TEXT NOT NULL, checkpoint TEXT NOT NULL,revision INTEGER NOT NULL,state TEXT NOT NULL DEFAULT 'draft',
                batch_key TEXT NOT NULL DEFAULT '',record_gid TEXT NOT NULL DEFAULT '',payload TEXT,error TEXT NOT NULL DEFAULT '',
                PRIMARY KEY(owner,record_id),UNIQUE(owner,result_gid))""")
            db.execSQL("""CREATE TABLE IF NOT EXISTS pace_entities(owner TEXT NOT NULL,entity TEXT NOT NULL,gid TEXT NOT NULL,
                rev INTEGER NOT NULL,payload TEXT NOT NULL,record_gid TEXT NOT NULL DEFAULT '',deleted INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(owner,entity,gid))""")
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_pace_result_record ON pace_entities(owner,entity,record_gid,deleted)")
            db.execSQL("CREATE TABLE IF NOT EXISTS pace_cursors(owner TEXT NOT NULL,entity TEXT NOT NULL,cursor INTEGER NOT NULL,PRIMARY KEY(owner,entity))")
        }
        const val PROFILE="pace_profile";const val RESULT="pace_result"
        fun reportStatus(remote:Boolean,local:Draft?,tombstone:Boolean):String=when {
            tombstone||local?.error=="PARENT_DELETED"->"父记录已删除 · 控时结果不再同步"
            remote||local?.state=="synced"->"已同步"
            local?.state=="rejected"->"控时同步被拒绝（${local.error.ifBlank{"未知原因"}}）；不会自动重试，请核对原场次"
            local?.error=="PARENT_NOT_READY"->"等待父记录同步 · 将继续重试"
            else->"控时待同步"
        }
        fun supported(cap:JSONObject):Boolean {
            val f=cap.optJSONObject("studyFeatures")?:return false
            return f.optBoolean("paceControl") && f.optBoolean("entityFilter") &&
                listOf(PROFILE,RESULT).all{e->f.optJSONObject("entityVersions")?.optJSONArray(e)?.let{a->(0 until a.length()).any{a.optInt(it)==1}}==true}
        }
        fun profile(raw:JSONObject,gid:String?=null,rev:Int?=null):PaceExamTemplate {
            require(raw.getInt("schemaVersion")==1)
            val parts=raw.getJSONArray("sections")
            return PaceExamTemplate(raw.getString("name"),raw.getInt("warningSec"),(0 until parts.length()).map{i->
                val s=parts.getJSONObject(i);PaceExamSection(s.getString("key"),s.getString("name"),s.getInt("budgetSec"))
            },gid,rev)
        }
    }
    private inline fun <T> tx(block:()->T):T {
        sql.beginTransaction()
        try{val result=block();sql.setTransactionSuccessful();return result}finally{sql.endTransaction()}
    }
    private fun readDraft(c:android.database.Cursor)=Draft(c.getLong(0),PaceExamCheckpointCodec.decode(c.getString(1)),c.getString(2),
        c.getString(3),c.getString(4),c.getString(5)?.let(::JSONObject),c.getString(6))
    fun draft(owner:String,rid:Long):Draft?=sql.rawQuery("SELECT record_id,checkpoint,state,batch_key,record_gid,payload,error FROM pace_drafts WHERE owner=? AND record_id=?",
        arrayOf(owner,rid.toString())).use{if(it.moveToFirst())readDraft(it) else null}
    fun pending(owner:String):List<Draft> = sql.rawQuery("SELECT record_id,checkpoint,state,batch_key,record_gid,payload,error FROM pace_drafts WHERE owner=? AND state IN ('draft','pending')",
        arrayOf(owner)).use{c->buildList{while(c.moveToNext())add(readDraft(c))}}
    fun saveCheckpoint(owner:String,rid:Long,c:PaceExamCheckpoint):Boolean=tx{
        require(rid>0)
        val old=draft(owner,rid)
        if(old!=null) {
            if(old.checkpoint.resultGid!=c.resultGid || old.checkpoint.checkpointRevision>c.checkpointRevision)return@tx false
            if(old.state!="draft")return@tx old.checkpoint.itemTimes==c.itemTimes && old.checkpoint.navigationMs==c.navigationMs
        }
        val fields=ContentValues().apply{put("owner",owner);put("record_id",rid);put("result_gid",c.resultGid)
            put("checkpoint",PaceExamCheckpointCodec.encode(c));put("revision",c.checkpointRevision)}
        sql.insertWithOnConflict("pace_drafts",null,fields,SQLiteDatabase.CONFLICT_REPLACE)!=-1L
    }
    /** A parent acknowledged under a merged gid is named in the immutable payload exactly once. */
    fun prepareResult(owner:String,rid:Long,parentGid:String):Draft? =tx{
        val row=draft(owner,rid)?:return@tx null
        if(row.state !in setOf("draft","pending"))return@tx null
        if(row.state=="pending" && row.key.isNotBlank())return@tx row
        val done=row.checkpoint.copy(finished=true,wasActive=false)
        val payload=PaceExamCheckpointCodec.resultPayload(done,parentGid)
        sql.execSQL("UPDATE pace_drafts SET checkpoint=?,state='pending',batch_key=?,record_gid=?,payload=? WHERE owner=? AND record_id=?",
            arrayOf(PaceExamCheckpointCodec.encode(done),UUID.randomUUID().toString(),parentGid,payload.toString(),owner,rid))
        draft(owner,rid)
    }
    fun outcome(owner:String,row:Draft,result:CloudSync.PushOutcome)=tx{
        require(result.index==0)
        val current=draft(owner,row.recordId)?:return@tx
        if(current.key!=row.key)return@tx
        val code=result.error?.optString("code").orEmpty()
        when{
            result.status=="applied" -> sql.execSQL("UPDATE pace_drafts SET state='synced',error='' WHERE owner=? AND record_id=?",arrayOf(owner,row.recordId))
            code=="PARENT_NOT_READY" -> sql.execSQL("UPDATE pace_drafts SET batch_key='',error=? WHERE owner=? AND record_id=?",arrayOf(code,owner,row.recordId))
            else -> sql.execSQL("UPDATE pace_drafts SET state='rejected',error=? WHERE owner=? AND record_id=?",arrayOf(code.ifBlank{result.status},owner,row.recordId))
        }
    }
    fun parentDeleted(owner:String,recordId:Long) {
        sql.execSQL("UPDATE pace_drafts SET state='rejected',error='PARENT_DELETED' WHERE owner=? AND record_id=?",arrayOf(owner,recordId))
    }
    fun cursor(owner:String,entity:String)=sql.rawQuery("SELECT cursor FROM pace_cursors WHERE owner=? AND entity=?",arrayOf(owner,entity)).use{if(it.moveToFirst())it.getLong(0)else 0L}
    fun applyPage(owner:String,entity:String,from:Long,page:CloudSync.ChangesPage)=tx{
        require(entity in setOf(PROFILE,RESULT) && cursor(owner,entity)==from && page.nextCursor>=from && (!page.hasMore||page.nextCursor>from))
        var seq=from
        for(c in page.changes){
            require(c.entity==entity && c.seq>seq && c.seq<=page.nextCursor && c.op=="upsert" && c.rev>0 && StudyContract.isGid(c.gid))
            val p=requireNotNull(c.payload);require(p.getInt("schemaVersion")==1)
            val deleted=p.has("deletedAt")
            if(!deleted) {
                if(entity==PROFILE)profile(p,c.gid,c.rev) else validateResult(c.gid,p)
            }
            val old=sql.rawQuery("SELECT rev,record_gid FROM pace_entities WHERE owner=? AND entity=? AND gid=?",arrayOf(owner,entity,c.gid))
                .use{if(it.moveToFirst())it.getInt(0) to it.getString(1) else 0 to ""}
            if(c.rev>old.first) {
                sql.insertWithOnConflict("pace_entities",null,ContentValues().apply{put("owner",owner);put("entity",entity);put("gid",c.gid);put("rev",c.rev)
                    put("payload",p.toString());put("record_gid",if(deleted)old.second else p.optString("recordGid"));put("deleted",if(deleted)1 else 0)},SQLiteDatabase.CONFLICT_REPLACE).also{check(it!=-1L)}
            }
            seq=c.seq
        }
        require(seq==page.nextCursor)
        sql.insertWithOnConflict("pace_cursors",null,ContentValues().apply{put("owner",owner);put("entity",entity);put("cursor",seq)},SQLiteDatabase.CONFLICT_REPLACE).also{check(it!=-1L)}
    }
    private fun validateResult(gid:String,p:JSONObject) {
        require(StudyContract.isGid(gid))
        profile(p.getJSONObject("profileSnapshot"))
        val parentGid=p.getString("recordGid")
        require(parentGid.isNotBlank())
        // Remote historical results may legitimately contain null timing fields.
        // The report contract validates their position set and known-time lower bound without inventing data.
        requireNotNull(PaceExamReportRules.build(p,PaceReportParent(parentGid,answers=emptyList())))
    }
    fun profiles(owner:String):List<PaceExamTemplate> = sql.rawQuery("SELECT gid,rev,payload FROM pace_entities WHERE owner=? AND entity=? AND deleted=0 ORDER BY gid",arrayOf(owner,PROFILE))
        .use{c->buildList{while(c.moveToNext())add(profile(JSONObject(c.getString(2)),c.getString(0),c.getInt(1)))}}
    fun resultDeleted(owner:String,recordGid:String):Boolean=sql.rawQuery(
        "SELECT 1 FROM pace_entities WHERE owner=? AND entity=? AND record_gid=? AND deleted=1 LIMIT 1",arrayOf(owner,RESULT,recordGid)
    ).use{it.moveToFirst()}
    fun result(owner:String,recordGid:String):JSONObject?=sql.rawQuery("SELECT payload FROM pace_entities WHERE owner=? AND entity=? AND record_gid=? AND deleted=0 ORDER BY rev DESC LIMIT 1",
        arrayOf(owner,RESULT,recordGid)).use{if(it.moveToFirst())JSONObject(it.getString(0))else null}
}
