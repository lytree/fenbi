package com.lytree.qbank.ui.exam

import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import org.json.JSONObject

/** Only explicit frozen question rules; do not guess missing historical paper-level defaults. */
object WritingWordReview {
    private fun explicitSpec(q:Question):JSONObject? = runCatching{JSONObject(q.responseJson)}.getOrNull()
    fun describe(q:Question,text:String,hasSnapshot:Boolean):String? {
        if(!hasSnapshot||q.type!=QuestionType.SUBJECTIVE)return null
        val spec=explicitSpec(q)?:return null
        if(spec.optString("kind")!="longText"||spec.optString("taskKind")!="essay"||spec.optString("countUnit")!="words")return null
        val rules=LongTextRules.forQuestion(q);val status=rules.status(text)
        val limits=buildList{
            if(rules.minChars>0)add("最少 ${rules.minChars} 词")
            if(rules.maxChars>0)add("最多 ${rules.maxChars} 词")
            if(rules.recommendedChars>0)add("建议 ${rules.recommendedChars} 词")
        }.joinToString(" · ")
        val advice=when{
            text.isBlank()->"未作答"
            status.overMax->"超出上限 ${status.count-rules.maxChars} 词"
            status.belowMin->"距最低还差 ${rules.minChars-status.count} 词"
            rules.minChars>0||rules.maxChars>0->"符合词数范围"
            else->""
        }
        return listOf("实际词数 ${status.count} 词",limits,advice).filter{it.isNotBlank()}.joinToString(" · ")
    }
    data class Count(val words:Int=0,val chars:Int=0,val unknown:Boolean=false,val usesWords:Boolean=false,val usesChars:Boolean=false)
    /** The subject summary previously counted every UTF-16 unit, including translation framing. */
    fun summarize(q:Question,text:String,hasSnapshot:Boolean):Count {
        val framed=text.startsWith("【逐句翻译:v1:")
        val content=if(framed){
            if(!hasSnapshot)return Count(unknown=true)
            val items=TranslationSentences.source(q)?:return Count(unknown=true)
            val parts=TranslationSentences.draft(items,text)?:return Count(unknown=true)
            TranslationSentences.content(items,parts)
        }else text
        val words=hasSnapshot&&explicitSpec(q)?.optString("countUnit")=="words"
        return if(words)Count(words=LongTextAnswer.countWords(content),usesWords=true)
        else Count(chars=content.length,usesChars=true)
    }
}
