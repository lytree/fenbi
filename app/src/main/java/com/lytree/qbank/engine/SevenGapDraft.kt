package com.lytree.qbank.engine
import android.content.Context
import android.util.AtomicFile
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseItem
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

data class SevenGapProjection(val lefts:List<ResponseItem>,val rights:List<ResponseItem>,val paragraphs:List<String>,val byGap:Map<String,Int>,val fingerprint:String){
    companion object{
        private fun hash(text:String)=MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString(""){"%02x".format(it)}
        fun identity(vararg parts:String)=hash(JSONArray(parts.toList()).toString())
        fun from(q:Question):SevenGapProjection?{
            if(q.type!=QuestionType.MATCH)return null
            val l=AuthoredStructuredItems.read(q.responseJson,"lefts","match",true);val r=AuthoredStructuredItems.read(q.responseJson,"rights","match")
            if(l.size!=5||r.size!=7||(l+r).any{!it.id.matches(Regex("[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}"))})return null
            val paragraphs=q.material.split(Regex("\r?\n"));val seen=mutableListOf<Pair<Int,Int>>()
            paragraphs.forEachIndexed{i,p->Regex("""\[([1-5])\]""").findAll(p).forEach{seen.add(it.groupValues[1].toInt() to i)}}
            if(seen.map{it.first}!=(1..5).toList())return null
            val fingerprint=identity(q.stem,q.material,JSONArray(l.map{JSONArray(listOf(it.id,it.text))}).toString(),JSONArray(r.map{JSONArray(listOf(it.id,it.text))}).toString())
            return SevenGapProjection(l,r,paragraphs,l.mapIndexed{i,v->v.id to seen[i].second}.toMap(),fingerprint)
        }
    }
}
data class SevenGapScratch(val fingerprint:String,val gap:String,val full:Boolean=false,val excluded:Map<String,Set<String>> = emptyMap()){
    fun verified(p:SevenGapProjection):SevenGapScratch{
        if(fingerprint!=p.fingerprint)return empty(p)
        val rights=p.rights.map{it.id}.toSet();return copy(gap=gap.takeIf{g->p.lefts.any{it.id==g}}?:p.lefts.first().id,excluded=p.lefts.associate{l->l.id to (excluded[l.id].orEmpty() intersect rights)})
    }
    fun json()=JSONObject().put("fingerprint",fingerprint).put("gap",gap).put("full",full).put("excluded",JSONObject().apply{excluded.forEach{(k,v)->put(k,JSONArray(v.toList()))}})
    companion object{
        fun empty(p:SevenGapProjection)=SevenGapScratch(p.fingerprint,p.lefts.first().id)
        fun parse(value:String):SevenGapScratch?=runCatching{val j=JSONObject(value);val e=j.getJSONObject("excluded");SevenGapScratch(j.getString("fingerprint"),j.getString("gap"),j.getBoolean("full"),e.keys().asSequence().associateWith{k->val a=e.getJSONArray(k);(0 until a.length()).map{a.getString(it)}.toSet()})}.getOrNull()
    }
}
/** Local-only no-backup scratch, explicitly excluded from AnswerState and sync. */
internal class SevenGapScratchStore(context:Context,session:String,record:Long){
    private val root=File(context.noBackupFilesDir,"seven-gap-scratch-v1")
    private val prefix=if(session.isNotBlank()&&record>0)SevenGapProjection.identity(session,record.toString()) else ""
    private fun file(q:Question,p:SevenGapProjection):AtomicFile?{
        if(prefix.isEmpty()||q.gid.isBlank())return null
        return AtomicFile(File(root,prefix+"-"+SevenGapProjection.identity(q.gid,p.fingerprint)+".json"))
    }
    fun load(q:Question,p:SevenGapProjection):SevenGapScratch?=runCatching{val f=file(q,p)?:return null;val value=f.openRead().use{it.readBytes()};if(value.size>64*1024)return null;SevenGapScratch.parse(value.toString(Charsets.UTF_8))?.verified(p)}.getOrNull()
    fun save(q:Question,p:SevenGapProjection,value:SevenGapScratch){val f=file(q,p)?:return;root.mkdirs();val stream=f.startWrite();try{stream.write(value.verified(p).json().toString().toByteArray(Charsets.UTF_8));f.finishWrite(stream)}catch(e:Exception){f.failWrite(stream);throw e}}
    fun clear(){if(prefix.isNotEmpty())root.listFiles()?.filter{it.name.startsWith(prefix+"-")}?.forEach{it.delete()}}
}
