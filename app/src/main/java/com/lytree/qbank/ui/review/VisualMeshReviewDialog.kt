package com.lytree.qbank.ui.review

import android.app.Dialog
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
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

/** Native bounded historical wireframe, certified convex solid or concave straight prism. No WebView, files, network or record writes. */
internal object VisualMeshReviewDialog{
    fun show(context:Context,no:Int,scene:VisualMeshContract.Scene,night:Boolean):Dialog{
        val dialog=Dialog(context)
        fun dp(n:Int)=(n*context.resources.displayMetrics.density+.5f).toInt()
        fun color(day:Int,dark:Int)=ContextCompat.getColor(context,if(night)dark else day)
        val ink=color(R.color.fb_text_title,R.color.fb_night_text)
        val secondary=color(R.color.fb_text_secondary,R.color.fb_night_text_body)
        val surface=color(R.color.fb_card_bg,R.color.fb_night_card)
        val sheet=color(R.color.fb_page_bg,R.color.fb_night_sheet_bg)
        val accent=color(R.color.fb_primary,R.color.fb_night_primary)
        val root=LinearLayout(context).apply{orientation=LinearLayout.VERTICAL;setBackgroundColor(surface);setPadding(dp(12),dp(10),dp(12),dp(10))}
        fun text(label:String,size:Float,fg:Int=secondary)=TextView(context).apply{this.text=label;textSize=size;setTextColor(fg)}
        fun button(label:String,action:()->Unit)=Button(context).apply{
            text=label;textSize=14f;isAllCaps=false;minimumHeight=dp(44);minHeight=dp(44);minWidth=dp(60)
            setPadding(dp(10),0,dp(10),0);stateListAnimator=null;elevation=0f
            setBackgroundResource(if(night)R.drawable.bg_fb_segment_pill_night else R.drawable.bg_fb_btn_ghost)
            backgroundTintList=null;setTextColor(accent);setOnClickListener{action()}
        }
        val header=LinearLayout(context).apply{gravity=Gravity.CENTER_VERTICAL}
        header.addView(text("第 "+no+" 题 · 历史空间网格复盘",19f,ink).apply{setTypeface(typeface,android.graphics.Typeface.BOLD)},LinearLayout.LayoutParams(0,ViewGroup.LayoutParams.WRAP_CONTENT,1f))
        header.addView(button("关闭"){dialog.dismiss()});root.addView(header)
        root.addView(text("冻结版本 "+scene.sceneRev+" · "+scene.mesh.vertices.size+" 顶点 / "+scene.mesh.triangles.size+" 三角面",13f))
        val proof=runCatching{VisualMeshSolid.certify(scene.mesh)}.getOrNull()
        val prism=if(proof==null)runCatching{VisualMeshPrism.certify(scene.mesh)}.getOrNull() else null
        val prismLabel=if(prism?.kind==VisualMeshPrism.Kind.NONORTHOGONAL)"非正交凹直柱" else "凹正交柱"
        val note=text("",13f);root.addView(note)
        val canvas=MeshCanvas(context,scene.mesh,ink,sheet,surface,proof,prism).apply{contentDescription="历史网格线框"}
        fun noteForView(){
            val solidAvailable=canvas.solid&&canvas.opaque()!=null
            canvas.contentDescription=if(solidAvailable){if(prism==null)"历史网格实体" else "历史"+prismLabel+"实体"} else "历史网格线框"
            note.text=when{
                proof==null&&prism==null->"线框含隐藏边；无充分闭合凸体或受支持凹直柱证据，不推断实体。离线只读，关闭不保存。"
                canvas.solid&&!solidAvailable->"当前视角消隐顺序不明确，仅显示原线框。离线只读，关闭不保存。"
                prism!=null->"已核对闭合"+(if(prism.kind==VisualMeshPrism.Kind.ORTHOGONAL)"正交凹柱" else prismLabel)+"。可见墙面按深度排序；离线操作不修改答案、成绩。"
                else->"已核对闭合凸体："+proof!!.faces.size+"个外表面。可选线框或实体消隐；离线操作不修改答案、成绩。"
            }
        }
        root.addView(canvas,LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,0,1f))
        val camera=LinearLayout(context).apply{orientation=LinearLayout.VERTICAL}
        val yaw=SeekBar(context).apply{max=360;progress=205;contentDescription="水平视角"}
        val pitch=SeekBar(context).apply{max=180;progress=65;contentDescription="垂直视角"}
        listOf(yaw,pitch).forEach{it.progressTintList=ColorStateList.valueOf(accent);it.thumbTintList=ColorStateList.valueOf(accent)}
        fun slider(label:String,bar:SeekBar){
            val row=LinearLayout(context).apply{gravity=Gravity.CENTER_VERTICAL}
            row.addView(text(label,13f),LinearLayout.LayoutParams(dp(76),ViewGroup.LayoutParams.WRAP_CONTENT))
            row.addView(bar,LinearLayout.LayoutParams(0,dp(42),1f));camera.addView(row)
        }
        slider("水平视角",yaw);slider("垂直视角",pitch);root.addView(camera)
        val tools=WrappingRow(context);val choices=LinkedHashMap<VisualMeshContract.View,Button>()
        fun update(view:VisualMeshContract.View){
            canvas.view=view;camera.visibility=if(view==VisualMeshContract.View.ROTATE)View.VISIBLE else View.GONE
            canvas.yaw=(yaw.progress-180).toDouble();canvas.pitch=(pitch.progress-90).toDouble();noteForView();canvas.invalidate()
            choices.forEach{(key,b)->b.isSelected=key==view;b.contentDescription=b.text.toString()+if(key==view)"，已选" else ""}
        }
        val labels=listOf(VisualMeshContract.View.ROTATE to "旋转",VisualMeshContract.View.FRONT to "主视图",VisualMeshContract.View.TOP to "俯视图",VisualMeshContract.View.SIDE to "左视图")
        labels.forEach{(mode,label)->val b=button(label){update(mode)};choices[mode]=b;tools.addView(b)}
        if(proof!=null||prism!=null){
            lateinit var toggle:Button
            toggle=button("实体消隐"){
                canvas.solid=!canvas.solid
                noteForView()
                toggle.text=if(canvas.solid)"切换线框" else "实体消隐"
                toggle.contentDescription=toggle.text
                canvas.invalidate()
            }
            tools.addView(toggle)
        }
        tools.addView(button("复位"){yaw.progress=205;pitch.progress=65;update(VisualMeshContract.View.ROTATE)})
        root.addView(tools)
        val listener=object:SeekBar.OnSeekBarChangeListener{
            override fun onStartTrackingTouch(seekBar:SeekBar){}
            override fun onStopTrackingTouch(seekBar:SeekBar){}
            override fun onProgressChanged(seekBar:SeekBar,p:Int,fromUser:Boolean){if(fromUser)update(canvas.view)}
        }
        listOf(yaw,pitch).forEach{it.setOnSeekBarChangeListener(listener)}
        update(VisualMeshContract.View.ROTATE)
        dialog.setContentView(root);dialog.setCanceledOnTouchOutside(false);dialog.show()
        dialog.window?.setLayout(ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.MATCH_PARENT)
        return dialog
    }
    internal class MeshCanvas(context:Context,private val mesh:VisualMeshContract.Mesh,private val ink:Int,private val sheet:Int,private val surface:Int=sheet,private val proof:VisualMeshSolid.Proof?=null,private val prism:VisualMeshPrism.Proof?=null):View(context){
        var view=VisualMeshContract.View.ROTATE;var yaw=25.0;var pitch=-25.0;var solid=false
        fun opaque():List<List<Pair<Double,Double>>>?=when{proof!=null->VisualMeshSolid.visible(mesh,proof,view,yaw,pitch);prism!=null->VisualMeshPrism.visible(mesh,prism,view,yaw,pitch);else->null}
        private val paint=Paint(Paint.ANTI_ALIAS_FLAG).apply{style=Paint.Style.STROKE;strokeWidth=resources.displayMetrics.density; color=ink}
        override fun onDraw(c:Canvas){
            super.onDraw(c);c.drawColor(sheet);if(width<=0||height<=0)return
            val projected=VisualMeshContract.project(mesh,view,yaw,pitch)
            val scale=minOf(width,height)/300f;val dx=(width-scale*300)/2;val dy=(height-scale*300)/2
            val path=Path()
            val polygons=if(solid)opaque() else null
            if(polygons!=null){
                for(poly in polygons){
                    if(poly.size<3)continue
                    path.reset()
                    for((i,p) in poly.withIndex()){
                        val x=dx+p.first.toFloat()*scale;val y=dy+p.second.toFloat()*scale
                        if(i==0)path.moveTo(x,y) else path.lineTo(x,y)
                    }
                    path.close()
                    paint.style=Paint.Style.FILL;paint.color=surface;c.drawPath(path,paint)
                    paint.style=Paint.Style.STROKE;paint.color=ink;c.drawPath(path,paint)
                }
                return
            }
            for(t in mesh.triangles){
                path.reset()
                val a=projected[t.a];val b=projected[t.b];val d=projected[t.c]
                path.moveTo(dx+a.first.toFloat()*scale,dy+a.second.toFloat()*scale)
                path.lineTo(dx+b.first.toFloat()*scale,dy+b.second.toFloat()*scale);path.lineTo(dx+d.first.toFloat()*scale,dy+d.second.toFloat()*scale);path.close();c.drawPath(path,paint)
            }
        }
    }
}