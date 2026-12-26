package com.lytree.qbank.ui.paper

import android.app.Dialog
import android.content.Context
import android.widget.Toast
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.*
import com.lytree.qbank.engine.*
import kotlinx.coroutines.*
import org.json.JSONObject

/** Existing native entrypoints adapt authorized server DTOs; missing history never guessed. */
internal object StudyExportHost {
    suspend fun capability(context:Context):Boolean {
        val session=CloudSync.load(context)?:return false
        if(session.accountId==null)return false
        return runCatching {
            val enabled=CloudSync.syncStatus(session,0).optJSONObject("studyFeatures")?.optBoolean("studyExports")==true
            CloudSync.load(context)==session&&enabled
        }.getOrDefault(false)
    }
    fun openRecord(context:Context,scope:CoroutineScope,recordGid:String){
        open(context,scope,"report:$recordGid"){session,_->decodeRecord(CloudSync.studyExportRecord(session,recordGid),null)}
    }
    fun openWrong(context:Context,scope:CoroutineScope,questionIds:List<Long>){
        open(context,scope,"wrong-book"){session,owner->
            val db=QBankDb.get(context)
            // Ordinary records are a legacy shared cache. Never read its owner-bound rows if the bound account differs.
            require(db.syncState("recordSyncOwner")=="${session.baseUrl}\n${session.identifier}")
            if(questionIds.isEmpty())return@open emptyList()
            val wanted=questionIds.toSet()
            val questionGids=wanted.mapNotNull{db.gidOf("question",it)}.toSet()
            val ids=wanted.toList().take(500)
            val placeholders=ids.joinToString(","){"?"}
            val records=db.readableDatabase.rawQuery(
                "SELECT DISTINCT r.gid,r.submitted_at FROM active_records r JOIN record_answers a ON a.record_id=r.id WHERE r.status='done' AND r.gid<>'' AND a.question_id IN ($placeholders) ORDER BY r.submitted_at DESC LIMIT 1000",
                ids.map(Long::toString).toTypedArray()).use{c->buildList{while(c.moveToNext())add(c.getString(0))}}
            val rows=ArrayList<StudyExportCandidate>()
            for(gid in records){
                check(StudyStore.currentOwner(context)==owner)
                rows+=decodeRecord(CloudSync.studyExportRecord(session,gid),questionGids)
                if(rows.size>=1000)break
            }
            rows.take(1000)
        }
    }
    fun openGroup(context:Context,scope:CoroutineScope,group:ContrastGroupSnapshot) {
        open(context,scope,"fold:${group.source}:${group.groupGid}"){_,owner->
            val current=ContrastStore(QBankDb.get(context).readableDatabase).catalog(owner)?.groups?.singleOrNull{
                it.groupGid==group.groupGid&&it.source==group.source&&it.contentRev==group.contentRev&&it.contentHash==group.contentHash
            }?:error("词组已经更新，请重新选择")
            current.members.filter{current.memberProofs.containsKey(it.wordId)}.map{m->
                val ref=StudyFoldRef(current.source,current.groupGid,current.contentRev,current.contentHash,m.wordId)
                StudyExportCandidate(ref.key,m.word,null,word=ref)
            }
        }
    }
    internal fun decodeRecord(record:JSONObject,wrongQuestionGids:Set<String>?):List<StudyExportCandidate>{
        if(record.optString("status")!="done")return emptyList()
        val gid=record.getString("gid");val rev=record.getInt("rev")
        val arr=record.getJSONArray("answers")
        return (0 until arr.length()).mapNotNull{idx->
            val row=arr.getJSONObject(idx)
            val q=row.getString("questionGid");val position=row.getInt("position")
            if(wrongQuestionGids!=null&&(q !in wrongQuestionGids||row.optBoolean("correct")||row.optBoolean("pending")||row.optBoolean("pendingReview")||row.optString("userAnswer").isBlank()))return@mapNotNull null
            val key=StudyExportCandidate.occurrence(gid,position)
            val historical=if(row.optInt("snapshotVersion")==1&&!row.isNull("snapshotSourceQuestionRev"))runCatching{
                StudyHistoricalRef(gid,rev,position,q,row.getInt("snapshotSourceQuestionRev"),row.getString("snapshotFingerprint"))
            }.getOrNull()else null
            val fallback=if(row.optInt("snapshotVersion")==0&&!row.isNull("currentQuestionRev"))runCatching{
                StudyHistoricalRef(gid,rev,position,q,row.getInt("currentQuestionRev"),row.getString("currentQuestionFingerprint"),true)
            }.getOrNull()else null
            StudyExportCandidate(key,"${record.optString("name")} · ${position+1}. "+row.optString("stem").ifBlank{"缺少原题快照"}.take(200),historical,fallback)
        }.distinctBy{it.key}
    }

    private fun open(context:Context,scope:CoroutineScope,draftId:String,load:suspend(CloudSync.Session,StudyStore.Owner)->List<StudyExportCandidate>){
        val session=CloudSync.load(context)?:return
        if(session.accountId==null)return
        val owner=StudyStore.cloudOwner(session)
        scope.launch {
            val rows=try{
                withContext(Dispatchers.IO){
                    check(capability(context))
                    load(session,owner)
                }
            }catch(e:CancellationException){throw e}catch(e:Exception){
                Toast.makeText(context,"无法读取中心有效选材，请先确认同步与版本。",Toast.LENGTH_LONG).show();return@launch
            }
            if(StudyStore.currentOwner(context)!=owner||CloudSync.load(context)!=session)return@launch
            if(rows.isEmpty()){Toast.makeText(context,"暂无已同步的可选记录",Toast.LENGTH_SHORT).show();return@launch}
            val dialog=Dialog(context,android.R.style.Theme_Material_Light_NoActionBar)
            val epoch={StudyStore.currentOwner(context).takeIf{it==owner&&CloudSync.load(context)==session}?.key}
            val controller=StudyExportController(owner.key,draftId,rows,StudyExportPreferences(context),StudyExportHttpTransport(context,session,owner,epoch),epoch)
            val view=StudyExportView(context,controller,scope){dialog.dismiss()}
            dialog.setContentView(view)
            dialog.show()
            dialog.window?.setLayout(-1,-1)
        }
    }
}