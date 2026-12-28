package com.lytree.qbank.data.ai

import android.content.Context
import com.lytree.qbank.R
import com.lytree.qbank.data.db.PrivateQuestionEvidence
import com.lytree.qbank.data.model.*

/** Deliberately narrow first producer: ordinary untimed whole paper, no unsupported objective kinds. */
object PrivateMixedPracticeRules{
    private val nativeTypes=setOf(QuestionType.SINGLE,QuestionType.MULTI,QuestionType.TRUE_FALSE,QuestionType.SUBJECTIVE)
    private val serverTypes=setOf("subjective","single","multi","judge","truefalse")
    fun isMixed(qs:List<Question>)=qs.any{it.type==QuestionType.SUBJECTIVE}&&qs.any{it.type.objective}
    fun choices(q:Question):List<Option> = if(q.type==QuestionType.TRUE_FALSE) listOf(Option("T","正确"),Option("F","错误")) else q.options
    fun supports(qs:List<Question>,cap:PrivatePaperPracticeClient.Capability,mixedEnabled:Boolean):Boolean{
        if(qs.isEmpty()||qs.any{it.gid.isBlank()||!it.score.isFinite()||it.score<=0})return false
        if(qs.all{it.type==QuestionType.SUBJECTIVE})return true
        if(!mixedEnabled||!isMixed(qs)||qs.size !in 2..10||cap.snapshotVersion!=PrivateQuestionEvidence.VERSION||!cap.snapshotTypes.containsAll(serverTypes))return false
        return qs.all{q->q.type in nativeTypes&&(q.type==QuestionType.SUBJECTIVE||
            choices(q).let{opts->opts.size in 2..26 && opts.map{it.key}.distinct().size==opts.size && opts.all{it.key.matches(Regex("[A-Z]"))&&it.text.isNotBlank()}})}
    }
    fun enabled(context:Context)=context.resources.getBoolean(R.bool.private_mixed_practice_native_enabled)
    fun next(q:Question,previous:String,key:String):String{
        val keys=choices(q).map{it.key};require(q.type.objective&&q.type in nativeTypes&&key in keys)
        val prior=previous.split(",").filter{it.isNotEmpty()}.toSet()
        require(prior.all{it in keys})
        return if(q.type==QuestionType.MULTI)keys.filter{it in (if(key in prior)prior-key else prior+key)}.joinToString(",")
        else if(previous==key)"" else key
    }
    fun answerValid(q:Question,value:String):Boolean{
        val keys=choices(q).map{it.key}
        if(value.isBlank())return true
        val v=value.split(",")
        return q.type in nativeTypes&&q.type.objective&&v.all{it in keys}&&v.distinct().size==v.size&&
            (if(q.type==QuestionType.MULTI)v==keys.filter{it in v} else v.size==1)
    }
}