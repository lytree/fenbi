package com.lytree.qbank.ui.exam

import org.json.JSONObject
import java.security.MessageDigest

/** Exact linked range only. This metadata does not participate in judging. */
internal object MaterialEvidence {
    data class Anchor(val start:Int,val end:Int,val quote:String)
    fun verified(gradingJson:String,material:String):Anchor?=verifiedAll(gradingJson,material).firstOrNull()
    fun verifiedAll(gradingJson:String,material:String):List<Anchor> = runCatching {
        val raw=JSONObject(gradingJson).optJSONObject("materialEvidence") ?: return emptyList()
        if(material.length>100000 || !validUnicode(material))return emptyList()
        val digest=MessageDigest.getInstance("SHA-256").digest(material.toByteArray(Charsets.UTF_8)).joinToString(""){"%02x".format(it.toInt() and 255)}
        when(raw.opt("version")){
            1 -> listOfNotNull(check(raw,material,digest))
            2 -> {
                val refs=raw.optJSONArray("refs")?:return emptyList()
                if(refs.length() !in 1..64)return emptyList()
                val ids=HashSet<String>()
                val result=ArrayList<Anchor>()
                for(i in 0 until refs.length()){
                    val row=refs.optJSONObject(i)?:return emptyList()
                    val id=row.opt("id") as? String?:return emptyList()
                    if(!id.matches(Regex("[A-Za-z0-9_-]{1,64}"))||!ids.add(id))return emptyList()
                    if(row.opt("state")=="pending"&&row.keys().asSequence().any{it!="id"&&it!="state"})return emptyList()
                    check(row,material,digest)?.let(result::add)
                }
                result
            }
            else -> emptyList()
        }
    }.getOrDefault(emptyList())
    private fun check(raw:JSONObject,material:String,digest:String):Anchor?{
        if(raw.opt("state")!="linked")return null
        val a=raw.opt("start");val b=raw.opt("end")
        if(a !is Int || b !is Int || a<0 || b>material.length || b<=a || b-a>2000 || splits(material,a) || splits(material,b))return null
        val quote=material.substring(a,b)
        if(quote.isBlank() || raw.opt("quote")!=quote||raw.opt("materialSha256")!=digest)return null
        return Anchor(a,b,quote)
    }
    private fun validUnicode(s:String):Boolean {
        var i=0
        while(i<s.length){
            val c=s[i++]
            if(Character.isHighSurrogate(c)){
                if(i>=s.length || !Character.isLowSurrogate(s[i++]))return false
            } else if(Character.isLowSurrogate(c))return false
        }
        return true
    }
    private fun splits(text:String,at:Int)=at>0&&at<text.length&&Character.isHighSurrogate(text[at-1])&&Character.isLowSurrogate(text[at])
}
