package com.lytree.qbank.ui.exam

import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.text.Editable
import android.text.TextWatcher
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.lytree.qbank.R
import com.lytree.qbank.data.model.PoemInlineSpec

/** Plain verse and actual native text fields in one wrapping reading flow. */
class PoemInlineView(ctx:Context,p:PoemInlineSpec.Projection,initial:List<String>,night:Boolean,fontScale:Float,locked:()->Boolean,onChange:(List<String>)->Unit):LinearLayout(ctx) {
    private val fields=ArrayList<EditText>()
    private val values=MutableList(p.ids.size){initial.getOrNull(it).orEmpty()}
    private var active=0
    init {
        orientation=VERTICAL
        val density=resources.displayMetrics.density
        val fg=ContextCompat.getColor(ctx,if(night)R.color.fb_night_text else R.color.fb_text_body)
        val muted=ContextCompat.getColor(ctx,if(night)R.color.fb_night_text_meta else R.color.fb_text_meta)
        val passage=VerseFlow(ctx)
        val status=TextView(ctx).apply{setTextColor(muted);textSize=12f*fontScale;accessibilityLiveRegion=View.ACCESSIBILITY_LIVE_REGION_POLITE}
        val nav=VerseFlow(ctx)
        fun progress(){status.text="已填 ${values.count{it.isNotBlank()}}/${p.ids.size} 空"}
        fun focus(i:Int){if(!locked())fields.getOrNull(i)?.requestFocus()}
        fun text(content:String){content.split('\n').forEachIndexed{index,line->
            if(index>0)passage.addView(VerseBreak(ctx))
            if(line.isNotEmpty())passage.addView(TextView(ctx).apply{text=line;setTextColor(fg);textSize=16f*fontScale;setLineSpacing(4*density,1f)})
        }}
        p.chunks.forEachIndexed{i,chunk->
            text(chunk)
            if(i<p.ids.size){
                val input=EditText(ctx).apply{
                    setSingleLine(true);setTextColor(fg);textSize=16f*fontScale;hint="第 ${i+1} 空";contentDescription="第 ${i+1} 空答案"
                    minHeight=(48*density).toInt();layoutParams=ViewGroup.LayoutParams((132*density).toInt(),ViewGroup.LayoutParams.WRAP_CONTENT)
                    setText(values[i]);isEnabled=!locked();imeOptions=if(i<p.ids.lastIndex)EditorInfo.IME_ACTION_NEXT else EditorInfo.IME_ACTION_DONE
                    setOnFocusChangeListener{_,has->if(has)active=i}
                    setOnEditorActionListener{_,action,_->if(action==EditorInfo.IME_ACTION_NEXT){focus(i+1);true}else false}
                    addTextChangedListener(object:TextWatcher{
                        override fun beforeTextChanged(s:CharSequence?,start:Int,count:Int,after:Int)=Unit
                        override fun onTextChanged(s:CharSequence?,start:Int,before:Int,count:Int)=Unit
                        override fun afterTextChanged(s:Editable?){if(!locked()){values[i]=s?.toString().orEmpty();progress();onChange(values.toList())}}
                    })
                }
                fields+=input;passage.addView(input)
            }
        }
        fun button(label:String,action:()->Unit)=TextView(ctx).apply{
            text=label;contentDescription=label;setTextColor(fg);textSize=14f*fontScale;minHeight=(48*density).toInt();gravity=android.view.Gravity.CENTER_VERTICAL;setPadding((10*density).toInt(),0,(10*density).toInt(),0);isEnabled=!locked();setOnClickListener{if(!locked())action()}
        }
        nav.addView(button("上一空"){focus((active-1).coerceAtLeast(0))});nav.addView(button("定位漏空"){values.indexOfFirst{it.isBlank()}.takeIf{it>=0}?.let(::focus)});nav.addView(button("下一空"){focus((active+1).coerceAtMost(p.ids.lastIndex))})
        addView(passage);addView(nav);addView(status);progress()
    }
    private class VerseBreak(ctx:Context):View(ctx)
    private class VerseFlow(ctx:Context):ViewGroup(ctx){
        private data class Pos(val x:Int,val y:Int)
        private val positions=ArrayList<Pos>()
        override fun generateDefaultLayoutParams()=LayoutParams(LayoutParams.WRAP_CONTENT,LayoutParams.WRAP_CONTENT)
        override fun onMeasure(widthMeasureSpec:Int,heightMeasureSpec:Int){
            val width=MeasureSpec.getSize(widthMeasureSpec).coerceAtLeast(1)
            positions.clear();var x=0;var y=0;var h=0;val space=(4*resources.displayMetrics.density).toInt()
            for(i in 0 until childCount){
                val c=getChildAt(i)
                if(c is VerseBreak){positions+=Pos(0,y);c.measure(MeasureSpec.makeMeasureSpec(0,MeasureSpec.EXACTLY),MeasureSpec.makeMeasureSpec(0,MeasureSpec.EXACTLY));y+=h.coerceAtLeast((20*resources.displayMetrics.density).toInt());x=0;h=0;continue}
                val w=c.layoutParams.width
                val childSpec=if(w>0)MeasureSpec.makeMeasureSpec(w.coerceAtMost(width),MeasureSpec.EXACTLY)else MeasureSpec.makeMeasureSpec(width,MeasureSpec.AT_MOST)
                c.measure(childSpec,MeasureSpec.makeMeasureSpec(0,MeasureSpec.UNSPECIFIED))
                if(x>0&&x+c.measuredWidth>width){y+=h+space;x=0;h=0}
                positions+=Pos(x,y);x+=c.measuredWidth+space;h=maxOf(h,c.measuredHeight)
            }
            setMeasuredDimension(resolveSize(width,widthMeasureSpec),resolveSize(y+h,heightMeasureSpec))
        }
        override fun onLayout(changed:Boolean,l:Int,t:Int,r:Int,b:Int){for(i in 0 until childCount){val c=getChildAt(i);val p=positions[i];c.layout(p.x,p.y,p.x+c.measuredWidth,p.y+c.measuredHeight)}}
    }
}
