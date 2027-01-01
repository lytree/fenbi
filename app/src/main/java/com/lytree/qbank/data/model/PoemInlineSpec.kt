package com.lytree.qbank.data.model

import org.json.JSONObject

object PoemInlineSpec {
    private val idPattern=Regex("[A-Za-z][A-Za-z0-9_-]{0,31}")
    private val marker=Regex("\\[(\\d+)\\]")
    data class Projection(val chunks:List<String>,val ids:List<String>)
    fun parse(o:JSONObject):String? {
        val p=o.optJSONObject("poemInline")?:return null
        if(p.keys().asSequence().toSet()!=setOf("version","source","fingerprint")||p.opt("version")!=1||p.optString("source")!="stem")return null
        val hash=p.opt("fingerprint") as? String?:return null
        val raw=o.optJSONArray("blankIds")?:return null
        val ids=(0 until raw.length()).map{raw.opt(it) as? String?:return null}
        if(o.opt("version")!=1||o.optString("kind")!="blanks"||o.opt("cloze")==true||ids.size !in 1..30||o.opt("expectedCount")!=ids.size||ids.any{!idPattern.matches(it)}||ids.toSet().size!=ids.size||!Regex("[a-f0-9]{16}").matches(hash))return null
        return hash
    }
    fun project(q:Question):Projection?=runCatching{
        if(q.type!=QuestionType.FILL||q.material.isNotBlank())return null
        val o=JSONObject(q.responseJson);val hash=parse(o)?:return null
        val raw=o.getJSONArray("blankIds");val ids=(0 until raw.length()).map{raw.getString(it)}
        val marks=marker.findAll(q.stem).toList()
        if(marks.size!=ids.size||marks.withIndex().any{(i,m)->m.groupValues[1]!=(i+1).toString()}||hash!=fingerprint(q.stem,ids))return null
        Projection(marker.split(q.stem),ids)
    }.getOrNull()
    fun fingerprint(stem:String,ids:List<String>):String {
        val text=stem.length.toString()+":"+stem+ids.joinToString(""){it.length.toString()+":"+it}
        var n=14695981039346656037uL
        for(c in text)n=(n xor c.code.toULong())*1099511628211uL
        return n.toString(16).padStart(16,'0')
    }
}
