package com.lytree.qbank.data.ai

import android.content.Context
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.StudyWriteGate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest

/** Native v3/v4 explicit whole-record transfer. Memory bounded; never caches plaintext private packages on disk. */
class PrivateMixedTransferClient(private val context:Context,private val mixed:Boolean=true) {
    companion object {
        const val ROOT="/v1/private-mixed-record-transfers"
        const val SUBJECTIVE_ROOT="/v1/private-record-transfers"
        const val LOCAL_LIMIT=16*1024*1024
        private val types=setOf("subjective","single","multi","judge","truefalse")
        fun identity(v:String)=v.isNotEmpty()&&v.length<=256&&v.trim()==v&&v.none{it.code<32||it.code==127}
        fun sha(bytes:ByteArray)=MessageDigest.getInstance("SHA-256").digest(bytes).joinToString(""){"%02x".format(it.toInt() and 255)}
        private fun digest(s:String)=s.matches(Regex("[0-9a-f]{64}"))
        fun bounded(input:InputStream,limit:Int):ByteArray {
            require(limit in 1..101*1024*1024)
            val out=ByteArrayOutputStream()
            val b=ByteArray(8192)
            while(true){val n=input.read(b);if(n<0)break;if(n==0)continue
                require(n<=limit-out.size()){"签名包超过本机安全大小上限"}
                out.write(b,0,n)
            }
            return out.toByteArray()
        }
        fun validZip(bytes:ByteArray)=bytes.size>=4&&bytes[0]==80.toByte()&&bytes[1]==75.toByte()&&bytes[2]==3.toByte()&&bytes[3]==4.toByte()
        fun capability(j:JSONObject,mixed:Boolean=true):Capability? {
            val flags=listOf("requiresPinnedSourceKey","requiresExplicitAccountMapping","requiresExactExistingPaper","requiresCompletePages","createsNewCompleteRecordOnly","previewTicketRequired")+
                if(mixed)listOf("ordinaryUntimedMixedOnly","requiresServerGradeEvidence") else listOf("ordinaryUntimedSubjectiveOnly")
            val denies=listOf("supportsManagedEssay","supportsMedia","supportsRubric","supportsAiSuggestion")+
                if(mixed)listOf("ordinaryUntimedSubjectiveOnly") else listOf("ordinaryUntimedMixedOnly","requiresServerGradeEvidence")
            val list=j.optJSONArray("supportedQuestionTypes")?:return null
            val limit=j.optLong("maxArchiveBytes",-1)
            val allowedTypes=if(mixed)types else setOf("subjective")
            if(j.opt("enabled")!=true||j.optInt("schemaVersion",-1)!=(if(mixed)4 else 3)||
                j.optString("archiveType")!=(if(mixed)"fenbi-private-mixed-record-transfer" else "fenbi-private-record-transfer")||
                j.optInt("maxQuestions",-1)!=10||limit !in 1..101L*1024*1024||
                flags.any{j.opt(it)!=true}||denies.any{j.opt(it)!=false}||list.length()!=allowedTypes.size||
                (0 until list.length()).map{list.optString(it)}.toSet()!=allowedTypes)return null
            return Capability(minOf(limit.toInt(),LOCAL_LIMIT),j.opt("supportsAndroidAuthoritativeSource")==true)
        }
        fun preview(j:JSONObject,account:String,sha:String,now:Long,ticket:Boolean=true,mixed:Boolean=true):Preview {
            fun text(name:String)=j.optString(name).also{require(identity(it)){"签名记录标识不完整"}}
            fun hash(name:String)=j.optString(name).also{require(digest(it)){"签名摘要无效"}}
            fun count(name:String,range:IntRange)=j.getInt(name).also{require(it in range)}
            val record=text("recordGid");val paper=text("paperGid")
            val sourceCenter=text("sourceCenterId");val sourceAccount=text("sourceAccountId")
            val targetCenter=text("targetCenterId");val targetAccount=text("targetAccountId")
            require(targetAccount==account&&hash("packageSha256")==sha){"签名包或目标账号不符"}
            val key=hash("signingKeyFingerprint");val commitment=hash("commitmentFingerprint")
            val qCount=count("questionCount",if(mixed)2..10 else 1..10);val pCount=count("pageCount",1..40)
            val pending=count("pendingReviewCount",0..qCount)
            val score=j.getDouble("score");val full=j.getDouble("fullScore");val total=j.getLong("totalBytes")
            require(score.isFinite()&&full.isFinite()&&full>0&&score>=0&&score<=full&&total in 1..100L*1024*1024)
            val already=j.get("alreadyImported");require(already is Boolean)
            val rows=j.getJSONArray("pages");require(rows.length()==pCount)
            val pages=(0 until rows.length()).map{n->
                val p=rows.getJSONObject(n);val q=p.getString("questionGid");val order=p.getInt("order")
                val mime=p.getString("contentType");val size=p.getInt("byteLength");val h=p.getString("sha256");val whenAt=p.getLong("receivedAt")
                require(identity(q)&&order in 1..40&&mime in setOf("image/png","image/jpeg")&&size in 1..10*1024*1024&&digest(h)&&whenAt>0)
                Page(q,order,mime,size,h,whenAt)
            }
            require(pages.sumOf{it.bytes.toLong()}==total)
            val grouped=pages.groupBy{it.question}
            require(grouped.values.all{it.map{p->p.order}.sorted()==(1..it.size).toList()})
            val qs=if(!mixed){
                // The v3 wire contract intentionally omits questions; derive the pure-subjective list from complete page groups.
                require(!j.has("questions")&&grouped.size==qCount)
                grouped.map{(id,group)->Question(id,"subjective",group.size)}
            }else{
                val questions=j.getJSONArray("questions");require(questions.length()==qCount)
                (0 until questions.length()).map{i->val q=questions.getJSONObject(i)
                    val id=q.getString("questionGid");val type=q.getString("questionType");val n=q.getInt("pageCount")
                    require(identity(id)&&type in types&&n==(grouped[id]?.size?:0)&&(if(type=="subjective")n>0 else n==0))
                    Question(id,type,n)
                }
            }
            require(qs.map{it.id}.distinct().size==qCount&&qs.sumOf{it.pages}==pCount&&qs.any{it.type=="subjective"}&&(!mixed||qs.any{it.type!="subjective"}))
            val token=j.optString("previewToken","");val expiry=j.optLong("previewExpiresAt",0)
            if(ticket)require(token.isNotBlank()&&token.length<=4096&&expiry>now){"预检票据已失效"}
            return Preview(sha,commitment,key,sourceCenter,sourceAccount,targetCenter,targetAccount,record,paper,score,full,pending,pages,qs,already,token,expiry)
        }
    }
    data class Capability(val limit:Int,val nativeSource:Boolean)
    data class Page(val question:String,val order:Int,val mime:String,val bytes:Int,val sha:String,val receivedAt:Long)
    data class Question(val id:String,val type:String,val pages:Int)
    data class Preview(val sha:String,val commitment:String,val signingKey:String,val sourceCenter:String,val sourceAccount:String,
        val targetCenter:String,val targetAccount:String,val record:String,val paper:String,val score:Double,val full:Double,
        val pending:Int,val pages:List<Page>,val questions:List<Question>,val already:Boolean,val token:String,val expiry:Long){
        fun sameCommitment(r:Preview)=copy(already=r.already,token=r.token,expiry=r.expiry)==r
        fun description()="来源："+sourceCenter+" / "+sourceAccount+"\n目标："+targetCenter+" / "+targetAccount+
            "\n记录："+record+"\n试卷："+paper+"\n"+questions.size+"题 / "+pages.size+"页，成绩 "+score+"/"+full+"，待评 "+pending+
            "\n源公钥 SHA256："+signingKey+"\n冻结承诺 SHA256："+commitment+"\n整包 SHA256："+sha+
            questions.joinToString("",prefix="\n"){q->q.id+" · "+(if(q.type=="subjective")"主观" else "客观")+" · "+q.pages+"页\n"}+
            pages.joinToString(""){p->p.question+" 第"+p.order+"页 "+p.bytes+"字节\n"+p.sha+"\n"}
    }
    data class Prepared(val session:CloudSync.Session,val capability:Capability,val bytes:ByteArray,val result:Preview)
    data class Source(val gid:String,val revision:Int,val score:Double,val full:Double,val questionCount:Int,val gradeRequired:Boolean,val problem:String?)
    private val root=if(mixed)ROOT else SUBJECTIVE_ROOT
    private fun current(s:CloudSync.Session){require(CloudSync.load(context)==s&&!s.accountId.isNullOrBlank()){"中心账号已变化"}}
    private fun routeId(id:String)=URLEncoder.encode(id,"UTF-8").replace("+","%20")
    private data class Result(val bytes:ByteArray,val type:String,val sha:String)
    private fun request(s:CloudSync.Session,route:String,method:String="GET",body:ByteArray?=null,mime:String="application/json",limit:Int=128*1024,headers:Map<String,String> = emptyMap()):Result{
        current(s)
        val conn=(URL(s.baseUrl.trimEnd('/')+route).openConnection() as HttpURLConnection).apply{
            requestMethod=method;instanceFollowRedirects=false;useCaches=false;connectTimeout=12000;readTimeout=30000
            setRequestProperty("Authorization","Bearer "+s.token);setRequestProperty("Cache-Control","no-store")
            headers.forEach{(k,v)->setRequestProperty(k,v)}
            if(body!=null){doOutput=true;setRequestProperty("Content-Type",mime);setFixedLengthStreamingMode(body.size)}
        }
        try{
            current(s)
            if(body!=null)conn.outputStream.use{it.write(body)}
            val code=conn.responseCode
            if(code !in 200..299)throw AiHttpError(code,"中心没有确认请求（HTTP "+code+"），请重新核对，不自动重发")
            if(route.startsWith(root))require(conn.getHeaderField("Cache-Control").orEmpty().contains("no-store",true)){"中心私有响应缺少禁止缓存标记"}
            val bytes=conn.inputStream.use{bounded(it,limit)}
            current(s)
            return Result(bytes,conn.contentType.orEmpty().substringBefore(';').trim(),conn.getHeaderField("X-Private-Package-Sha256").orEmpty())
        }finally{conn.disconnect()}
    }
    private fun json(r:Result)=JSONObject(r.bytes.toString(Charsets.UTF_8))
    suspend fun status(s:CloudSync.Session):Capability?=withContext(Dispatchers.IO){capability(json(request(s,root+"/status")),mixed)}
    suspend fun source(s:CloudSync.Session,gid:String):Source=withContext(Dispatchers.IO){
        require(identity(gid))
        val j=json(request(s,"/v1/records/"+routeId(gid)+"?snapshotOnly=true",limit=8*1024*1024))
        require(j.optString("gid")==gid)
        val settings=j.optJSONObject("settingsJson");val selection=j.optJSONObject("selectionJson")
        val rows=j.optJSONArray("answers")?:error("中心记录明细缺失")
        val answers=(0 until rows.length()).map{rows.getJSONObject(it)}
        val grade=mixed&&answers.any{it.optString("gradingSource") !in setOf("server_auto","human")}
        val allowed=j.optString("sourceKey")=="private-paper"&&j.optString("status")=="done"&&j.optString("mode")=="practice"&&
            j.optString("scope")=="paper"&&j.optString("preset")=="paper_practice"&&settings!=null&&settings.opt("timingEnabled")==false&&
            settings.optInt("durationMin",-1)==0&&settings.optString("order")=="paper"&&selection?.optInt("privateSnapshotVersion")==2&&
            answers.size in (if(mixed)2..10 else 1..10)&&answers.any{it.optString("type")=="subjective"}&&
            (if(mixed)answers.any{it.optString("type")!="subjective"} else answers.all{it.optString("type")=="subjective"})&&
            answers.all{val t=it.optString("type")
                t in types&&it.opt("snapshotAvailable")==true&&it.optInt("snapshotSourceQuestionRev",0)>0&&
                it.isNull("aiSuggestionJson")&&(if(t=="subjective")it.optInt("privatePageCount",0)>0 else it.optInt("privatePageCount",0)==0)}
        Source(gid,j.getInt("rev"),j.getDouble("score"),j.getDouble("fullScore"),answers.size,allowed&&grade,
            if(!allowed)(if(mixed)"需要不限时整卷混合题、真实冻结版本、主观完整原稿、客观无原稿且无AI建议" else "需要不限时整卷纯主观题、真实冻结版本、完整原稿且无AI建议") else if(grade)"请先明确执行中心正式判分" else null)
    }
    suspend fun grade(s:CloudSync.Session,source:Source,c:Capability)=withContext(Dispatchers.IO){
        require(mixed&&c.nativeSource&&source.gradeRequired&&this@PrivateMixedTransferClient.source(s,source.gid)==source){"中心记录已变化，请刷新"}
        StudyWriteGate.verify(context,s);current(s)
        request(s,"/v1/grading/records/"+routeId(source.gid)+"/run","POST",ByteArray(0))
        Unit
    }
    suspend fun export(s:CloudSync.Session,source:Source,c:Capability,center:String,account:String):ByteArray=withContext(Dispatchers.IO){
        require(c.nativeSource&&source.problem==null&&identity(center)&&identity(account))
        require(this@PrivateMixedTransferClient.source(s,source.gid)==source){"中心记录已变化，请刷新"}
        val body=JSONObject().put("targetCenterId",center).put("targetAccountId",account).toString().toByteArray()
        val r=request(s,root+"/export/"+routeId(source.gid),"POST",body,limit=c.limit)
        require(r.type=="application/zip"&&validZip(r.bytes)&&sha(r.bytes)==r.sha){"签名包响应或SHA256不符，未保存"}
        r.bytes
    }
    suspend fun preview(s:CloudSync.Session,c:Capability,bytes:ByteArray):Prepared=withContext(Dispatchers.IO){
        require(bytes.size in 1..c.limit&&validZip(bytes)){"签名ZIP格式或大小无效"}
        val hash=sha(bytes);val p=preview(json(request(s,root+"/preview","POST",bytes,"application/zip")),s.accountId!!,hash,System.currentTimeMillis(),mixed=mixed)
        Prepared(s,c,bytes,p)
    }
    suspend fun import(p:Prepared):Preview=withContext(Dispatchers.IO){
        val s=p.session;val d=p.result;current(s)
        require(!d.already&&d.expiry>System.currentTimeMillis()&&sha(p.bytes)==d.sha){"预检已失效，请重新选择文件"}
        StudyWriteGate.verify(context,s);current(s)
        require(d.expiry>System.currentTimeMillis()){"预检已失效，请重新选择文件"}
        val r=preview(json(request(s,root+"/import","POST",p.bytes,"application/zip",headers=mapOf(
            "X-Private-Package-Sha256" to d.sha,"X-Private-Transfer-Commitment" to d.commitment,"X-Private-Transfer-Preview" to d.token))),
            s.accountId!!,d.sha,System.currentTimeMillis(),false,mixed)
        require(d.sameCommitment(r)){"中心导入回执未确认，请重新预检，不自动重发"}
        r
    }
}