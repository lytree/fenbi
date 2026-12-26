package com.lytree.qbank.ui.study

import com.lytree.qbank.data.db.QBankDb
import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneOffset
import kotlin.math.ceil

/** Each source key contributes exactly once. Tombstones take precedence over cached remote snapshots. */
internal object PlanCounts {
    data class Contribution(val gid:String,val task:String,val count:Int)
    data class Totals(val exam:Int,val redo:Int,val calc:Int=0,val contrast:Int=0)
    fun combine(confirmed:List<Contribution>,local:List<Contribution>,deleted:Set<String>):Totals {
        val seen=HashSet<String>()
        var exam=0
        var redo=0
        var calc=0
        var contrast=0
        for(c in confirmed+local) {
            if(c.gid in deleted || !seen.add(c.gid))continue
            if(c.task=="redo")redo+=c.count else if(c.task=="exam")exam+=c.count else if(c.task=="calc")calc+=c.count else if(c.task=="contrast")contrast+=c.count
        }
        return Totals(exam,redo,calc,contrast)
    }
    fun task(preset:String,source:String)=if(preset=="wrong_redo" || (preset.isBlank() && source=="record_wrong"))"redo" else "exam"
    fun estimate(seconds:List<Int>,count:Int):Int? {
        val sample=seconds.filter { it>0 }.take(20).sorted()
        if(sample.size<5 || count<=0)return null
        return ceil((sample[sample.size/2]+sample[(sample.size-1)/2]).toDouble()*count/120).toInt()
    }

    data class Local(val rows:List<Contribution>,val deleted:Set<String>,val provisional:Boolean)

    fun query(db:QBankDb,day:LocalDate,timeline:JSONObject?,fresh:Boolean):Local {
        val min=day.minusDays(2).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        val max=day.plusDays(3).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        // Query exact answered positions, including ungraded answers. Rating changes don't change count.
        val sql=db.readableDatabase
        val rows=sql.rawQuery("""SELECT r.id,r.gid,r.preset,r.source_type,r.submitted_at,
            (SELECT COUNT(*) FROM record_answers a WHERE a.record_id=r.id AND IFNULL(TRIM(a.user_answer),'')<>''),
            EXISTS(SELECT 1 FROM change_log c WHERE c.local_id=r.id AND c.pushed=0 AND c.entity IN ('record','record_answer','record_item')),
            IFNULL((SELECT value FROM sync_state s WHERE s.key='rev:record:'||r.gid),'0')
            FROM active_records r WHERE r.status='done' AND r.submitted_at>=? AND r.submitted_at<?""",arrayOf(min.toString(),max.toString())).use { c ->
            buildList {
                while(c.moveToNext()) {
                    if(PlanState.dateAt(timeline,c.getLong(4))!=day)continue
                    // A fresh server snapshot is authoritative for already-confirmed records.
                    if(fresh && c.getInt(6)==0 && c.getString(7).toIntOrNull()?.let { it>0 }==true)continue
                    val gid=c.getString(1).orEmpty().ifBlank { "local:${c.getLong(0)}" }
                    add(Contribution(gid,task(c.getString(2).orEmpty(),c.getString(3).orEmpty()),c.getInt(5)))
                }
            }
        }
        val deleted=sql.rawQuery("SELECT record_gid FROM record_tombstones UNION SELECT gid FROM records WHERE deleted_at>0 AND gid<>''",null).use { c->
            buildSet { while(c.moveToNext())add(c.getString(0)) }
        }
        return Local(rows,deleted,!fresh || rows.isNotEmpty())
    }

    fun calcLocal(db:QBankDb,owner:com.lytree.qbank.data.db.StudyStore.Owner,day:LocalDate,timeline:JSONObject?,fresh:Boolean):Local {
        val min=day.minusDays(2).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        val max=day.plusDays(3).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        val rows=com.lytree.qbank.data.db.StudyStore(db.readableDatabase).rowsInFinishedRange(owner,min,max,fresh).filter {
            PlanState.dateAt(timeline,it.payload.getLong("finishedAt"))==day && !(fresh&&it.state=="synced")
        }.map {
            val items=it.payload.getJSONArray("items")
            Contribution("calc:"+it.gid,"calc",(0 until items.length()).count{n->
                com.lytree.qbank.ui.calculation.CalculationReplay.answered(items.getJSONObject(n))
            })
        }
        val deleted=db.readableDatabase.rawQuery("SELECT gid FROM study_sessions WHERE owner=? AND deleted=1",arrayOf(owner.key)).use{c->
            buildSet {while(c.moveToNext())add("calc:"+c.getString(0))}
        }
        return Local(rows,deleted,!fresh||rows.isNotEmpty())
    }
    fun contrastLocal(db:QBankDb,owner:com.lytree.qbank.data.db.StudyStore.Owner,day:LocalDate,timeline:JSONObject?,fresh:Boolean):Local {
        val min=day.minusDays(2).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        val max=day.plusDays(3).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        val rows=com.lytree.qbank.data.db.ContrastStore(db.readableDatabase).rowsInFinishedRange(owner,min,max,fresh).filter {
            it.state in setOf("pending","synced","local-only") && PlanState.dateAt(timeline,it.payload.getLong("finishedAt"))==day && !(fresh&&it.state=="synced")
        }.map { Contribution("contrast:"+it.gid,"contrast",com.lytree.qbank.engine.ContrastPracticeStatistics.summarize(it.payload).planCount) }
        val deleted=db.readableDatabase.rawQuery("SELECT gid FROM contrast_sessions WHERE owner=? AND deleted=1",arrayOf(owner.key)).use{c->buildSet{while(c.moveToNext())add("contrast:"+c.getString(0))}}
        return Local(rows,deleted,!fresh||rows.isNotEmpty())
    }
    fun recentQuestionSeconds(db:QBankDb,redo:Boolean): List<Int> = db.readableDatabase.rawQuery(
        """SELECT t.seconds FROM record_question_times t JOIN active_records r ON t.record_id=r.id
            JOIN record_answers a ON a.record_id=t.record_id AND a.question_id=t.question_id
            WHERE r.status='done' AND t.seconds>0 AND IFNULL(TRIM(a.user_answer),'')<>''
            AND (CASE WHEN r.preset='wrong_redo' OR (IFNULL(r.preset,'')='' AND r.source_type='record_wrong') THEN 1 ELSE 0 END)=CAST(? AS INTEGER)
            ORDER BY r.submitted_at DESC,t.updated_at DESC,t.question_id LIMIT 20""",arrayOf(if(redo)"1" else "0")
    ).use { c -> buildList { while(c.moveToNext())add(c.getInt(0)) } }
    fun confirmed(summary:JSONObject?):List<Contribution> {
        val array=summary?.optJSONArray("contributions") ?: return emptyList()
        return (0 until array.length()).mapNotNull { i ->
            val row=array.optJSONObject(i) ?: return@mapNotNull null
            val entity=row.optString("entity")
            if(entity !in setOf("record","calc_session","contrast_session"))return@mapNotNull null
            Contribution((when(entity){"calc_session"->"calc:";"contrast_session"->"contrast:";else->""})+row.getString("gid"),row.getString("task"),row.getInt("count"))
        }
    }
}
