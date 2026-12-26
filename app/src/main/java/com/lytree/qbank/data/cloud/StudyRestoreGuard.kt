package com.lytree.qbank.data.cloud

import com.lytree.qbank.data.db.*
import com.lytree.qbank.ui.study.PlanState
import org.json.JSONObject

/** Detect restore/rollback before sending pending batches. Never truncate cursor or rebase an outbox. */
internal object StudyRestoreGuard {
    const val MESSAGE="中心学习空间可能已恢复或回滚，已暂停学习同步；本机记录、草稿和待发批次已保留，请先核对。"
    class Paused:IllegalStateException(MESSAGE)
    data class Decision(val generation:String?,val blocked:Boolean)
    fun assess(old:String?,blocked:Boolean,status:JSONObject,cursors:Map<String,Long>):Decision {
        if(blocked)return Decision(old,true)
        val features=status.optJSONObject("studyFeatures")?:return Decision(old,false)
        val generation=features.optString("restoreGeneration").takeIf{it.isNotBlank()}
        val heads=features.optJSONObject("entityHeads")
        val ahead=heads!=null&&cursors.any{(type,cursor)->
            heads.optString(type).toLongOrNull()?.let{it<cursor}==true
        }
        return Decision(old?:generation,ahead||(old!=null&&generation!=null&&old!=generation))
    }
    @Synchronized fun verify(db:QBankDb,owner:StudyStore.Owner,status:JSONObject) {
        if(!owner.cloud)return
        val key=owner.key
        val sql=db.readableDatabase
        val pace=PaceStore(sql)
        val cursors=mapOf(
            "calc_session" to StudyStore(sql).cursor(owner),
            "study_plan" to PlanState(db.syncState("study_plan:$key")).cursor,
            "pace_profile" to pace.cursor(key,"pace_profile"),
            "pace_result" to pace.cursor(key,"pace_result"),
            "contrast_session" to ContrastStore(sql).cursor(owner))
        val previous=db.syncState("study_generation:$key")
        val decision=assess(previous,blocked(db,owner),status,cursors)
        if(decision.blocked){db.setSyncState("study_restore_pause:$key","true");throw Paused()}
        if(previous==null&&decision.generation!=null)db.setSyncState("study_generation:$key",decision.generation)
    }
    @Synchronized fun page(db:QBankDb,owner:StudyStore.Owner,from:Long,page:CloudSync.ChangesPage) {
        val key=owner.key
        val generation=db.syncState("study_generation:$key")
        if(blocked(db,owner)||page.resetRequired||page.cursorAhead||page.headCursor?.let{it<from}==true||
            (generation!=null&&page.restoreGeneration!=null&&page.restoreGeneration!=generation)){
            db.setSyncState("study_restore_pause:$key","true");throw Paused()
        }
        if(generation==null&&page.restoreGeneration!=null)db.setSyncState("study_generation:$key",page.restoreGeneration)
    }
    fun blocked(db:QBankDb,owner:StudyStore.Owner)=db.syncState("study_restore_pause:"+owner.key)=="true"
}