package com.lytree.qbank.data.cloud

import android.content.Context
import android.os.SystemClock
import com.lytree.qbank.data.ai.PrivateAnswerPagesClient
import com.lytree.qbank.data.ai.PrivatePageOutbox
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/** Strict math receipt access; no generic record/sync writer or client time authority. */
internal class MathTimedClient(private val context:Context,private val s:CloudSync.Session){
    data class Paper(val gid:String,val name:String,val rev:Int,val duration:Int)
    data class Recent(val gid:String,val paper:String,val name:String,val submitted:Long)
    data class Catalog(val papers:List<Paper>,val attempts:List<Recent>,val newStartsEnabled:Boolean)
    data class Answer(val gid:String,val position:Int,val stem:String,val material:String,val type:String,val full:Double,val text:String,val revision:Int,val receivedAt:Long,val result:JSONObject?)
    data class Attempt(val record:String,val paper:String,val started:Long,val deadline:Long,val submitted:Long,val serverNow:Long,val sampled:Long,val serverCanReceive:Boolean,val questions:List<Answer>){
        fun remain(now:Long=SystemClock.elapsedRealtime())=(deadline-serverNow-(now-sampled).coerceAtLeast(0)).coerceAtLeast(0)
        fun canReceive(now:Long=SystemClock.elapsedRealtime())=serverCanReceive&&submitted==0L&&remain(now)>0
    }
    val owner=s.baseUrl+"\n"+s.accountId
    fun active()=CloudSync.load(context)==s&&!s.accountId.isNullOrBlank()
    private fun enc(v:String)=URLEncoder.encode(v,"UTF-8").replace("+","%20")
    private fun http(path:String,method:String="GET",body:ByteArray?=null,mime:String="application/json"):JSONObject{
        require(active()){"学习账号已切换"};val c=(URL(s.baseUrl+path).openConnection()as HttpURLConnection).apply{requestMethod=method;connectTimeout=10000;readTimeout=20000;instanceFollowRedirects=false;useCaches=false;setRequestProperty("Authorization","Bearer "+s.token);setRequestProperty("Cache-Control","no-store");if(body!=null){doOutput=true;setRequestProperty("Content-Type",mime);setFixedLengthStreamingMode(body.size)}}
        try{body?.let{c.outputStream.use{out->out.write(it)}};val code=c.responseCode;val data=(if(code in 200..299)c.inputStream else c.errorStream)?.use{input->val out=java.io.ByteArrayOutputStream();val buffer=ByteArray(8192);while(true){val n=input.read(buffer);if(n<0)break;require(out.size()+n<=8*1024*1024);out.write(buffer,0,n)};out.toString("UTF-8")}.orEmpty();require(active()){"学习账号已切换"};if(code !in 200..299)error("中心数学收件 HTTP $code；原稿或文字仍保留");return JSONObject(data)}finally{c.disconnect()}
    }
    suspend fun capability()=withContext(Dispatchers.IO){try{val j=http("/v1/client/math-receipt-capabilities");j.optInt("schemaVersion")==1&&j.optString("scope")=="math-timed-v1"&&(j.optBoolean("enabled")||j.optBoolean("resumeExisting"))&&j.optBoolean("serverAuthority")&&j.optBoolean("privatePages")}catch(e:kotlinx.coroutines.CancellationException){throw e}catch(_:Exception){false}}
    private val root="/v1/client/math-attempts"
    private suspend fun call(suffix:String,method:String="GET",data:JSONObject?=null)=withContext(Dispatchers.IO){require(capability()){"中心未开放数学限时收件"};if(method!="GET")StudyWriteGate.verify(context,s);http(root+suffix,method,data?.toString()?.toByteArray(Charsets.UTF_8))}
    suspend fun catalog():Catalog {val j=call("/catalog");val p=j.getJSONArray("papers");val a=j.getJSONArray("attempts");return Catalog((0 until p.length()).map{p.getJSONObject(it).let{Paper(it.getString("gid"),it.getString("name"),it.getInt("contentRev"),it.getInt("durationMin"))}},(0 until a.length()).map{a.getJSONObject(it).let{Recent(it.getString("recordGid"),it.getString("paperGid"),it.getString("name"),it.getLong("submittedAt"))}},j.optBoolean("newStartsEnabled",true))}
    private fun parse(j:JSONObject):Attempt{val q=j.getJSONArray("questions");return Attempt(j.getString("recordGid"),j.getString("paperGid"),j.getLong("startedAt"),j.getLong("deadlineAt"),j.getLong("submittedAt"),j.getLong("serverNow"),SystemClock.elapsedRealtime(),j.getBoolean("canReceive"),(0 until q.length()).map{q.getJSONObject(it).let{Answer(it.getString("questionGid"),it.getInt("position"),it.getString("stem"),it.getString("material"),it.getString("type"),it.getDouble("full"),it.getString("text"),it.getInt("revision"),it.getLong("receivedAt"),it.optJSONObject("result"))}}).also{require(it.questions.size in 1..100&&it.questions.map{q->q.gid}.distinct().size==it.questions.size&&it.started<it.deadline)}}
    suspend fun start(p:Paper,id:String)=start(p.gid,p.rev,id)
    suspend fun start(paperGid:String,revision:Int,id:String)=parse(call("/","POST",JSONObject().put("paperGid",paperGid).put("contentRev",revision).put("clientStartId",id)))
    suspend fun get(record:String)=parse(call("/"+enc(record))).also{require(it.record==record)}
    suspend fun save(record:String,q:String,text:String,rev:Int):Pair<Int,Long>{val j=call("/"+enc(record)+"/answers/"+enc(q),"PUT",JSONObject().put("text",text).put("baseRev",rev));return j.getInt("revision") to j.getLong("receivedAt")}
    suspend fun submit(record:String)=parse(call("/"+enc(record)+"/submit","POST",JSONObject())).also{require(it.record==record)}
    suspend fun manifest(record:String,q:String)=PrivateAnswerPagesClient(context).manifest(record,q)?.also{require(active()&&it.session==s)}?:error("中心未确认原稿目录")
    fun matches(m:PrivateAnswerPagesClient.Manifest,p:PrivatePageOutbox.Pending)=m.pages.any{it.id==p.id&&it.order==p.order&&it.sha256==p.hash&&it.mime==p.mime&&it.bytes==p.bytes}
    suspend fun send(record:String,q:String,page:PrivatePageOutbox.Pending):PrivateAnswerPagesClient.Manifest=withContext(Dispatchers.IO){
        require(active());val box=PrivatePageOutbox(context);val before=manifest(record,q)
        if(matches(before,page)){box.remove(owner,record,q,page.id);return@withContext before}
        val a=get(record);require(a.canReceive()&&a.questions.any{it.gid==q&&it.type=="subjective"}&&before.revision==page.baseRev){"已截止或目录变化；本机原稿仍保留"}
        require(capability());StudyWriteGate.verify(context,s);val entry=box.load(owner,record,q,page.id);require(entry.page==page)
        try{http("/v1/records/"+enc(record)+"/questions/"+enc(q)+"/private-pages/"+enc(page.id)+"?baseRev="+page.baseRev+"&order="+page.order+"&expectedPages="+page.expected,"PUT",entry.image,page.mime)}
        catch(e:kotlinx.coroutines.CancellationException){throw e}catch(e:Exception){val m=runCatching{manifest(record,q)}.getOrNull();if(m==null||!matches(m,page))throw e}
        val received=manifest(record,q);require(matches(received,page)){"尚未获得准确收件回执"};box.remove(owner,record,q,page.id);received
    }
}
