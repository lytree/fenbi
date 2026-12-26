package com.lytree.qbank.data.cloud

import android.content.Context
import com.lytree.qbank.data.db.*

/** Shared learning business-write gate. Local completion and protective export remain available. */
internal object StudyWriteGate {
    fun local(context:Context,session:CloudSync.Session){
        check(CloudSync.load(context)==session){"登录已变化"}
        val db=QBankDb.get(context)
        if(session.accountId!=null){
            if(StudyRestoreGuard.blocked(db,StudyStore.cloudOwner(session)))throw StudyRestoreGuard.Paused()
        }else{
            // An unidentified old client may use legacy ordinary sync only if this server has no prior witnessed generation.
            val prefix="study_generation:cloud:${session.baseUrl.trimEnd('/')}\n"
            val seen=db.readableDatabase.rawQuery("SELECT 1 FROM sync_state WHERE substr(key,1,?)=? LIMIT 1",arrayOf(prefix.length.toString(),prefix)).use{it.moveToFirst()}
            if(seen)throw StudyRestoreGuard.Paused()
        }
    }
    suspend fun verify(context:Context,session:CloudSync.Session){
        local(context,session)
        if(session.accountId!=null){
            val status=CloudSync.syncStatus(session,0)
            local(context,session)
            StudyRestoreGuard.verify(QBankDb.get(context),StudyStore.cloudOwner(session),status)
        }
    }
}