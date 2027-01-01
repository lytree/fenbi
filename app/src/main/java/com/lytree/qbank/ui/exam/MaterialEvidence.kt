package com.lytree.qbank.ui.exam

import org.json.JSONObject
import java.security.MessageDigest

/** Exact linked range only. This metadata does not participate in judging. */
internal object MaterialEvidence {
    data class Anchor(val start:Int,val end:Int,val quote:String)
    fun verified(gradingJson:String,material:String):Anchor? = runCatching {
        val raw=JSONObject(gradingJson).optJSONObject("materialEvidence") ?: return null
        if(raw.opt("version") != 1 || raw.opt("state")!="linked" || material.length>100000 || !validUnicode(material))return null
        val a=raw.opt("start");val b=raw.opt("end")
        if(a !is Int || b !is Int || a<0 || b>material.length || b<=a || b-a>2000 || splits(material,a) || splits(material,b))return null
        val quote=material.substring(a,b)
        if(quote.isBlank() || raw.opt("quote")!=quote)return null
        val digest=MessageDigest.getInstance("SHA-256").digest(material.toByteArray(Charsets.UTF_8)).joinToString(""){"%02x".format(it.toInt() and 255)}
        if(raw.opt("materialSha256")!=digest)return null
        Anchor(a,b,quote)
    }.getOrNull()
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

