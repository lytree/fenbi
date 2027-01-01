package com.lytree.qbank.data.model

import org.json.JSONObject

/** Only author-supplied candidates, with explicit ordered stable blanks. */
data class ClozeChoiceRow(val blankId:String,val options:List<ResponseItem>)
object ClozeChoiceSpec {
    private val idPattern=Regex("^[A-Za-z][A-Za-z0-9_-]{0,31}$")
    fun parse(o:JSONObject):List<ClozeChoiceRow>? {
        if(o.opt("version")!=1||o.optString("kind")!="blanks"||o.opt("cloze")!=true)return null
        val ids=o.optJSONArray("blankIds")?:return null;val rows=o.optJSONArray("clozeChoices")?:return null
        if(ids.length() !in 2..30||rows.length()!=ids.length()||o.opt("expectedCount")!=ids.length())return null
        val unique=mutableSetOf<String>();val result=mutableListOf<ClozeChoiceRow>()
        for(i in 0 until ids.length()){
            val id=ids.opt(i) as? String?:return null;if(!idPattern.matches(id)||!unique.add(id))return null
            val row=rows.optJSONObject(i)?:return null;if(row.opt("blankId")!=id)return null;val opts=row.optJSONArray("options")?:return null
            if(opts.length() !in 2..12)return null
            val optionIds=mutableSetOf<String>();val optionTexts=mutableSetOf<String>();val options=mutableListOf<ResponseItem>()
            for(j in 0 until opts.length()){
                val opt=opts.optJSONObject(j)?:return null;val oid=opt.opt("id") as? String?:return null;val text=opt.opt("text") as? String?:return null
                if(!idPattern.matches(oid)||!optionIds.add(oid)||text.isBlank()||text!=text.trim()||text.length>400||text.any{it=='|'||it=='\r'||it=='\n'}||!optionTexts.add(text))return null
                options.add(ResponseItem(oid,text))
            };result.add(ClozeChoiceRow(id,options))
        };return result
    }
}
