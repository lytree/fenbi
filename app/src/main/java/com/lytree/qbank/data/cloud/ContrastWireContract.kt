package com.lytree.qbank.data.cloud

import org.json.JSONObject
import java.math.BigDecimal

/** M5 contrast_session v1 local structural validation. Cryptographic proof authority is server-only. */
object ContrastWireContract {
    const val ENTITY="contrast_session"
    const val VERSION=1
    private const val MAX_INT=9_007_199_254_740_991L
    private const val MAX_UTC=253_402_300_799_999L

    fun supports(status:JSONObject):Boolean {
        val f=status.optJSONObject("studyFeatures")?:return false
        val versions=f.optJSONObject("entityVersions")?.optJSONArray(ENTITY)?:return false
        val entities=f.optJSONArray("entities")?:return false
        return f.opt("contrastStudy")==true && f.opt("entityFilter")==true && f.optString("scope")=="study-v1" &&
            (0 until versions.length()).any { integer(versions.opt(it),1,1) } &&
            (0 until entities.length()).any { entities.opt(it)==ENTITY }
    }
    private fun integer(value:Any?,min:Long=0,max:Long=MAX_INT):Boolean =
        value is Number && runCatching { BigDecimal(value.toString()).longValueExact() in min..max }.getOrDefault(false)
    private fun text(o:JSONObject,k:String,max:Int,empty:Boolean=false):Boolean =
        (o.opt(k) as? String)?.let { it.length<=max && (empty||it.isNotBlank()) }==true
    private fun hash(o:JSONObject,k:String):Boolean =
        (o.opt(k) as? String)?.let { it.length==64&&it.all { c->c in '0'..'9'||c in 'a'..'f' } }==true
    private fun gid(o:JSONObject,k:String)=text(o,k,36)&&StudyContract.isGid(o.getString(k))
    private fun nullableDuration(o:JSONObject,k:String)=o.has(k)&&(o.isNull(k)||integer(o.opt(k)))
    fun valid(payload:JSONObject):Boolean=runCatching {
        if(payload.toString().toByteArray(Charsets.UTF_8).size>1_048_576||!integer(payload.opt("schemaVersion"),1,1))return false
        if(payload.has("deletedAt"))return payload.length()==2&&integer(payload.opt("deletedAt"),1,MAX_UTC)
        if(!integer(payload.opt("finishedAt"),1,MAX_UTC)||payload.optString("source") !in listOf("legacy","workspace")||
            !gid(payload,"groupGid")||!integer(payload.opt("contentRev"))||!hash(payload,"contentHash"))return false
        val items=payload.getJSONArray("items")
        if(items.length() !in 1..1000)return false
        val ids=HashSet<String>()
        repeat(items.length()) { i->
            val item=items.getJSONObject(i)
            if(!gid(item,"itemId")||!ids.add(item.getString("itemId").lowercase())||
                !text(item,"wordId",160)||!nullableDuration(item,"durationMs")||
                !item.has("correctId")||!item.has("selectedId"))return false
            val snapshot=item.getJSONObject("snapshot")
            if(!hash(snapshot,"proof")||!scopeMatches(payload,item,snapshot))return false
            when(item.optString("mode")) {
                "choice" -> {
                    if(payload.optString("source")!="workspace"||!text(item,"correctId",160)||
                        !text(snapshot,"correctId",160)||item.getString("correctId")!=item.getString("wordId")||
                        item.getString("correctId")!=snapshot.getString("correctId")||!gid(snapshot,"choiceId")||
                        !hash(snapshot,"confirmationHash")||!text(snapshot,"stem",4096)||!text(snapshot,"explanation",4096,true)||
                        snapshot.has("value")||snapshot.has("reveal"))return false
                    if(!item.isNull("selectedId")&&!text(item,"selectedId",160))return false
                    val options=snapshot.getJSONArray("options")
                    if(options.length() !in 2..8)return false
                    val words=linkedMapOf<String,String>()
                    val displays=HashSet<String>()
                    repeat(options.length()) { n->
                        val o=options.getJSONObject(n)
                        if(!text(o,"wordId",160)||!text(o,"text",1024)||words.put(o.getString("wordId"),o.getString("text"))!=null||
                            !displays.add(o.getString("text").trim()))return false
                    }
                    val correct=words[item.getString("correctId")]?:return false
                    if(snapshot.getString("stem").contains(correct.trim()))return false
                    if(!item.isNull("selectedId")&&item.getString("selectedId") !in words)return false
                }
                "self-assessment" -> {
                    if(!item.isNull("correctId")||!item.isNull("selectedId")||!text(snapshot,"word",1024)||
                        snapshot.optString("value") !in listOf("known","unsure")||
                        listOf("options","correctId","confirmationHash","choiceId","stem").any{snapshot.has(it)})return false
                    val reveal=snapshot.getJSONObject("reveal")
                    if(!text(reveal,"wordId",160)||reveal.getString("wordId")!=item.getString("wordId")||
                        !text(reveal,"sourceItemId",160)||!text(reveal,"word",1024)||reveal.getString("word")!=snapshot.getString("word")||
                        !text(reveal,"meaning",16000)||!text(reveal,"comparison",16000,true)||!text(reveal,"collocation",16000,true)||
                        reveal.has("example")&&!reveal.isNull("example")&&!text(reveal,"example",16000,true))return false
                }
                else->return false
            }
        }
        true
    }.getOrDefault(false)

    private fun scopeMatches(payload:JSONObject,item:JSONObject,snapshot:JSONObject):Boolean {
        for(k in listOf("source","contentHash"))if(snapshot.has(k)&&snapshot.opt(k)!=payload.opt(k))return false
        if(snapshot.has("groupGid")&&(!gid(snapshot,"groupGid")||
            !snapshot.getString("groupGid").equals(payload.getString("groupGid"),true)))return false
        if(snapshot.has("contentRev")&&(!integer(snapshot.opt("contentRev"))||
            snapshot.getLong("contentRev")!=payload.getLong("contentRev")))return false
        return !snapshot.has("wordId")||text(snapshot,"wordId",160)&&snapshot.getString("wordId")==item.getString("wordId")
    }
}
