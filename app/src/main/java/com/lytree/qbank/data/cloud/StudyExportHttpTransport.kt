package com.lytree.qbank.data.cloud

import android.content.Context
import com.lytree.qbank.data.db.StudyStore
import com.lytree.qbank.engine.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.security.MessageDigest

/** Private persistent draft keyed by owner and view ID. Only selection/ref metadata and job ID. */
class StudyExportPreferences(context:Context):StudyExportDraftStorage {
    private val prefs=context.applicationContext.getSharedPreferences("study_export_drafts",Context.MODE_PRIVATE)
    private fun key(owner:String,id:String)=studyExportHash(JSONObject().put("owner",owner).put("draft",id).toString())
    override fun load(owner:String,draftId:String)=prefs.getString(key(owner,draftId),null)
    override fun save(owner:String,draftId:String,draftJson:String)=prefs.edit().putString(key(owner,draftId),draftJson).commit()
}

/**
 * Actual M6 endpoint transport. Same-origin fixed paths only; no redirects, no arbitrary URL/path,
 * no credentials in URLs. Artifacts are privately cached under owner+job and never auto-shared.
 */
class StudyExportHttpTransport(
    context:Context,
    private val session:CloudSync.Session,
    private val owner:StudyStore.Owner,
    private val currentOwner:()->String?,
):StudyExportTransport {
    private val app=context.applicationContext
    private val base=session.baseUrl.trimEnd('/')
    init {
        require(owner.cloud&&StudyStore.cloudOwner(session)==owner)
        val uri=URI(base)
        require(uri.scheme in listOf("http","https")&&uri.host!=null&&uri.rawUserInfo==null&&
            uri.rawQuery==null&&uri.rawFragment==null&&session.token.isNotBlank())
    }
    private fun active(){if(currentOwner()!=owner.key)throw CancellationException("Study export owner changed")}
    private fun path(id:String,tail:String=""):String {
        require(studyExportUuid(id))
        return "/v1/study/exports/$id$tail"
    }
    override suspend fun capabilities():JSONObject=withContext(Dispatchers.IO){
        active();val value=CloudSync.syncStatus(session,0);active();value
    }
    override suspend fun preflight(body:String):StudyExportPreflight=withContext(Dispatchers.IO){
        val p=send("/v1/study/exports/preflight","POST",body)
        val count=p.getInt("itemCount")
        StudyExportPreflight(p.getBoolean("ready"),issues(p),count,p.getString("template"),p.getString("templateVersion"))
    }
    override suspend fun submit(body:String,idempotencyKey:String):StudyExportJob=withContext(Dispatchers.IO){
        require(idempotencyKey.isNotBlank()&&idempotencyKey.length<=200&&idempotencyKey.none{it=='\r'||it=='\n'})
        try{StudyWriteGate.verify(app,session)}catch(_:StudyRestoreGuard.Paused){throw StudyExportFailure("STUDY_RESTORE_PAUSED")}
        parseJob(send("/v1/study/exports","POST",body,idempotencyKey))
    }
    override suspend fun status(jobId:String):StudyExportJob=withContext(Dispatchers.IO){parseJob(send(path(jobId),"GET"))}
    override suspend fun cancel(jobId:String):StudyExportJob=withContext(Dispatchers.IO){
        try{StudyWriteGate.verify(app,session)}catch(_:StudyRestoreGuard.Paused){throw StudyExportFailure("STUDY_RESTORE_PAUSED")}
        parseJob(send(path(jobId,"/cancel"),"POST"))
    }

    override suspend fun pdf(jobId:String):File=withContext(Dispatchers.IO){
        val directory=File(app.cacheDir,"print/study/${studyExportHash(owner.key)}")
        require(directory.isDirectory||directory.mkdirs())
        val target=File(directory,"$jobId.pdf")
        require(studyExportUuid(jobId)&&target.canonicalFile.parentFile==directory.canonicalFile)
        val temp=File.createTempFile("study-",".partial",directory)
        val connection=open(path(jobId,"/pdf"),"GET","application/pdf")
        try {
            verifyStatus(connection)
            requireMime(connection,"application/pdf")
            var bytes=0L
            val magic=ByteArrayOutputStream(5)
            connection.inputStream.use{ input->
                temp.outputStream().use{ output->
                    val buffer=ByteArray(64*1024)
                    while(true){
                        active()
                        val n=input.read(buffer)
                        if(n<0)break
                        if(n==0)continue
                        bytes+=n
                        if(bytes>100L*1024*1024)throw StudyExportFailure("ARTIFACT_LIMIT")
                        val count=minOf(n,5-magic.size())
                        if(count>0)magic.write(buffer,0,count)
                        output.write(buffer,0,n)
                    }
                }
            }
            if(!magic.toByteArray().contentEquals("%PDF-".toByteArray(Charsets.US_ASCII))||bytes<5)
                throw StudyExportFailure("INVALID_ARTIFACT")
            active()
            if(!temp.renameTo(target)){
                if(target.exists()&&!target.delete())throw StudyExportFailure("LOCAL_ARTIFACT_IO")
                if(!temp.renameTo(target))throw StudyExportFailure("LOCAL_ARTIFACT_IO")
            }
            active()
            target
        } finally {
            connection.disconnect()
            if(temp.exists())temp.delete()
        }
    }

    override suspend fun pageSvg(jobId:String,page:Int):ByteArray=withContext(Dispatchers.IO){
        require(page in 1..10000)
        val connection=open(path(jobId,"/pages/$page"),"GET","image/svg+xml")
        try {
            verifyStatus(connection);requireMime(connection,"image/svg+xml")
            val bytes=connection.inputStream.use{readBounded(it,16*1024*1024)}
            if(bytes.isEmpty())throw StudyExportFailure("INVALID_ARTIFACT")
            active();bytes
        }finally{connection.disconnect()}
    }

    private fun open(path:String,method:String,accept:String):HttpURLConnection {
        active()
        require(path.startsWith("/v1/study/exports")&& !path.contains("..")&&!path.contains('?')&&!path.contains('#'))
        return (URL(base+path).openConnection() as HttpURLConnection).apply{
            instanceFollowRedirects=false;useCaches=false
            requestMethod=method;connectTimeout=10_000;readTimeout=60_000
            setRequestProperty("Authorization","Bearer ${session.token}")
            setRequestProperty("Accept",accept)
            setRequestProperty("Cache-Control","no-store")
        }
    }
    private fun send(path:String,method:String,body:String?=null,key:String?=null):JSONObject {
        val conn=open(path,method,"application/json")
        try {
            if(key!=null)conn.setRequestProperty("Idempotency-Key",key)
            if(method=="POST"){
                conn.doOutput=true
                if(body!=null){
                    val bytes=body.toByteArray(Charsets.UTF_8)
                    require(bytes.size<=512*1024)
                    conn.setRequestProperty("Content-Type","application/json; charset=utf-8")
                    conn.setFixedLengthStreamingMode(bytes.size)
                    conn.outputStream.use{it.write(bytes)}
                }else conn.outputStream.close()
            }
            verifyStatus(conn)
            requireMime(conn,"application/json")
            val result=JSONObject(conn.inputStream.use{String(readBounded(it,1024*1024),Charsets.UTF_8)})
            active();return result
        }finally{conn.disconnect()}
    }
    private fun verifyStatus(conn:HttpURLConnection) {
        active()
        val status=conn.responseCode
        if(status in 200..299)return
        val error=runCatching{
            conn.errorStream?.use{JSONObject(String(readBounded(it,256*1024),Charsets.UTF_8))}
        }.getOrNull()?.optJSONObject("error")
        active()
        val code=error?.optString("code")?.takeIf{it.isNotBlank()&&it.length<=80&&it.all{c->c.isLetterOrDigit()||c=='_'||c=='-'}}
            ?:"HTTP_$status"
        val details=error?.optJSONObject("details")
        throw StudyExportFailure(code,status,details?.let(::issues).orEmpty())
    }
    private fun requireMime(conn:HttpURLConnection,mime:String){
        if(conn.contentType?.substringBefore(';')?.trim()?.lowercase()!=mime)throw StudyExportFailure("INVALID_ARTIFACT")
    }
    private fun readBounded(input:InputStream,limit:Int):ByteArray {
        val out=ByteArrayOutputStream()
        val chunk=ByteArray(16*1024)
        while(true){
            active()
            val n=input.read(chunk)
            if(n<0)break
            if(n==0)continue
            if(out.size()>limit-n)throw StudyExportFailure("ARTIFACT_LIMIT")
            out.write(chunk,0,n)
        }
        return out.toByteArray()
    }
    private fun issues(p:JSONObject):List<StudyExportIssue> {
        val a=p.optJSONArray("issues")?:return emptyList()
        require(a.length()<=1001)
        return List(a.length()){i->
            val q=a.getJSONObject(i);val code=q.getString("code").take(80)
            require(code.all{it.isLetterOrDigit()||it=='_'||it=='-'}&&q.getInt("index") in -1..999)
            StudyExportIssue(q.getInt("index"),code)
        }
    }
    private fun parseJob(p:JSONObject):StudyExportJob {
        val id=p.getString("jobId");require(studyExportUuid(id))
        // Never follow returned URLs. If present they must name exactly this job on the same origin.
        if(!p.isNull("pdfUrl"))require(p.getString("pdfUrl")==path(id,"/pdf"))
        if(!p.isNull("pageUrlTemplate"))require(p.getString("pageUrlTemplate")==path(id,"/pages/{page}"))
        return StudyExportJob(id,p.getString("template"),p.getString("templateVersion"),p.getString("status"),
            p.getLong("createdAt"),p.getLong("expiresAt"),if(p.isNull("pageCount"))null else p.getInt("pageCount"),
            if(p.isNull("errorCode"))null else p.getString("errorCode").take(80),p.optBoolean("replayed"))
    }
}
private fun studyExportHash(text:String):String=MessageDigest.getInstance("SHA-256")
    .digest(text.toByteArray(Charsets.UTF_8)).joinToString(""){"%02x".format(it.toInt() and 0xff)}
