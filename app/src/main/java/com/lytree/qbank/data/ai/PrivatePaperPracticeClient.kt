package com.lytree.qbank.data.ai

import android.content.Context
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.StudyWriteGate
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.QuestionType
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/** Owner-only raw bytes transport for already synchronized, explicitly untimed paper practice. */
class PrivatePaperPracticeClient(private val context:Context) {
    data class Capability(val pages:Int,val pageBytes:Int,val totalBytes:Long,val snapshotVersion:Int=0,val snapshotTypes:Set<String> = emptySet())
    class Target internal constructor(val session:CloudSync.Session,val owner:String,val record:String,val question:String,
        val localRecord:Long,val localQuestion:Long,val manifest:PrivateAnswerPagesClient.Manifest,val capability:Capability)
    private fun enc(s:String)=URLEncoder.encode(s,"UTF-8").replace("+","%20")
    private fun active(s:CloudSync.Session){require(CloudSync.load(context)==s && !s.accountId.isNullOrBlank()){"账号已变化或未核实"}}
    private fun http(s:CloudSync.Session,path:String,method:String="GET",body:ByteArray?=null,mime:String?=null):JSONObject {
        active(s)
        val c=(URL(s.baseUrl+path).openConnection() as HttpURLConnection).apply {
            requestMethod=method;connectTimeout=12000;readTimeout=25000;instanceFollowRedirects=false;useCaches=false
            setRequestProperty("Authorization","Bearer "+s.token);setRequestProperty("Cache-Control","no-store");setRequestProperty("Accept","application/json")
            if(body!=null){doOutput=true;setRequestProperty("Content-Type",mime!!);setFixedLengthStreamingMode(body.size)}
        }
        try {
            body?.let{c.outputStream.use{out->out.write(it)}}
            if(c.responseCode !in 200..299)throw AiHttpError(c.responseCode,"中心原稿操作失败 HTTP "+c.responseCode)
            val raw=c.inputStream.use{input-> val out=java.io.ByteArrayOutputStream();val b=ByteArray(8192)
                while(true){val n=input.read(b);if(n<0)break;require(out.size()+n<=4*1024*1024);out.write(b,0,n)};out.toByteArray()}
            active(s);return JSONObject(raw.toString(Charsets.UTF_8))
        } finally {c.disconnect()}
    }
    suspend fun capability(s:CloudSync.Session):Capability=withContext(Dispatchers.IO){
        val j=http(s,"/v1/private-answer-pages/status");val modes=j.getJSONArray("sessionModes")
        require(j.optBoolean("enabled") && (0 until modes.length()).any{modes.getString(it)=="practice"}){"中心未开放纸质原稿"}
        val pages=j.optInt("maxPagesPerAttempt");val pageBytes=j.optInt("maxPageBytes");val total=j.optLong("maxBytesPerAttempt")
        require(pages in 1..40 && pageBytes in 1..PrivatePageOutbox.LIMIT && total>=pageBytes && total<=40L*PrivatePageOutbox.LIMIT)
        val version = if(j.has("privateSnapshotVersion")) {
            val raw=j.opt("privateSnapshotVersion") as? Number ?: error("中心原稿能力版本无效")
            require(raw.toDouble()==raw.toInt().toDouble())
            raw.toInt()
        } else 0
        val types=j.optJSONArray("authoritativeSnapshotQuestionTypes");val supported=if(types==null)emptySet() else (0 until types.length()).map{types.optString(it)}.toSet()
        Capability(pages,pageBytes,total,version,supported)
    }
    private fun json(j:JSONObject,key:String)=when(val x=j.opt(key)){is JSONObject->x;is String->JSONObject(x);else->JSONObject()}
    class Verified internal constructor(val session:CloudSync.Session,val owner:String,val record:String,val question:String,val localRecord:Long,val localQuestion:Long,val capability:Capability)
    suspend fun verifyQuestion(recordId:Long,questionId:Long):Verified=withContext(Dispatchers.IO){
        val s=CloudSync.load(context)?:error("请先连接中心");active(s);StudyWriteGate.verify(context,s)
        val cap=capability(s);val db=QBankDb.get(context)
        val local=db.recordById(recordId)?:error("记录不存在");val h=db.sessionHeader(recordId)?:error("缺少记录快照")
        require(local.isOngoing && local.scope=="private-paper" && h.sessionMode=="practice" && h.preset=="paper_practice" &&
            JSONObject(h.settingsJson).opt("timingEnabled")==false && JSONObject(h.selectionJson).optBoolean("privatePaper")){"只支持专用不限时纸质练习"}
        val questions=db.sessionQuestions(recordId);val position=questions.indexOfFirst{it.id==questionId}
        require(PrivateMixedPracticeRules.supports(questions,cap,PrivateMixedPracticeRules.enabled(context))){"中心或本机未明确开放此作答类型"}
        if(PrivateMixedPracticeRules.isMixed(questions))require(JSONObject(h.selectionJson).optInt("privateSnapshotVersion")==com.lytree.qbank.data.db.PrivateQuestionEvidence.VERSION){"旧题面不能升级生成混合卷"}
        require(position>=0 && questions[position].type in setOf(QuestionType.SUBJECTIVE,QuestionType.SINGLE,QuestionType.MULTI,QuestionType.TRUE_FALSE))
        val q=db.gidOf("question",questionId)?:error("题目未同步");val r=db.gidOf("record",recordId)?:error("记录未同步")
        val p=db.gidOf("paper",local.paperId)?:error("试卷未同步");val record=http(s,"/v1/records/"+enc(r))
        require(record.optString("status")=="ongoing" && record.optString("clientSessionId")==h.clientSessionId &&
            record.optString("paperGid")==p && record.optString("sessionMode")=="practice" &&
            json(record,"settingsJson").opt("timingEnabled")==false && json(record,"selectionJson").optBoolean("privatePaper")){"中心并非当前纸质答卷"}
        val items=record.getJSONArray("items")
        val localItem=db.recordItemJson(recordId,questionId)?:error("本机冻结题面证据缺失")
        val evidence=db.privateFrozenEvidence(recordId,questionId)
        val selectedV2=JSONObject(h.selectionJson).optInt("privateSnapshotVersion")==com.lytree.qbank.data.db.PrivateQuestionEvidence.VERSION
        if(selectedV2) {
            require(cap.snapshotVersion==com.lytree.qbank.data.db.PrivateQuestionEvidence.VERSION &&
                evidence!=null && evidence.download.owner==com.lytree.qbank.data.db.PrivateQuestionEvidence.Owner.of(s) &&
                evidence.canonical.isNotBlank() && (0 until items.length()).any{
                    com.lytree.qbank.data.db.PrivateQuestionEvidence.matchesReceipt(evidence,items.getJSONObject(it))})
                {"中心尚未确认权威题面版本，请刷新或重新同步；不降级旧协议"}
        }else {
            val fingerprint=localItem.optString("contentFingerprint")
            require(fingerprint.isNotBlank() && (0 until items.length()).any{val item=items.getJSONObject(it);item.optString("questionGid")==q&&item.optInt("position",-1)==position&&item.optString("contentFingerprint")==fingerprint&&item.optInt("privateSnapshotVersion")==0}){"中心尚未确认历史题面"}
        }
        Verified(s,s.baseUrl+"\n"+s.accountId,r,q,recordId,questionId,cap)
    }
    suspend fun target(recordId:Long,questionId:Long):Target=withContext(Dispatchers.IO){
        val v=verifyQuestion(recordId,questionId)
        require(QBankDb.get(context).sessionQuestions(recordId).single{it.id==questionId}.type==QuestionType.SUBJECTIVE)
        val manifest=PrivateAnswerPagesClient(context).manifest(v.record,v.question)?:error("中心未确认题面原稿目录")
        require(manifest.frozenAt==0L && manifest.frozenAnswerRev==0){"答卷原稿已冻结"}
        Target(v.session,v.owner,v.record,v.question,recordId,questionId,manifest,v.capability)
    }
    private fun path(t:Target)="/v1/records/"+enc(t.record)+"/questions/"+enc(t.question)+"/private-pages"
    suspend fun changeOrder(t:Target,placements:List<Pair<String,Int>>,expected:Int):PrivateAnswerPagesClient.Manifest=withContext(Dispatchers.IO){
        val current=target(t.localRecord,t.localQuestion);require(current.session==t.session&&current.manifest.revision==t.manifest.revision)
        require(placements.map{it.first}.toSet()==current.manifest.pages.map{it.id}.toSet()&&placements.map{it.second}.distinct().size==placements.size&&expected in 0..current.capability.pages&&placements.all{it.second in 1..expected})
        val body=JSONObject().put("baseRev",current.manifest.revision).put("expectedPages",expected).put("pages",org.json.JSONArray(placements.map{JSONObject().put("pageId",it.first).put("order",it.second)}))
        http(t.session,path(current)+"/order","PUT",body.toString().toByteArray(Charsets.UTF_8),"application/json")
        val receipt=PrivateAnswerPagesClient(context).manifest(t.record,t.question)?:error("目录未确认")
        require(receipt.expected==expected && receipt.pages.map{it.id to it.order}.toSet()==placements.toSet() && receipt.pages.all{page->current.manifest.pages.any{it.id==page.id&&it.sha256==page.sha256&&it.bytes==page.bytes&&it.mime==page.mime}}){"页序未精确确认，请刷新核对"}
        receipt
    }
    suspend fun removeReceived(t:Target,page:PrivateAnswerPagesClient.Page):PrivateAnswerPagesClient.Manifest=withContext(Dispatchers.IO){
        val current=target(t.localRecord,t.localQuestion);require(current.session==t.session&&current.manifest.revision==t.manifest.revision&&page in current.manifest.pages)
        http(t.session,path(current)+"/"+enc(page.id)+"?baseRev="+current.manifest.revision,"DELETE")
        val receipt=PrivateAnswerPagesClient(context).manifest(t.record,t.question)?:error("未确认移除");require(receipt.pages==current.manifest.pages.filterNot{it.id==page.id} && receipt.expected==current.manifest.expected){"移除后的目录变化，请刷新核对"};receipt
    }
    suspend fun send(t:Target,pending:PrivatePageOutbox.Pending):PrivateAnswerPagesClient.Manifest=withContext(Dispatchers.IO){
        active(t.session);val current=target(t.localRecord,t.localQuestion)
        require(current.owner==t.owner && current.record==t.record && current.question==t.question)
        val outbox=PrivatePageOutbox(context);val entry=outbox.load(t.owner,t.record,t.question,pending.id);require(entry.page==pending)
        fun accepted(m:PrivateAnswerPagesClient.Manifest)=m.pages.any{it.id==pending.id&&it.order==pending.order&&it.sha256==pending.hash&&it.mime==pending.mime&&it.bytes==pending.bytes}
        if(accepted(current.manifest)){outbox.remove(t.owner,t.record,t.question,pending.id);return@withContext current.manifest}
        require(current.manifest.revision==pending.baseRev && pending.expected<=current.capability.pages&&pending.bytes<=current.capability.pageBytes){"原稿目录已变化；已保留本机原稿，请重新核对"}
        try {http(t.session,path(t)+"/"+enc(pending.id)+"?baseRev="+pending.baseRev+"&order="+pending.order+"&expectedPages="+pending.expected,"PUT",entry.image,pending.mime)}
        catch(e:kotlinx.coroutines.CancellationException){throw e}
        catch(e:Exception){val receipt=runCatching{PrivateAnswerPagesClient(context).manifest(t.record,t.question)}.getOrNull();if(receipt==null||!accepted(receipt))throw e}
        val receipt=PrivateAnswerPagesClient(context).manifest(t.record,t.question)?:error("收件尚未确认")
        require(accepted(receipt)){"收件校验未通过；本机原稿已保留"}
        outbox.remove(t.owner,t.record,t.question,pending.id);receipt
    }
}
