package com.lytree.qbank.data.ai

import android.content.Context
import android.graphics.Bitmap
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.EssayLearningClient
import com.lytree.qbank.data.cloud.StudyWriteGate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/** Managed essay only: no generic draft/fallback or automatic image sending. */
class EssayPrivatePageClient(private val context:Context) {
    data class Target(val session:CloudSync.Session,val owner:String,val record:String,val question:EssayLearningClient.Question,
                      val attempt:EssayLearningClient.Attempt,val manifest:PrivateAnswerPagesClient.Manifest,
                      val cap:PrivatePaperPracticeClient.Capability) {
        fun canWrite()=attempt.canEdit()&&manifest.frozenAt==0L&&manifest.frozenAnswerRev==0
    }
    companion object {
        fun owner(base:String,account:String)=base+"\n"+account+"\nessay-managed-v1"
        fun accepted(m:PrivateAnswerPagesClient.Manifest,p:PrivatePageOutbox.Pending)=m.pages.any{
            it.id==p.id&&it.order==p.order&&it.sha256==p.hash&&it.mime==p.mime&&it.bytes==p.bytes
        }
    }
    private val essay=EssayLearningClient(context)
    private val outbox=PrivatePageOutbox(context)
    private fun encode(s:String)=URLEncoder.encode(s,"UTF-8").replace("+","%20")
    suspend fun target(session:CloudSync.Session,record:String,question:String):Target=withContext(Dispatchers.IO){
        require(CloudSync.load(context)==session&&!session.accountId.isNullOrBlank()){"申论原稿账号已变化"}
        val snapshot=essay.snapshot(session,record)
        val q=snapshot.questions.singleOrNull{it.gid==question}?:error("非本次专用尝试的题目")
        val cap=PrivatePaperPracticeClient(context).capability(session)
        val manifest=PrivateAnswerPagesClient(context).manifest(record,question)?:error("中心未确认本题原稿目录")
        require(CloudSync.load(context)==session&&manifest.session==session&&EssayPageEditPlan.valid(manifest)){"中心原稿目录无效或账号已变化"}
        Target(session,owner(session.baseUrl,session.accountId!!),record,q,snapshot.attempt,manifest,cap)
    }
    /** Reconcile even after T; removal only on an authenticated exact receipt. Never replay merely because online. */
    suspend fun reconcile(target:Target,pending:PrivatePageOutbox.Pending):Boolean=withContext(Dispatchers.IO){
        require(CloudSync.load(context)==target.session)
        if(!accepted(target.manifest,pending))return@withContext false
        require(outbox.load(target.owner,target.record,target.question.gid,pending.id).page==pending)
        outbox.remove(target.owner,target.record,target.question.gid,pending.id);true
    }
    suspend fun send(old:Target,pending:PrivatePageOutbox.Pending):Target=withContext(Dispatchers.IO){
        val cur=target(old.session,old.record,old.question.gid)
        require(cur.owner==old.owner&&cur.question.position==old.question.position)
        if(reconcile(cur,pending))return@withContext cur
        val e=outbox.load(cur.owner,cur.record,cur.question.gid,pending.id);require(e.page==pending)
        StudyWriteGate.verify(context,cur.session)
        require(cur.canWrite()&&cur.manifest.revision==pending.baseRev&&pending.expected<=cur.cap.pages&&pending.bytes<=cur.cap.pageBytes){"截止、版本或原稿目录已变化；保留未收原稿，不自动重发"}
        val route="/v1/records/"+encode(cur.record)+"/questions/"+encode(cur.question.gid)+"/private-pages/"+encode(pending.id)+
            "?baseRev="+pending.baseRev+"&order="+pending.order+"&expectedPages="+pending.expected
        var failure:Exception?=null
        try{
            require(CloudSync.load(context)==cur.session&&cur.canWrite()){"中心截止或账号已变更"}
            val conn=(URL(cur.session.baseUrl+route).openConnection() as HttpURLConnection).apply{
                requestMethod="PUT";instanceFollowRedirects=false;useCaches=false;connectTimeout=10000;readTimeout=20000;doOutput=true
                setRequestProperty("Authorization","Bearer "+cur.session.token);setRequestProperty("Cache-Control","no-store")
                setRequestProperty("Content-Type",pending.mime);setFixedLengthStreamingMode(e.image.size)
            }
            try{conn.outputStream.use{it.write(e.image)};if(conn.responseCode !in 200..299)throw AiHttpError(conn.responseCode,"中心未确认原稿收件")}
            finally{conn.disconnect()}
        }catch(x:CancellationException){throw x}catch(x:Exception){failure=x}
        val receipt=target(cur.session,cur.record,cur.question.gid)
        require(reconcile(receipt,pending)){failure?.message?:"中心未返回精确收件；本机原稿保留"}
        receipt
    }
    /** Explicit CAS edit; reject stale confirmation and any local pending bytes/ticket.
     * Never send an edit twice: on an uncertain connection only GET the manifest and match the full expected result.
     */
    suspend fun reorder(old:Target,placements:List<Pair<String,Int>>,expected:Int):Target{
        val plan=EssayPageEditPlan.order(old.manifest,placements,expected,old.cap.pages)
        val body=JSONObject().put("baseRev",old.manifest.revision).put("expectedPages",expected)
            .put("pages",JSONArray(placements.map{JSONObject().put("pageId",it.first).put("order",it.second)}))
        return edit(old,plan,"/order","PUT",body.toString().toByteArray(Charsets.UTF_8))
    }
    suspend fun removeReceived(old:Target,page:PrivateAnswerPagesClient.Page):Target=
        edit(old,EssayPageEditPlan.remove(old.manifest,page),"/"+encode(page.id)+"?baseRev="+old.manifest.revision,"DELETE",null)

    private suspend fun edit(old:Target,plan:EssayPageEditPlan.Expected,suffix:String,method:String,body:ByteArray?):Target=withContext(Dispatchers.IO){
        require(old.canWrite()){"中心已截止或原稿已冻结"}
        val cur=target(old.session,old.record,old.question.gid)
        require(cur.owner==old.owner&&cur.question.position==old.question.position&&cur.attempt.revision==old.attempt.revision&&
            cur.canWrite()&&EssayPageEditPlan.same(old.manifest,cur.manifest)&&plan.expected<=cur.cap.pages){"原稿或答卷版本已变化，请刷新后再次确认"}
        fun noLocal()=outbox.pickerTicket(cur.owner,cur.record)==null&&outbox.list(cur.owner,cur.record,cur.question.gid).isEmpty()
        require(noLocal()){"存在本机待发原稿或系统选择，核对后才可编辑中心页"}
        StudyWriteGate.verify(context,cur.session)
        require(CloudSync.load(context)==cur.session&&cur.canWrite()&&noLocal()){"中心截止、账号或本机原稿已变化"}
        val route="/v1/records/"+encode(cur.record)+"/questions/"+encode(cur.question.gid)+"/private-pages"+suffix
        var unknown:IOException?=null
        try{
            val conn=(URL(cur.session.baseUrl+route).openConnection() as HttpURLConnection).apply{
                requestMethod=method;instanceFollowRedirects=false;connectTimeout=10000;readTimeout=20000;useCaches=false
                setRequestProperty("Authorization","Bearer "+cur.session.token);setRequestProperty("Cache-Control","no-store")
                if(body!=null){doOutput=true;setRequestProperty("Content-Type","application/json");setFixedLengthStreamingMode(body.size)}
            }
            try{
                if(body!=null)conn.outputStream.use{it.write(body)}
                val status=conn.responseCode
                if(status !in 200..299)throw AiHttpError(status,"中心拒绝原稿编辑；请刷新后核对，不自动重试")
            }finally{conn.disconnect()}
        }catch(e:CancellationException){throw e}catch(e:IOException){unknown=e}
        val receipt=target(cur.session,cur.record,cur.question.gid)
        require(receipt.owner==cur.owner&&receipt.question.position==cur.question.position&&EssayPageEditPlan.valid(receipt.manifest)&&plan.matches(receipt.manifest)){
            unknown?.message?:"中心未精确确认编辑结果；请刷新核对，不自动重试"
        }
        receipt
    }

    /** Only the freshly authenticated frozen answer; no cache, no public media URL, one sampled bitmap. */
    suspend fun readFrozen(old:Target,page:PrivateAnswerPagesClient.Page):Bitmap=withContext(Dispatchers.IO){
        require(old.attempt.submitted&&old.manifest.frozenAt>0&&old.manifest.frozenAnswerRev>0&&page in old.manifest.pages){"仅允许查看已冻结原稿"}
        val cur=target(old.session,old.record,old.question.gid)
        require(cur.attempt.submitted&&cur.owner==old.owner&&EssayPageEditPlan.same(old.manifest,cur.manifest)){"冻结目录已变化，请刷新"}
        val bitmap=PrivateAnswerPagesClient(context).page(cur.manifest,page)
        try{
            val latest=target(cur.session,cur.record,cur.question.gid)
            require(latest.attempt.submitted&&latest.owner==cur.owner&&EssayPageEditPlan.same(cur.manifest,latest.manifest)&&CloudSync.load(context)==cur.session){"冻结原稿身份或版本已变化"}
            bitmap
        }catch(e:Exception){bitmap.recycle();throw e}
    }
}