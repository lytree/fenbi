package com.lytree.qbank.ui.exam

import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.method.LinkMovementMethod
import android.text.style.ClickableSpan
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.lytree.qbank.R
import com.lytree.qbank.data.model.*
import org.json.JSONObject

object ClozePassage {
    data class Projection(val chunks:List<String>,val rows:List<ClozeChoiceRow>)
    private val marker=Regex("\\[(\\d+)\\]")
    fun isMarked(q:Question):Boolean=runCatching{JSONObject(q.responseJson).opt("cloze")==true}.getOrDefault(false)
    fun project(q:Question):Projection?=runCatching {
        if(q.type!=QuestionType.FILL)return null
        val rows=ClozeChoiceSpec.parse(JSONObject(q.responseJson))?:return null
        val source=listOf(q.stem,q.material).filter{marker.containsMatchIn(it)}.singleOrNull()?:return null
        val marks=marker.findAll(source).toList()
        if(marks.size!=rows.size||marks.withIndex().any{(i,m)->m.groupValues[1]!=(i+1).toString()})return null
        Projection(marker.split(source),rows)
    }.getOrNull()
    fun compatible(p:Projection,values:List<String>)=values.size<=p.rows.size&&values.withIndex().all{(i,v)->v.isBlank()||p.rows[i].options.any{it.text==v}}
}

class ClozeChoiceView(ctx:Context,p:ClozePassage.Projection,initial:List<String>,night:Boolean,fontScale:Float,locked:()->Boolean,onChange:(List<String>)->Unit):LinearLayout(ctx){
    private val selected=MutableList(p.rows.size){initial.getOrNull(it).orEmpty()}
    private var active=selected.indexOfFirst{it.isBlank()}.coerceAtLeast(0)
    init {
        orientation=VERTICAL;val density=resources.displayMetrics.density
        val fg=ContextCompat.getColor(ctx,if(night)R.color.fb_night_text else R.color.fb_text_body)
        val primary=ContextCompat.getColor(ctx,if(night)R.color.fb_night_primary else R.color.fb_primary)
        val muted=ContextCompat.getColor(ctx,if(night)R.color.fb_night_text_meta else R.color.fb_text_meta)
        val passage=TextView(ctx).apply{setTextColor(fg);textSize=16f*fontScale;movementMethod=LinkMovementMethod.getInstance();setLineSpacing(5*density,1f)}
        val title=TextView(ctx).apply{setTextColor(muted);textSize=13f*fontScale;accessibilityLiveRegion=View.ACCESSIBILITY_LIVE_REGION_POLITE}
        val options=LinearLayout(ctx).apply{orientation=VERTICAL}
        val nav=LinearLayout(ctx).apply{orientation=HORIZONTAL}
        addView(passage);addView(title);addView(options);addView(nav)
        fun button(label:String,on:Boolean=false,enabled:Boolean=true,desc:String?=null,click:()->Unit):TextView=TextView(ctx).apply{
            text=label;contentDescription=desc?:label;isEnabled=enabled;isSelected=on;setTextColor(if(on)primary else fg);textSize=14f*fontScale;minHeight=(48*density).toInt();gravity=android.view.Gravity.CENTER_VERTICAL;setPadding((8*density).toInt(),0,(8*density).toInt(),0);background=GradientDrawable().apply{cornerRadius=6*density;setStroke(density.toInt().coerceAtLeast(1),if(on)primary else ContextCompat.getColor(ctx,if(night)R.color.fb_night_question_divider else R.color.fb_question_divider))};setOnClickListener{if(!locked()&&enabled)click()}
        }
        fun render(){
            val text=SpannableStringBuilder()
            p.chunks.forEachIndexed{i,chunk->text.append(chunk);if(i<p.rows.size){val start=text.length;text.append(selected[i].ifBlank{"[${i+1}]"});text.setSpan(object:ClickableSpan(){override fun onClick(widget:View){if(!locked()){active=i;render()}}},start,text.length,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)}}
            passage.text=text;title.text="第 ${active+1} 空 · ${selected.count{it.isNotBlank()}}/${p.rows.size} 空 · 交卷后统一判分"
            options.removeAllViews();p.rows[active].options.forEachIndexed{i,o->options.addView(button("${('A'.code+i).toChar()}  ${o.text}",selected[active]==o.text,!locked(),"选择 ${o.id}"){selected[active]=o.text;onChange(selected.toList());render()},LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.WRAP_CONTENT))}
            nav.removeAllViews();nav.addView(button("上一空",enabled=active>0&&!locked()){active--;render()});nav.addView(button("清除此空",enabled=selected[active].isNotBlank()&&!locked()){selected[active]="";onChange(selected.toList());render()});nav.addView(button("下一空",enabled=active<p.rows.lastIndex&&!locked()){active++;render()})
        };render()
    }
}
