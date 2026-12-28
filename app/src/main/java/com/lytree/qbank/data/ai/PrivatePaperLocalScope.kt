package com.lytree.qbank.data.ai

import android.content.Context
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.QuestionType
import org.json.JSONObject

/** Resolve only an existing, locally pinned owner/record. No network, no content creation. */
internal object PrivatePaperLocalScope {
    data class Value(val owner:String,val record:String,val question:String,val localRecord:Long,val localQuestion:Long)
    fun resolve(context:Context,recordId:Long,questionId:Long,allowObjective:Boolean=false):Value {
        val identity=CloudSync.savedStudyIdentity(context)?:error("请恢复原账号以核对本机私有待发原稿")
        val account=identity.accountId?.takeIf{it.isNotBlank()}?:error("中心账号未核实")
        val db=QBankDb.get(context)
        require(db.syncState("recordSyncOwner")==identity.baseUrl+"\n"+identity.identifier){"本机答卷归属其他中心或账号"}
        val record=db.recordById(recordId)?:error("答卷不存在")
        val h=db.sessionHeader(recordId)?:error("缺少纸质练习会话")
        require(record.isOngoing&&record.scope=="private-paper"&&h.sessionMode=="practice"&&h.preset=="paper_practice"&&
            JSONObject(h.settingsJson).opt("timingEnabled")==false&&JSONObject(h.selectionJson).optBoolean("privatePaper")){"非进行中的不限时纸质练习"}
        val q=db.sessionQuestions(recordId).firstOrNull{it.id==questionId&&(it.type==QuestionType.SUBJECTIVE||allowObjective&&it.type in setOf(QuestionType.SINGLE,QuestionType.MULTI,QuestionType.TRUE_FALSE))}?:error("原始题目未绑定")
        val qgid=db.gidOf("question",q.id)?.takeIf{it.isNotBlank()}?:error("题目未绑定")
        val rgid=db.gidOf("record",recordId)?.takeIf{it.isNotBlank()}?:error("记录未绑定")
        return Value(identity.baseUrl+"\n"+account,rgid,qgid,recordId,questionId)
    }
}
