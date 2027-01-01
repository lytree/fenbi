package com.lytree.qbank.data.cloud
import org.json.JSONObject

data class EssayNoticeFields(val title:String="",val salutation:String="",val body:String="",val signature:String=""){
    val text get()=listOf(title,salutation,body,signature).joinToString("\n")
    fun json()=JSONObject().put("title",title).put("salutation",salutation).put("body",body).put("signature",signature)
    companion object{
        const val FORMAT="notice-v1"
        fun verified(value:Any?,text:String):EssayNoticeFields?{
            val j=value as? JSONObject?:return null
            return runCatching{
                require(j.keys().asSequence().toSet()==setOf("title","salutation","body","signature"))
                EssayNoticeFields(j.get("title") as String,j.get("salutation") as String,j.get("body") as String,j.get("signature") as String).takeIf{it.text==text}
            }.getOrNull()
        }
    }
}
