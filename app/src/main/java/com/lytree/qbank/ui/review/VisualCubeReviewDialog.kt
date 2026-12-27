package com.lytree.qbank.ui.review

import android.animation.ValueAnimator
import android.app.Dialog
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.os.Build
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.lytree.qbank.R
import com.lytree.qbank.ui.widget.WrappingRow
import kotlin.math.max

/** Isolated native, in-memory playback of the exact six-face historical scene. */
internal object VisualCubeReviewDialog {
    fun showTool(context: Context, night: Boolean): Dialog {
        val scene = VisualCubeContract.Scene("demo", "local", 1, 1, listOf(
            VisualCubeContract.Face("A", 0, 0, null, 0),
            VisualCubeContract.Face("B", 1, 0, "A", 1),
            VisualCubeContract.Face("C", 2, 0, "B", 2),
            VisualCubeContract.Face("D", -1, 0, "A", 3),
            VisualCubeContract.Face("E", 0, -1, "A", 0),
            VisualCubeContract.Face("F", 0, 1, "A", 2)
        ))
        return show(context, null, scene, night)
    }

    fun show(context:Context,no:Int?,scene:VisualCubeContract.Scene,night:Boolean):Dialog {
        val dialog=Dialog(context)
        fun dp(n:Int)=(n*context.resources.displayMetrics.density+.5f).toInt()
        fun color(day:Int,dark:Int)=ContextCompat.getColor(context,if(night)dark else day)
        val titleColor=color(R.color.fb_text_title,R.color.fb_night_text)
        val bodyColor=color(R.color.fb_text_secondary,R.color.fb_night_text_body)
        val surface=color(R.color.fb_card_bg,R.color.fb_night_card)
        val sheet=color(R.color.fb_page_bg,R.color.fb_night_sheet_bg)
        val accent=color(R.color.fb_primary,R.color.fb_night_primary)
        val root=LinearLayout(context).apply{orientation=LinearLayout.VERTICAL;setBackgroundColor(surface);setPadding(dp(12),dp(10),dp(12),dp(10))}
        fun text(label:String,size:Float,ink:Int=bodyColor)=TextView(context).apply{this.text=label;textSize=size;setTextColor(ink)}
        fun button(label:String,action:()->Unit)=Button(context).apply{
            text=label;textSize=14f;isAllCaps=false;minimumHeight=dp(44);minHeight=dp(44);minWidth=dp(60)
            setPadding(dp(10),0,dp(10),0);stateListAnimator=null;elevation=0f
            setBackgroundResource(if(night)R.drawable.bg_fb_segment_pill_night else R.drawable.bg_fb_btn_ghost)
            backgroundTintList=null;setTextColor(accent);setOnClickListener{action()}
        }
        val header=LinearLayout(context).apply{gravity=Gravity.CENTER_VERTICAL}
        val title=text(if (no == null) "立体图形 3D" else "第 "+no+" 题 · 空间复盘",19f,titleColor).apply{setTypeface(typeface,android.graphics.Typeface.BOLD)}
        header.addView(title,LinearLayout.LayoutParams(0,ViewGroup.LayoutParams.WRAP_CONTENT,1f))
        header.addView(button("关闭"){dialog.dismiss()});root.addView(header)
        root.addView(text(if (no == null) "正方体展开图 · 拖动滑杆观察折叠与视角" else "历史场景版本 "+scene.sceneRev+" · 仅内存离线播放，不修改答案或成绩",13f))
        val progressLabel=text("折叠进度 0%",14f,titleColor).apply{contentDescription="折叠进度 0%"}
        root.addView(progressLabel)
        val canvas=CubeCanvas(context,scene,titleColor,surface,sheet,accent).apply{contentDescription="六面折纸盒原始展开图"}
        root.addView(canvas,LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,0,1f))
        var animator:ValueAnimator?=null
        var updating=false
        val progress=SeekBar(context).apply{max=100;this.progress=0;contentDescription="折叠进度"}
        val yaw=SeekBar(context).apply{max=360;this.progress=205;contentDescription="水平视角"}
        val pitch=SeekBar(context).apply{max=160;this.progress=55;contentDescription="垂直视角"}
        listOf(progress,yaw,pitch).forEach{it.progressTintList=ColorStateList.valueOf(accent);it.thumbTintList=ColorStateList.valueOf(accent)}
        fun slider(label:String,bar:SeekBar){
            val row=LinearLayout(context).apply{orientation=LinearLayout.HORIZONTAL;gravity=Gravity.CENTER_VERTICAL}
            row.addView(text(label,13f),LinearLayout.LayoutParams(dp(76),ViewGroup.LayoutParams.WRAP_CONTENT))
            row.addView(bar,LinearLayout.LayoutParams(0,dp(42),1f));root.addView(row)
        }
        slider("折叠",progress);slider("水平视角",yaw);slider("垂直视角",pitch)
        val tools=WrappingRow(context)
        var play:Button?=null
        fun stop(){animator?.cancel();animator=null;play?.text="折叠播放"}
        fun update(p:Int,y:Int,t:Int){
            updating=true;progress.progress=p.coerceIn(0,100);yaw.progress=(y+180).coerceIn(0,360);pitch.progress=(t+80).coerceIn(0,160);updating=false
            canvas.progress=p.coerceIn(0,100)/100.0;canvas.yaw=y.toDouble();canvas.pitch=t.toDouble();canvas.invalidate()
            progressLabel.text="折叠进度 "+p.coerceIn(0,100)+"%";progressLabel.contentDescription=progressLabel.text
            canvas.contentDescription="六面折纸盒，折叠 "+p.coerceIn(0,100)+"%"
        }
        fun playOrStop(){
            if(animator!=null){stop();return}
            val start=if(progress.progress>=100)0 else progress.progress
            if(Build.VERSION.SDK_INT>=26&&!ValueAnimator.areAnimatorsEnabled()){
                update(100,yaw.progress-180,pitch.progress-80);return
            }
            animator=ValueAnimator.ofInt(start,100).apply{
                duration=((100-start)*28L).coerceAtLeast(100)
                interpolator=android.view.animation.LinearInterpolator()
                addUpdateListener{update(it.animatedValue as Int,yaw.progress-180,pitch.progress-80)}
                addListener(object:android.animation.AnimatorListenerAdapter(){
                    override fun onAnimationEnd(animation:android.animation.Animator){animator=null;play?.text="折叠播放"}
                })
                play?.text="暂停";start()
            }
        }
        play=button("折叠播放"){playOrStop()};tools.addView(play!!)
        tools.addView(button("展开"){stop();update(0,yaw.progress-180,pitch.progress-80)})
        tools.addView(button("折起"){stop();update(100,yaw.progress-180,pitch.progress-80)})
        tools.addView(button("复位"){stop();update(0,25,-25)})
        root.addView(tools)
        val listener=object:SeekBar.OnSeekBarChangeListener{
            override fun onStartTrackingTouch(seekBar:SeekBar){stop()}
            override fun onStopTrackingTouch(seekBar:SeekBar){}
            override fun onProgressChanged(seekBar:SeekBar,p:Int,fromUser:Boolean){
                if(!updating&&fromUser){stop();update(progress.progress,yaw.progress-180,pitch.progress-80)}
            }
        }
        listOf(progress,yaw,pitch).forEach{it.setOnSeekBarChangeListener(listener)}
        update(0,25,-25)
        dialog.setContentView(root);dialog.setCanceledOnTouchOutside(false);dialog.setOnDismissListener{stop()}
        dialog.show();dialog.window?.setLayout(ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.MATCH_PARENT)
        return dialog
    }
    internal class CubeCanvas(context:Context,private val scene:VisualCubeContract.Scene,private val edge:Int,private val surface:Int,
                              private val sheet:Int,private val accent:Int):View(context){
        var progress=0.0;var yaw=25.0;var pitch=-25.0
        private val paint=Paint(Paint.ANTI_ALIAS_FLAG)
        private val density=resources.displayMetrics.density
        override fun onDraw(c:Canvas){
            super.onDraw(c);c.drawColor(sheet)
            val f=VisualCubeContract.fold(scene,progress)
            if(f.isEmpty()||width<=0||height<=0)return
            fun project(p:VisualCubeContract.V)=VisualCubeContract.project(p,yaw,pitch)
            val all=f.flatMap{it.vertices}.map(::project)
            val minX=all.minOf{it.x};val maxX=all.maxOf{it.x};val minY=all.minOf{it.y};val maxY=all.maxOf{it.y}
            val scale=(minOf(width*.86/max(maxX-minX,1e-8),height*.83/max(maxY-minY,1e-8))).coerceAtMost(minOf(width,height)*.45)
            fun x(v:VisualCubeContract.V)=((v.x-(minX+maxX)/2)*scale+width/2.0).toFloat()
            fun y(v:VisualCubeContract.V)=(-(v.y-(minY+maxY)/2)*scale+height/2.0).toFloat()
            fun path(points:List<VisualCubeContract.V>):Path=Path().apply{points.map(::project).forEachIndexed{i,p->if(i==0)moveTo(x(p),y(p))else lineTo(x(p),y(p))};close()}
            for(face in f.sortedBy{project(it.center).z}){
                val poly=path(face.vertices)
                paint.style=Paint.Style.FILL;paint.color=surface;c.drawPath(poly,paint)
                paint.style=Paint.Style.STROKE;paint.color=edge;paint.strokeWidth=max(1.5f,density*1.2f);c.drawPath(poly,paint)
                paint.style=Paint.Style.FILL;paint.color=accent;c.drawPath(path(face.arrow),paint)
                val center=project(face.center);paint.color=edge;paint.textSize=max(12f,density*12f);c.drawText(face.id,x(center)+density*8,y(center)-density*5,paint)
            }
        }
    }
}
