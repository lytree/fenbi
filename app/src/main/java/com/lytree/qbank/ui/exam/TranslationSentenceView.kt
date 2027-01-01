package com.lytree.qbank.ui.exam

import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.TextWatcher
import android.view.ViewGroup
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.lytree.qbank.R
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import org.json.JSONObject

/** Source-only projection; no inference from a reference answer. */
object TranslationSentences {
    data class Source(val id:String,val text:String)
    private val blockPattern=Regex("^【句:([A-Za-z][A-Za-z0-9_-]{0,31})\\|([1-9][0-9]{0,8})】\n")
    private const val tail="【翻译结束】"
    fun source(q:Question):List<Source>? = runCatching {
        if(q.type!=QuestionType.SUBJECTIVE)return null
        val o=JSONObject(q.responseJson)
        if(o.opt("version")!=1||o.optString("kind")!="longText"||o.optString("taskKind")!="translation"||o.optBoolean("gridPaper"))return null
        val items=parseConfig(o)?:return null
        if(items.any{!q.stem.contains(it.text)&&!q.material.contains(it.text)})return null
        items
    }.getOrNull()
    fun parseConfig(o:JSONObject):List<Source>? = com.lytree.qbank.data.model.ResponseSpec.parseTranslationItems(o)?.map{Source(it.id,it.text)}
    private fun head(items:List<Source>):String {
        var hash=14695981039346656037UL
        val source=items.joinToString(""){"${it.id.length}:${it.id}${it.text.length}:${it.text}"}
        source.forEach{hash=(hash xor it.code.toULong())*1099511628211UL}
        return "【逐句翻译:v1:${hash.toString(16).padStart(16,'0')}】\n"
    }
    fun answer(items:List<Source>,parts:Map<String,String>):String {
        val blocks=items.mapNotNull{item->parts[item.id]?.takeIf{it.isNotBlank()}?.let{"【句:${item.id}|${it.length}】\n$it\n"}}
        return if(blocks.isEmpty())"" else head(items)+blocks.joinToString("")+tail
    }
    fun draft(items:List<Source>,text:String):Map<String,String>?{
        if(text.isBlank())return emptyMap()
        val start=head(items);if(!text.startsWith(start)||!text.endsWith(tail))return null
        val parts=linkedMapOf<String,String>();var pos=start.length;val end=text.length-tail.length
        while(pos<end){val m=blockPattern.find(text.substring(pos))?:return null;val id=m.groupValues[1];val len=m.groupValues[2].toIntOrNull()?:return null;if(items.none{it.id==id}||parts.containsKey(id))return null;pos+=m.value.length;if(len>=end-pos||text[pos+len]!='\n')return null;parts[id]=text.substring(pos,pos+len);pos+=len+1}
        return parts.takeIf{pos==end&&answer(items,it)==text}
    }
    fun readable(q:Question,text:String):String? {
        val items=source(q)?:return null;val parts=draft(items,text)?:return null;if(text.isBlank())return null
        return items.mapIndexed{i,item->"第 "+(i+1)+" 句："+(parts[item.id]?:"未作答")}.joinToString("\n")
    }
    /** Caller supplies verified frozen source only; retain exact learner text and missing sentences. */
    fun concordance(q:Question,text:String):String? {
        val items=source(q)?:return null;val parts=draft(items,text)?:return null;if(text.isBlank())return null
        return items.mapIndexed{i,item->"第 ${i+1} 句\n原文：${item.text}\n译文：${parts[item.id]?:"未作答"}"}.joinToString("\n\n")
    }
    fun content(items:List<Source>,parts:Map<String,String>)=items.joinToString("\n"){parts[it.id].orEmpty()}
}

class TranslationSentenceView(ctx:Context,items:List<TranslationSentences.Source>,initial:Map<String,String>,rules:LongTextRules,night:Boolean,fontScale:Float,readOnly:Boolean,locked:()->Boolean,onChange:(String)->Unit):LinearLayout(ctx){
    private val values=initial.toMutableMap()
    init {
        orientation=VERTICAL;val density=resources.displayMetrics.density
        val fg=ContextCompat.getColor(ctx,if(night)R.color.fb_night_text else R.color.fb_text_body)
        val meta=ContextCompat.getColor(ctx,if(night)R.color.fb_night_text_meta else R.color.fb_text_meta)
        val bg=ContextCompat.getColor(ctx,if(night)R.color.fb_night_note_bg else R.color.fb_note_bg)
        val border=ContextCompat.getColor(ctx,if(night)R.color.fb_night_question_divider else R.color.fb_question_divider)
        val count=TextView(ctx).apply{setTextColor(meta);textSize=12f*fontScale;contentDescription="当前计数"}
        fun updateCount(){val status=rules.status(TranslationSentences.content(items,values));count.text="逐句翻译 · ${items.count{!values[it.id].isNullOrBlank()}}/${items.size} 句 · "+LongTextAnswer.progressText(rules,status)+LongTextAnswer.warningText(rules,status)?.let{" · "+it}.orEmpty()}
        items.forEachIndexed{index,item->
            addView(TextView(ctx).apply{text="${index+1}. ${item.text}";textSize=15f*fontScale;setTextColor(fg);setPadding(0,(8*density).toInt(),0,(4*density).toInt())})
            val edit=EditText(ctx).apply{setText(values[item.id].orEmpty());setTextColor(fg);hint="写下本句译文";setHintTextColor(meta);textSize=16f*fontScale;minLines=2;inputType=android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE;contentDescription="第 ${index+1} 句译文";isEnabled=!readOnly;setPadding((10*density).toInt(),(8*density).toInt(),(10*density).toInt(),(8*density).toInt());background=GradientDrawable().apply{cornerRadius=8*density;setColor(bg);setStroke(density.toInt().coerceAtLeast(1),border)}}
            addView(edit,LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.WRAP_CONTENT))
            if(!readOnly)edit.addTextChangedListener(object:TextWatcher{
                var rollback=false
                override fun beforeTextChanged(s:CharSequence?,start:Int,count:Int,after:Int)=Unit
                override fun onTextChanged(s:CharSequence?,start:Int,before:Int,count:Int)=Unit
                override fun afterTextChanged(s:Editable?){if(rollback)return;val value=s?.toString().orEmpty();val prior=values[item.id].orEmpty();val next=values.toMutableMap().apply{put(item.id,value)}
                    if(locked()||!LongTextAnswer.acceptsEdit(TranslationSentences.content(items,values),TranslationSentences.content(items,next),rules)){
                        rollback=true;edit.setText(prior);edit.setSelection(prior.length);rollback=false;return
                    }
                    values[item.id]=value;onChange(TranslationSentences.answer(items,values));updateCount()
                }
            })
        };addView(count);updateCount()
    }
}
