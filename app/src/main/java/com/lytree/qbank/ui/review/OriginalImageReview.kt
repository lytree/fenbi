package com.lytree.qbank.ui.review

import android.app.Dialog
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.graphics.drawable.RippleDrawable
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.util.Base64
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.*
import androidx.core.content.ContextCompat
import com.lytree.qbank.R
import com.lytree.qbank.data.media.MediaCache
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.ui.render.MaterialRenderer
import kotlinx.coroutines.*
import java.io.ByteArrayInputStream
import java.io.InputStream
import kotlin.math.*

/** G1: original-image review only. No record/answer/ink/cache writes; memory state dies on dismiss. */
object OriginalImageReview {
    private val uuidRef = Regex("^/v1/files/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$")
    private val embeddedRef = Regex("^data:image/(?:png|jpe?g|gif|webp|bmp);base64,[A-Za-z0-9+/=\\r\\n]+$", RegexOption.IGNORE_CASE)
    private const val MAX_BYTES = 24 * 1024 * 1024

    fun allowed(record: ExamRecord) = record.isDone && record.submittedAt > 0 &&
        record.hasQuestionSnapshot && record.contentFingerprint.matches(Regex("^[a-fA-F0-9]{64}$"))

    internal fun trusted(src: String): Boolean =
        uuidRef.matches(src) || (src.length <= 32_000_000 && embeddedRef.matches(src))

    data class Sources(val list: List<String>, val missing:Boolean)
    fun sources(q: Question): Sources {
        val refs = MaterialRenderer.splitInline(q.stem).images.map { it.src } +
            q.options.flatMap { MaterialRenderer.splitOption(it.text).images }.map { it.src }
        return Sources(refs.filter(::trusted).distinct().take(20), refs.any { !trusted(it) } || refs.size > 20)
    }

    private fun decode(context: Context, source: String): Bitmap? = runCatching {
        if (!trusted(source)) return null
        val id = uuidRef.matchEntire(source)?.groupValues?.get(1)
        val data = if (id == null) Base64.decode(source.substringAfter(','), Base64.DEFAULT)
            .takeIf { it.size in 1..MAX_BYTES } ?: return null else null
        val file = if (id != null) MediaCache.cachedFile(context, id)
            ?.takeIf { it.length() in 1..MAX_BYTES.toLong() } ?: return null else null
        fun stream(): InputStream = if (data != null) ByteArrayInputStream(data) else file!!.inputStream()
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        stream().use { BitmapFactory.decodeStream(it,null,bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0 ||
            bounds.outWidth.toLong()*bounds.outHeight > 64_000_000L ||
            bounds.outMimeType !in listOf("image/png","image/jpeg","image/gif","image/webp","image/bmp","image/x-ms-bmp")) return null
        var sample = 1
        while (max(bounds.outWidth,bounds.outHeight)/sample > 1600) sample *= 2
        stream().use { BitmapFactory.decodeStream(it,null,BitmapFactory.Options().apply{
            inSampleSize=sample; inPreferredConfig=Bitmap.Config.ARGB_8888
        }) }
    }.getOrNull()

    internal data class Point(val x:Float,val y:Float)
    internal data class Crop(val x:Float=0f,val y:Float=0f,val w:Float=1f,val h:Float=1f)
    internal data class State(
        val crop:Crop=Crop(),val turns:Int=0,val flipX:Boolean=false,val flipY:Boolean=false,
        val overlay:Int=-1,val opacity:Float=.45f,val dx:Float=0f,val dy:Float=0f,
        val marks:List<List<Point>> = emptyList(),
    )
    private fun rotate(p:Point,turns:Int): Point = when ((turns%4+4)%4){
        1 -> Point(1f-p.y,p.x);2 -> Point(1f-p.x,1f-p.y);3 -> Point(p.y,1f-p.x);else -> p
    }
    internal fun project(p:Point,s:State):Point {
        val x=(p.x-s.crop.x)/s.crop.w;val y=(p.y-s.crop.y)/s.crop.h
        return rotate(Point(if(s.flipX)1f-x else x,if(s.flipY)1f-y else y),s.turns)
    }
    internal fun unproject(p:Point,s:State):Point{
        val q=rotate(p,-s.turns);val c=s.crop
        return Point(c.x+(if(s.flipX)1f-q.x else q.x)*c.w,c.y+(if(s.flipY)1f-q.y else q.y)*c.h)
    }
    internal fun crop(a:Point,b:Point,s:State):Crop?{
        val p=unproject(a,s);val q=unproject(b,s)
        val x=min(p.x,q.x).coerceIn(0f,1f);val y=min(p.y,q.y).coerceIn(0f,1f)
        val w=max(p.x,q.x).coerceIn(0f,1f)-x;val h=max(p.y,q.y).coerceIn(0f,1f)-y
        return if(w>=.025f&&h>=.025f)Crop(x,y,w,h) else null
    }
    internal class History{
        private val past=ArrayDeque<State>();private val future=ArrayDeque<State>()
        var state=State();private set
        val canUndo get()=past.isNotEmpty()
        val canRedo get()=future.isNotEmpty()
        fun change(next:State){past.addLast(state);if(past.size>40)past.removeFirst();future.clear();state=next}
        fun undo(){if(canUndo){future.addLast(state);state=past.removeLast()}}
        fun redo(){if(canRedo){past.addLast(state);state=future.removeLast()}}
    }

    fun show(context:Context, questionNo:Int, sources: Sources, night:Boolean=false) {
        if(sources.list.isEmpty())return
        val dialog=Dialog(context)
        val scope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
        var loadJob:Job?=null
        var history=History()
        var baseIndex=0
        var closed=false
        var busy=false
        var settingChoices=false
        val loaded=mutableMapOf<Int,Bitmap>()
        fun palette(day:Int,dark:Int)=ContextCompat.getColor(context,if(night)dark else day)
        val titleColor=palette(R.color.fb_text_title,R.color.fb_night_text)
        val bodyColor=palette(R.color.fb_text_secondary,R.color.fb_night_text_body)
        val cardColor=palette(R.color.fb_card_bg,R.color.fb_night_card)
        val borderColor=palette(R.color.fb_border,R.color.fb_night_border_strong)
        val accent=palette(R.color.fb_primary,R.color.fb_night_primary)
        val selectedColor=palette(R.color.fb_primary_bg,R.color.fb_night_primary_bg)
        fun control(label:String):Button=Button(context).apply{
            text=label;isAllCaps=false;textSize=14f;minHeight=dp(context,44);minimumHeight=dp(context,44);minWidth=dp(context,60)
            setPadding(dp(context,10),dp(context,4),dp(context,10),dp(context,4));stateListAnimator=null;elevation=0f
            fun shape(fill:Int,border:Int)=GradientDrawable().apply{cornerRadius=dp(context,8).toFloat();setColor(fill);setStroke(dp(context,1),border)}
            val states=StateListDrawable().apply{
                addState(intArrayOf(android.R.attr.state_selected),shape(selectedColor,accent))
                addState(intArrayOf(),shape(cardColor,borderColor))
            }
            background=RippleDrawable(ColorStateList.valueOf(selectedColor),states,null)
            backgroundTintList=null
            setTextColor(ColorStateList(arrayOf(intArrayOf(-android.R.attr.state_enabled),intArrayOf(android.R.attr.state_selected),intArrayOf()),intArrayOf(palette(R.color.fb_text_placeholder,R.color.fb_night_text_disabled),accent,titleColor)))
        }
        val root=LinearLayout(context).apply {orientation=LinearLayout.VERTICAL;setPadding(dp(context,10),dp(context,10),dp(context,10),dp(context,10));setBackgroundColor(cardColor)}
        val title=TextView(context).apply{text="第 $questionNo 题 · 原图复盘";textSize=19f;setTextColor(titleColor);setTypeface(typeface,android.graphics.Typeface.BOLD)}
        val header=LinearLayout(context).apply{gravity=Gravity.CENTER_VERTICAL}
        header.addView(title,LinearLayout.LayoutParams(0,ViewGroup.LayoutParams.WRAP_CONTENT,1f))
        val exit=control("关闭").apply{setOnClickListener{dialog.dismiss()}}
        header.addView(exit);root.addView(header)
        root.addView(TextView(context).apply{text="临时复盘，关闭即清空，不修改答案、学习批注或成绩。"+if(sources.missing)"部分原图无法验证。" else "";textSize=12f;setTextColor(bodyColor)})
        val message=TextView(context).apply{visibility=View.GONE;setTextColor(bodyColor)}
        val toolRows=mutableListOf<LinearLayout>()
        repeat(3){
            val row=LinearLayout(context).apply{gravity=Gravity.CENTER_VERTICAL}
            root.addView(HorizontalScrollView(context).apply{isFillViewport=false;addView(row)})
            toolRows.add(row)
        }
        val canvas=ReviewCanvas(context,accent).apply{setBackgroundColor(palette(R.color.fb_page_bg,R.color.fb_night_sheet_bg))}
        root.addView(message)
        root.addView(canvas,LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,0,1f))
        val controls=mutableListOf<View>()
        var refresh:()->Unit={}
        fun change(next:State){history.change(next);refresh()}
        fun button(row:Int,label:String,block:()->Unit):Button{
            val b=control(label).apply{setOnClickListener{block()}}
            controls.add(b);toolRows[row].addView(b,LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,dp(context,44)).apply{setMargins(dp(context,3),dp(context,3),dp(context,3),dp(context,3))});return b
        }
        fun spinner(row:Int,label:String,list:List<String>):Spinner{
            toolRows[row].addView(TextView(context).apply{text=label;setTextColor(bodyColor)})
            val spinner=Spinner(context).apply{
                contentDescription=label
                adapter=object:ArrayAdapter<String>(context,android.R.layout.simple_spinner_dropdown_item,list){
                    override fun getView(position:Int,convertView:View?,parent:ViewGroup):View=super.getView(position,convertView,parent).also{(it as? TextView)?.setTextColor(titleColor)}
                }
            }
            toolRows[row].addView(spinner);controls.add(spinner);return spinner
        }
        val base=spinner(0,"题图",sources.list.mapIndexed{i,_->"图 "+(i+1)})
        button(0,"旋转90°"){change(history.state.copy(turns=(history.state.turns+1)%4))}
        button(0,"左右翻转"){change(history.state.copy(flipX=!history.state.flipX))}
        button(0,"上下翻转"){change(history.state.copy(flipY=!history.state.flipY))}
        val crop=button(1,"框选裁剪"){canvas.mode=ReviewCanvas.Mode.CROP;refresh()}
        val pen=button(1,"自由标记"){canvas.mode=ReviewCanvas.Mode.PEN;refresh()}
        val line=button(1,"直线"){canvas.mode=ReviewCanvas.Mode.LINE;refresh()}
        val undo=button(1,"撤销"){history.undo();refresh()}
        val redo=button(1,"重做"){history.redo();refresh()}
        button(1,"复位"){change(State())}
        val overlay=spinner(2,"叠加",listOf("不叠加")+sources.list.mapIndexed{i,_->"图 "+(i+1)})
        val alpha=SeekBar(context).apply{max=8;progress=4;contentDescription="叠加透明度"}
        toolRows[2].addView(alpha,LinearLayout.LayoutParams(dp(context,110),dp(context,46)));controls.add(alpha)
        alpha.setOnSeekBarChangeListener(object:SeekBar.OnSeekBarChangeListener{
            override fun onStartTrackingTouch(seekBar:SeekBar){}
            override fun onProgressChanged(seekBar:SeekBar,progress:Int,fromUser:Boolean){}
            override fun onStopTrackingTouch(seekBar:SeekBar){change(history.state.copy(opacity=(seekBar.progress+1)/10f))}
        })
        val moveButtons=listOf(Triple("移左",-.05f,0f),Triple("移右",.05f,0f),Triple("移上",0f,-.05f),Triple("移下",0f,.05f)).map{(label,x,y)->
            button(2,label){change(history.state.copy(dx=(history.state.dx+x).coerceIn(-1f,1f),dy=(history.state.dy+y).coerceIn(-1f,1f)))}
        }
        fun setNotice(text:String){message.text=text;message.visibility=if(text.isBlank())View.GONE else View.VISIBLE}
        fun load(index:Int,overlayRequest:Boolean,restore:Boolean=false){
            if(closed||index !in sources.list.indices)return
            loadJob?.cancel();busy=true;setNotice("正在读取历史原图…");refresh()
            loadJob=scope.launch {
                val cached=loaded[index]
                val bmp=cached ?: withContext(Dispatchers.IO){decode(context,sources.list[index])}
                if(!isActive||closed){if(cached==null)bmp?.recycle();return@launch}
                busy=false
                if(bmp==null){setNotice("历史原图不可读取或本机缓存已丢失，不使用当前题图替代。");refresh();return@launch}
                loaded[index]=bmp
                // One bounded base and one overlay; an undo to a former overlay re-reads trusted frozen bytes.
                if(overlayRequest){
                    loaded.keys.filter{it!=index&&it!=baseIndex}.toList().forEach{loaded.remove(it)?.recycle()}
                    if(!restore)history.change(history.state.copy(overlay=index,dx=0f,dy=0f))
                }else{
                    baseIndex=index
                    loaded.keys.filter{it!=index}.toList().forEach{loaded.remove(it)?.recycle()}
                    history=History()
                }
                setNotice("");refresh()
            }
        }
        refresh={
            val s=history.state
            canvas.state=s;canvas.base=loaded[baseIndex];canvas.overlay=loaded[s.overlay]
            canvas.invalidate()
            controls.forEach{it.isEnabled=!busy}
            val valid=canvas.base!=null&&!busy
            toolRows.forEach{row -> (0 until row.childCount).map{row.getChildAt(it)}.filterIsInstance<Button>().forEach{it.isEnabled=valid}}
            base.isEnabled=!busy
            overlay.isEnabled=valid
            alpha.isEnabled=valid&&s.overlay>=0;moveButtons.forEach{it.isEnabled=valid&&s.overlay>=0}
            undo.isEnabled=valid&&history.canUndo;redo.isEnabled=valid&&history.canRedo
            crop.isSelected=canvas.mode==ReviewCanvas.Mode.CROP;pen.isSelected=canvas.mode==ReviewCanvas.Mode.PEN;line.isSelected=canvas.mode==ReviewCanvas.Mode.LINE

            settingChoices=true;base.setSelection(baseIndex);overlay.setSelection(s.overlay+1);alpha.progress=(s.opacity*10).roundToInt()-1;settingChoices=false
            if(!busy&&s.overlay>=0&&loaded[s.overlay]==null&&message.visibility!=View.VISIBLE)load(s.overlay,true,true)
        }
        fun watch(spinner:Spinner,callback:(Int)->Unit){spinner.onItemSelectedListener=object:AdapterView.OnItemSelectedListener{
            override fun onNothingSelected(parent:AdapterView<*>?){}
            override fun onItemSelected(parent:AdapterView<*>?,view:View?,position:Int,id:Long){if(!settingChoices&&!busy)callback(position)}
        }}
        watch(base){index->if(index!=baseIndex)load(index,false)}
        watch(overlay){i->val index=i-1;if(index!=history.state.overlay){if(index<0)change(history.state.copy(overlay=-1)) else load(index,true)}}
        canvas.onChange={next->if(!busy&&canvas.base!=null)change(next)}
        dialog.setContentView(root);dialog.setOnDismissListener{
            closed=true;scope.cancel();canvas.base=null;canvas.overlay=null
            loaded.values.forEach{it.recycle()};loaded.clear()
        }
        dialog.show();dialog.window?.setLayout(ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.MATCH_PARENT)
        load(0,false)
    }

    private fun dp(context:Context,n:Int)= (n*context.resources.displayMetrics.density).roundToInt()

    private class ReviewCanvas(context:Context, private val color:Int):View(context) {
        enum class Mode{CROP,PEN,LINE}
        var mode=Mode.PEN;var base:Bitmap?=null;var overlay:Bitmap?=null;var state=State()
        var onChange:(State)->Unit={}
        private val box=RectF()
        private val paint=Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        private var first:Point?=null;private var last:Point?=null;private var pointer=-1
        private val points=mutableListOf<Point>()
        init{contentDescription="原图操作区域";isFocusable=true}
        override fun onDraw(canvas:Canvas){
            super.onDraw(canvas);val img=base?:return
            if(width<=0||height<=0)return
            val s=state;val c=s.crop
            val iw=img.width*c.w;val ih=img.height*c.h
            val bw=if(s.turns%2==1)ih else iw;val bh=if(s.turns%2==1)iw else ih
            val ratio=min(width/bw,height/bh)
            box.set((width-bw*ratio)/2f,(height-bh*ratio)/2f,(width+bw*ratio)/2f,(height+bh*ratio)/2f)
            fun px(p:Point)=Point(box.left+p.x*box.width(),box.top+p.y*box.height())
            val p=px(project(Point(0f,0f),s));val x=px(project(Point(1f,0f),s));val y=px(project(Point(0f,1f),s))
            val matrix=Matrix().apply{setPolyToPoly(floatArrayOf(0f,0f,img.width.toFloat(),0f,0f,img.height.toFloat()),0,floatArrayOf(p.x,p.y,x.x,x.y,y.x,y.y),0,3)}
            canvas.save();canvas.clipRect(box);paint.alpha=255;paint.style=Paint.Style.FILL
            canvas.drawBitmap(img,matrix,paint)
            overlay?.let{over->
                val r=min(box.width()/over.width,box.height()/over.height);val ow=r*over.width;val oh=r*over.height
                val left=box.centerX()-ow/2+s.dx*box.width();val top=box.centerY()-oh/2+s.dy*box.height()
                paint.alpha=(255*s.opacity).roundToInt();canvas.drawBitmap(over,null,RectF(left,top,left+ow,top+oh),paint);paint.alpha=255
            }
            paint.color=color;paint.style=Paint.Style.STROKE;paint.strokeWidth=max(2f,box.width()/280f);paint.strokeCap=Paint.Cap.ROUND;paint.strokeJoin=Paint.Join.ROUND
            fun draw(points:List<Point>,original:Boolean){if(points.isEmpty())return
                val path=Path();points.forEachIndexed{i,p->val q=px(if(original)project(p,s) else p);if(i==0)path.moveTo(q.x,q.y) else path.lineTo(q.x,q.y)}
                canvas.drawPath(path,paint)
            }
            s.marks.forEach{draw(it,true)}
            val a=first;val b=last
            if(a!=null&&b!=null){
                if(mode==Mode.CROP){val q=px(a);val z=px(b);canvas.drawRect(min(q.x,z.x),min(q.y,z.y),max(q.x,z.x),max(q.y,z.y),paint)}
                else draw(if(mode==Mode.LINE)listOf(a,b) else points,false)
            }
            canvas.restore()
        }
        private fun point(e:MotionEvent,i:Int)=Point(((e.getX(i)-box.left)/box.width()).coerceIn(0f,1f),((e.getY(i)-box.top)/box.height()).coerceIn(0f,1f))
        override fun onTouchEvent(event:MotionEvent):Boolean{
            if(base==null||box.isEmpty)return false
            when(event.actionMasked){
                MotionEvent.ACTION_DOWN->{if(!box.contains(event.x,event.y))return false;pointer=event.getPointerId(0);first=point(event,0);last=first;points.clear();points.add(first!!);parent?.requestDisallowInterceptTouchEvent(true)}
                MotionEvent.ACTION_MOVE->{val i=event.findPointerIndex(pointer);if(i>=0){last=point(event,i);if(points.size<500)points.add(last!!)}}
                MotionEvent.ACTION_UP->{val a=first;val b=point(event,0)
                    if(a!=null){
                        if(mode==Mode.CROP)crop(a,b,state)?.let{onChange(state.copy(crop=it))}
                        else if(state.marks.size<100){
                            val mark=if(mode==Mode.LINE)listOf(a,b)else points.toList()+b
                            if(mark.size>1)onChange(state.copy(marks=state.marks+listOf(mark.map{unproject(it,state)})))
                        }
                    }
                    first=null;last=null;points.clear();pointer=-1;performClick()
                }
                MotionEvent.ACTION_CANCEL,MotionEvent.ACTION_POINTER_DOWN->{first=null;last=null;points.clear();pointer=-1}
            }
            invalidate();return true
        }
        override fun performClick():Boolean {super.performClick();return true}
    }
}
