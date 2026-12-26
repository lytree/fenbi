package com.lytree.qbank.data.ai

import android.content.Context
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.StudyWriteGate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/** Real account-scoped WebState configuration. Never substitute an Android set id for a library GID. */
class AiCenterReportModeStore(private val context:Context) {
    data class Row(val key:String,val mode:AiReportMode?,val rev:Int)
    class Snapshot internal constructor(val session:CloudSync.Session,val library:String,val subjects:Set<String>,val rows:Map<String,Row>){
        fun key(scope:String,subject:String="")=when(scope){
            "global"->GLOBAL
            "subject"->"learn:grading-mode:subject:"+subject.also{require(it in subjects)}
            "library"->"learn:grading-mode:library:"+library.also{require(it.isNotBlank())}
            else->error("无效档位范围")
        }
        fun resolve(temporary:AiReportMode?,subject:String)=AiReportMode.resolve(temporary,
            library.takeIf{it.isNotBlank()}?.let{rows[key("library")]?.mode},
            subject.takeIf{it in subjects}?.let{rows[key("subject",it)]?.mode}, rows[GLOBAL]?.mode)
    }
    companion object { const val GLOBAL="learn:grading-mode:global" }
    private fun enc(v:String)=URLEncoder.encode(v,"UTF-8").replace("+","%20")
    private fun check(s:CloudSync.Session){require(CloudSync.load(context)==s&&!s.accountId.isNullOrBlank()){"中心账号已变化"}}
    private fun request(s:CloudSync.Session,path:String,body:JSONObject?=null):String {
        check(s)
        val c=(URL(s.baseUrl+path).openConnection() as HttpURLConnection).apply{
            requestMethod=if(body==null)"GET" else "POST";connectTimeout=10000;readTimeout=15000;instanceFollowRedirects=false;useCaches=false
            setRequestProperty("Authorization","Bearer "+s.token);setRequestProperty("Cache-Control","no-store")
            if(body!=null){doOutput=true;setRequestProperty("Content-Type","application/json")}
        }
        try {
            body?.let{c.outputStream.use{out->out.write(it.toString().toByteArray(Charsets.UTF_8))}}
            if(c.responseCode !in 200..299)throw AiHttpError(c.responseCode,if(c.responseCode==409)"其他设备已修改该档位，请重新核对后选择" else "中心档位不可用")
            val raw=c.inputStream.use{input->val out=java.io.ByteArrayOutputStream();val b=ByteArray(8192)
                while(true){val n=input.read(b);if(n<0)break;require(out.size()+n<=8*1024*1024);out.write(b,0,n)};out.toByteArray()}
            check(s);return raw.toString(Charsets.UTF_8)
        } finally {c.disconnect()}
    }
    private fun library(s:CloudSync.Session,paperGid:String):String{
        if(paperGid.isBlank())return ""
        val paper=try{JSONObject(request(s,"/v1/papers/"+enc(paperGid)))} catch(e:AiHttpError){if(e.statusCode==404)return "" else throw e}
        if(paper.optString("gid")!=paperGid)return ""
        val set=paper.optString("setGid").takeIf{it.isNotBlank()}?:return ""
        val rows=JSONObject(request(s,"/v1/sets")).getJSONArray("sets")
        return (0 until rows.length()).map{rows.getJSONObject(it)}.firstOrNull{it.optString("gid")==set}?.optString("libraryGid").orEmpty()
    }
    private fun row(s:CloudSync.Session,key:String):Row{
        val rows=JSONArray(request(s,"/v1/web-state?key="+enc(key)))
        if(rows.length()==0)return Row(key,null,0)
        require(rows.length()==1);val j=rows.getJSONObject(0);require(j.getString("key")==key&&j.getInt("rev")>0)
        val raw=j.optString("value").orEmpty()
        val mode=AiReportMode.parse(raw)?:runCatching{AiReportMode.parse(JSONArray("["+raw+"]").getString(0))}.getOrNull()
        return Row(key,mode,j.getInt("rev"))
    }
    suspend fun load(paperGid:String,subjects:Set<String>,recordGid:String=""):Snapshot=withContext(Dispatchers.IO){
        val s=CloudSync.load(context)?:error("中心未连接");check(s)
        val realPaper=paperGid.ifBlank{if(recordGid.isBlank()) "" else try{JSONObject(request(s,"/v1/records/"+enc(recordGid))).optString("paperGid")}catch(e:AiHttpError){if(e.statusCode==404)"" else throw e}}
        val lib=library(s,realPaper)
        val allowed=subjects.filter{it.isNotBlank()&&it.length<=900}.take(40).toSet()
        val keys=listOf(GLOBAL)+allowed.map{"learn:grading-mode:subject:"+it}+listOfNotNull(lib.takeIf{it.isNotBlank()}?.let{"learn:grading-mode:library:"+it})
        Snapshot(s,lib,allowed,keys.associateWith{row(s,it)})
    }
    suspend fun save(snapshot:Snapshot,scope:String,subject:String,mode:AiReportMode?):Snapshot=withContext(Dispatchers.IO){
        val s=snapshot.session;check(s);StudyWriteGate.verify(context,s)
        val key=snapshot.key(scope,subject);val prior=snapshot.rows[key]?:error("档位尚未读取")
        val body=JSONObject().put("key",key).put("baseRev",prior.rev).put("value",mode?.let{JSONObject.quote(it.code)}?:JSONObject.NULL)
        val result=JSONObject(request(s,"/v1/web-state",body))
        val confirmed=row(s,key);require(confirmed.rev==result.getInt("rev")&&confirmed.mode==mode){"中心档位保存未确认"}
        Snapshot(s,snapshot.library,snapshot.subjects,snapshot.rows+(key to confirmed))
    }
}
