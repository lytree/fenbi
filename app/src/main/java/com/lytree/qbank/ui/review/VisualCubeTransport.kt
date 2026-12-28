package com.lytree.qbank.ui.review

import android.content.Context
import com.lytree.qbank.data.cloud.CloudSync
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction

/** Read-only fixed-path requests to the explicitly signed-in centre. No redirects or cache writes. */
internal object VisualCubeTransport {
    private const val MAX_RESPONSE=128*1024
    suspend fun capability(context:Context,session:CloudSync.Session):Boolean=withContext(Dispatchers.IO) {
        if(CloudSync.load(context)!=session||session.accountId.isNullOrBlank())return@withContext false
        val body=read(session,"/v1/visual-scene-review/status",2048)?:return@withContext false
        CloudSync.load(context)==session&&VisualCubeContract.capable(body)
    }
    suspend fun fetch(context:Context,session:CloudSync.Session,binding:VisualCubeContract.Binding):VisualCubeContract.Scene?=withContext(Dispatchers.IO){
        if(!VisualCubeContract.validBinding(binding)||CloudSync.load(context)!=session||session.accountId.isNullOrBlank())return@withContext null
        val path="/v1/records/"+binding.recordGid+"/questions/"+binding.questionGid+"/visual-scene/cube-net"
        val body=read(session,path,MAX_RESPONSE)?:return@withContext null
        if(CloudSync.load(context)!=session)return@withContext null
        VisualCubeContract.response(body,binding)
    }
    suspend fun capabilities(context:Context,session:CloudSync.Session):Pair<Boolean,Boolean> =withContext(Dispatchers.IO) {
        if(CloudSync.load(context)!=session||session.accountId.isNullOrBlank())return@withContext false to false
        val body=read(session,"/v1/visual-scene-review/status",2048)?:return@withContext false to false
        if(CloudSync.load(context)!=session)return@withContext false to false
        VisualCubeContract.capable(body) to VisualMeshContract.capable(body)
    }
    suspend fun meshCapability(context:Context,session:CloudSync.Session):Boolean=withContext(Dispatchers.IO) {
        if(CloudSync.load(context)!=session||session.accountId.isNullOrBlank())return@withContext false
        val body=read(session,"/v1/visual-scene-review/status",2048)?:return@withContext false
        CloudSync.load(context)==session&&VisualMeshContract.capable(body)
    }
    suspend fun fetchMesh(context:Context,session:CloudSync.Session,binding:VisualCubeContract.Binding):VisualMeshContract.Scene?=withContext(Dispatchers.IO){
        if(!VisualCubeContract.validBinding(binding)||CloudSync.load(context)!=session||session.accountId.isNullOrBlank())return@withContext null
        val path="/v1/records/"+binding.recordGid+"/questions/"+binding.questionGid+"/visual-scene/static-mesh"
        val body=read(session,path,VisualMeshContract.MAX_RESPONSE)?:return@withContext null
        if(CloudSync.load(context)!=session)return@withContext null
        VisualMeshContract.response(body,binding)
    }
    private fun read(session:CloudSync.Session,path:String,max:Int):String?=runCatching{
        val base=URI(session.baseUrl.trimEnd('/'))
        require(base.scheme in listOf("http","https")&&base.host!=null&&base.rawUserInfo==null&&base.rawQuery==null&&base.rawFragment==null)
        val target=URI(base.toString()+path)
        require(target.scheme==base.scheme&&target.host==base.host&&target.port==base.port&&target.rawUserInfo==null&&target.rawQuery==null&&target.rawFragment==null)
        val conn=(target.toURL().openConnection() as HttpURLConnection)
        try{
            conn.requestMethod="GET";conn.instanceFollowRedirects=false;conn.connectTimeout=5000;conn.readTimeout=8000;conn.useCaches=false
            conn.setRequestProperty("Authorization","Bearer "+session.token)
            conn.setRequestProperty("Accept","application/json")
            conn.setRequestProperty("Cache-Control","no-store")
            if(conn.responseCode!=200||conn.contentLengthLong>max||conn.contentType?.substringBefore(';')?.trim()?.lowercase()!="application/json")return null
            val bytes=ByteArrayOutputStream()
            conn.inputStream.use{input->val buffer=ByteArray(4096);while(true){val n=input.read(buffer);if(n<0)break;if(bytes.size()+n>max)return null;bytes.write(buffer,0,n)}}
            Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes.toByteArray())).toString()
        }finally{conn.disconnect()}
    }.getOrNull()
}