package com.lytree.qbank.data.cloud

import android.content.Context
import android.os.SystemClock
import com.lytree.qbank.engine.EssayTrainingPolicy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/** S6 only. No generic record, draft, AI or grade endpoint fallback. */
class EssayLearningClient(private val context:Context) {
    class Failure(val status:Int,val errorCode:String,message:String):Exception(message)
    data class QuestionSummary(val gid:String,val position:Int,val kind:String,val full:Int)
    data class Paper(val gid:String,val name:String,val revision:Int,val durationMinutes:Int,val questions:List<QuestionSummary>)
    data class AttemptSummary(val gid:String,val paper:String,val name:String,val mode:String,val state:String,val revision:Int)
    data class Catalog(val papers:List<Paper>,val attempts:List<AttemptSummary>)
    data class AnswerSummary(val gid:String,val hasText:Boolean,val validPages:Int,val expectedPages:Int,val missing:List<Int>,val pending:Boolean)
    data class Attempt(val gid:String,val mode:String,val state:String,val revision:Int,val deadline:Long,val serverNow:Long,val sampledAt:Long,
        val serverCanReceive:Boolean,val submitted:Boolean,val answers:List<AnswerSummary>) {
        fun estimatedNow(elapsed:Long=SystemClock.elapsedRealtime())=serverNow+(elapsed-sampledAt).coerceAtLeast(0)
        fun remaining(elapsed:Long=SystemClock.elapsedRealtime())=if(mode==EssayTrainingPolicy.SIMULATION)(deadline-estimatedNow(elapsed)).coerceAtLeast(0) else Long.MAX_VALUE
        fun canEdit(elapsed:Long=SystemClock.elapsedRealtime())=serverCanReceive&&state=="active"&&!submitted&&EssayTrainingPolicy.canReceive(mode,false,estimatedNow(elapsed),deadline)
    }
    data class MaterialParagraph(val id:String,val text:String)
    data class MaterialSection(val gid:String,val revision:Int,val title:String,val paragraphs:List<MaterialParagraph>){
        val key get()="material:$gid:$revision"
        val text get()=title+"\n"+paragraphs.joinToString("\n"){it.text}
    }
    data class Question(val gid:String,val position:Int,val stem:String,val material:String,val kind:String,val minWords:Int,val maxWords:Int,val full:Int,val formatHint:String="",val materials:List<MaterialSection> = emptyList(),val answerFormat:String?=null)
    data class Draft(val gid:String,val text:String,val revision:Int,val receivedAt:Long,val sections:EssayNoticeFields?=null)
    data class Snapshot(val attempt:Attempt,val questions:List<Question>,val drafts:Map<String,Draft>)
    data class Start(val paper:String,val revision:Int,val id:String,val mode:String,val questions:List<String>) {
        fun json()=JSONObject().put("paperGid",paper).put("publishedRevision",revision).put("clientStartId",id).put("mode",mode).put("questionGids",JSONArray(questions))
        companion object {fun parse(j:JSONObject)=Start(j.getString("paperGid"),j.getInt("publishedRevision"),j.getString("clientStartId"),j.getString("mode"),j.getJSONArray("questionGids").strings())}
    }
    data class Receipt(val revision:Int,val receivedAt:Long)
    data class Review(val earned:Double,val full:Double,val status:String,val answer:String,val reference:String,val rubric:String,val suggestion:String?)
    companion object {
        const val ROOT="/v1/client/essay-attempts"
        fun supported(j:JSONObject)=j.optInt("schemaVersion")==1&&j.optString("scope")=="essay-training-v1"&&
            listOf("enabled","serverAuthority","practice","simulation","privatePages","study","grading","recitation","statistics").all{j.opt(it)==true}
        private fun JSONArray.strings()=(0 until length()).map{getString(it)}
        private fun JSONArray.objects()=(0 until length()).map{getJSONObject(it)}
        private fun JSONArray.ints()=(0 until length()).map{getInt(it)}
        // A malformed/newer or inconsistent optional projection never replaces the legacy frozen text.
        internal fun verifiedMaterials(raw:Any?,flat:String):List<MaterialSection>{
            val arr=raw as? JSONArray?:return emptyList();if(arr.length() !in 1..100)return emptyList()
            return runCatching{val seen=mutableSetOf<String>();val list=arr.objects().map{m->
                val id=m.get("gid") as? String?:error("gid");val number=m.opt("revision") as? Number?:error("revision");val rev=number.toInt();require(number.toDouble()==rev.toDouble());val title=m.get("title") as? String?:error("title")
                require(id.isNotBlank()&&seen.add(id)&&rev>0&&title.isNotBlank());val ids=mutableSetOf<String>()
                val paragraphs=m.getJSONArray("paragraphs").objects().map{p->val pid=p.get("id") as? String?:error("paragraph");require(pid.isNotBlank()&&ids.add(pid));MaterialParagraph(pid,p.get("text") as? String?:error("text"))}
                require(paragraphs.isNotEmpty());MaterialSection(id,rev,title,paragraphs)
            };list.takeIf{it.joinToString("\n\n"){m->m.text}==flat}.orEmpty()}.getOrDefault(emptyList())
        }
    }
    private fun active(s:CloudSync.Session){require(CloudSync.load(context)==s&&!s.accountId.isNullOrBlank()){"学习账号已切换"}}
    internal fun enc(v:String)=URLEncoder.encode(v,"UTF-8").replace("+","%20")
    private fun request(s:CloudSync.Session,path:String,method:String="GET",body:JSONObject?=null):JSONObject {
        active(s)
        val c=(URL(s.baseUrl+path).openConnection() as HttpURLConnection).apply {
            requestMethod=method;connectTimeout=10000;readTimeout=15000;instanceFollowRedirects=false;useCaches=false
            setRequestProperty("Authorization","Bearer "+s.token);setRequestProperty("Cache-Control","no-store");setRequestProperty("Accept","application/json")
            if(body!=null){doOutput=true;setRequestProperty("Content-Type","application/json");val data=body.toString().toByteArray(Charsets.UTF_8);setFixedLengthStreamingMode(data.size)}
        }
        try{
            if(body!=null)c.outputStream.use{it.write(body.toString().toByteArray(Charsets.UTF_8))}
            val status=c.responseCode
            val raw=(if(status in 200..299)c.inputStream else c.errorStream)?.use{input->
                val out=java.io.ByteArrayOutputStream();val b=ByteArray(8192);while(true){val n=input.read(b);if(n<0)break;require(out.size()+n<=8*1024*1024){"中心响应超限"};out.write(b,0,n)}
                out.toByteArray().toString(Charsets.UTF_8)
            }.orEmpty()
            active(s)
            if(status !in 200..299){val e=runCatching{JSONObject(raw).optJSONObject("error")}.getOrNull();throw Failure(status,e?.optString("code").orEmpty(),e?.optString("message")?.takeIf{it.isNotBlank()}?:"中心申论请求失败 HTTP "+status)}
            return JSONObject(raw)
        }finally{c.disconnect()}
    }
    suspend fun capability(s:CloudSync.Session):Boolean=withContext(Dispatchers.IO){try{supported(request(s,"/v1/client/essay-capabilities"))}catch(e:kotlinx.coroutines.CancellationException){throw e}catch(_:Exception){false}}
    internal suspend fun call(s:CloudSync.Session,suffix:String,method:String="GET",body:JSONObject?=null):JSONObject=withContext(Dispatchers.IO){
        if(!capability(s))throw Failure(503,"ESSAY_LEARNING_DISABLED","当前中心未核对或未开放申论专用训练")
        if(method!="GET")StudyWriteGate.verify(context,s)
        request(s,ROOT+suffix,method,body)
    }
    suspend fun recitationQueueCapability(s:CloudSync.Session):Boolean=withContext(Dispatchers.IO){
        try{val j=request(s,"/v1/client/essay-capabilities");supported(j)&&j.opt("recitationQueue")==true}
        catch(e:kotlinx.coroutines.CancellationException){throw e}catch(_:Exception){false}
    }
    suspend fun catalog(s:CloudSync.Session):Catalog{
        val j=call(s,"/catalog");require(j.optBoolean("learningEnabled"))
        val papers=j.getJSONArray("papers").objects().map{p->Paper(p.getString("paperGid"),p.getString("name"),p.getInt("publishedRevision"),p.getInt("durationMinutes"),
            p.getJSONArray("questions").objects().map{q->QuestionSummary(q.getString("questionGid"),q.getInt("position"),q.getString("kind"),q.getInt("fullCentipoints"))}.sortedBy{it.position})}
        val attempts=j.getJSONArray("attempts").objects().map{a->AttemptSummary(a.getString("recordGid"),a.getString("paperGid"),a.getString("name"),a.getString("mode"),a.getString("state"),a.getInt("revision"))}
        require(papers.all{it.gid.isNotBlank()&&it.revision>0&&it.durationMinutes>0&&it.questions.isNotEmpty()})
        return Catalog(papers,attempts)
    }
    private fun attempt(j:JSONObject,sampledAt:Long=SystemClock.elapsedRealtime()):Attempt{
        require(j.optBoolean("learningEnabled")&&j.optBoolean("submissionEnabled")){"非专用学习尝试"}
        val mode=j.getString("mode");require(mode in setOf("practice","simulation"))
        val a=Attempt(j.getString("recordGid"),mode,j.getString("state"),j.getInt("revision"),j.getLong("deadlineAt"),j.getLong("serverNow"),sampledAt,
            j.getBoolean("canReceive"),j.getBoolean("submitted"),
            j.optJSONArray("answers")?.objects()?.map{v->AnswerSummary(v.getString("questionGid"),v.getBoolean("hasText"),v.getInt("validPages"),v.getInt("expectedPages"),
                v.getJSONArray("missingPages").ints(),v.getBoolean("pendingReview"))}.orEmpty())
        require(a.gid.isNotBlank()&&a.revision>=0&&a.serverNow>0&&(mode=="practice"||a.deadline>0))
        return a
    }
    suspend fun start(s:CloudSync.Session,start:Start):Attempt{
        require(start.mode in setOf("practice","simulation")&&start.revision>0&&start.questions.distinct()==start.questions)
        val anchor=SystemClock.elapsedRealtime();return attempt(call(s,"","POST",start.json()),anchor)
    }
    suspend fun snapshot(s:CloudSync.Session,gid:String):Snapshot{
        val anchor=SystemClock.elapsedRealtime();val j=call(s,"/"+enc(gid)+"/drafts")
        val a=attempt(j.getJSONObject("attempt"),anchor)
        require(a.gid==gid)
        val q=j.getJSONArray("questions").objects().map{v->Question(v.getString("questionGid"),v.getInt("position"),v.getString("stem"),v.getString("material"),v.getString("kind"),
            v.getInt("minWords"),v.getInt("maxWords"),v.getInt("fullCentipoints"),v.optString("formatHint", "").takeUnless{v.isNull("formatHint")}.orEmpty(),verifiedMaterials(v.opt("materials"),v.getString("material")),v.opt("answerFormat") as? String)}.sortedBy{it.position}
        val d=j.getJSONArray("drafts").objects().map{v->Draft(v.getString("questionGid"),v.getString("text"),v.getInt("revision"),v.getLong("receivedAt"),EssayNoticeFields.verified(v.opt("sections"),v.getString("text")))}
        require(q.isNotEmpty()&&q.size<=100&&q.map{it.gid}.distinct().size==q.size&&d.all{v->q.any{it.gid==v.gid}&&v.revision>0})
        return Snapshot(a,q,d.associateBy{it.gid})
    }
    suspend fun save(s:CloudSync.Session,gid:String,q:String,attemptRev:Int,draftRev:Int,text:String,sections:EssayNoticeFields?=null):Receipt{
        require(text.length<=120000&&text.toByteArray(Charsets.UTF_8).size<=256*1024)
        require(sections==null||sections.text==text)
        val body=JSONObject().put("baseAttemptRev",attemptRev).put("baseRev",draftRev).put("text",text);sections?.let{body.put("sections",it.json())}
        val j=call(s,"/"+enc(gid)+"/drafts/"+enc(q),"PUT",body)
        val r=Receipt(j.getInt("draftRev"),j.getLong("receivedAt"));require(r.revision==draftRev+1&&r.receivedAt>0)
        return r
    }
    suspend fun submit(s:CloudSync.Session,gid:String,rev:Int):Attempt{
        val anchor=SystemClock.elapsedRealtime();val a=attempt(call(s,"/"+enc(gid)+"/submit","POST",JSONObject().put("baseAttemptRev",rev)),anchor)
        require(a.gid==gid&&a.submitted);return a
    }
    suspend fun review(s:CloudSync.Session,gid:String,q:String):Review{
        val j=call(s,"/"+enc(gid)+"/questions/"+enc(q)+"/grading")
        require(j.optBoolean("learningEnabled"))
        val a=j.getJSONObject("answer");require(a.optString("recordGid")==gid&&a.optString("questionGid")==q)
        val earned=a.getDouble("earned");val full=a.getDouble("full");require(earned.isFinite()&&full.isFinite()&&earned in 0.0..full)
        return Review(earned,full,a.optString("reviewStatus"),a.optString("userAnswer"),j.optString("referenceAnswer"),j.opt("referenceRubric")?.takeUnless{it==JSONObject.NULL}?.toString().orEmpty(),a.opt("aiSuggestionJson")?.takeUnless{it==JSONObject.NULL}?.toString())
    }
    suspend fun statistics(s:CloudSync.Session):JSONObject=call(s,"/statistics").also{require(it.optInt("schemaVersion")==1)}
}
