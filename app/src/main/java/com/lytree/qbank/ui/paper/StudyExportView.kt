package com.lytree.qbank.ui.paper

import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.view.View
import android.widget.*
import androidx.core.content.FileProvider
import com.lytree.qbank.R
import com.lytree.qbank.engine.*
import kotlinx.coroutines.*
import java.io.File

/** Standalone M6 selection and job surface; host supplies validated refs and owner-bound controller. */
class StudyExportView(
    context:Context,
    private val controller:StudyExportController,
    private val scope:CoroutineScope,
    private val onExit:()->Unit={},
):LinearLayout(context) {
    private val column=LinearLayout(context).apply{orientation=VERTICAL;setPadding(dp(14),dp(10),dp(14),dp(14))}
    private val status=TextView(context).apply{
        textSize=14f;setTextColor(context.getColor(R.color.fb_text_secondary));setPadding(dp(14),dp(4),dp(14),dp(4))
    }
    private var busy=false
    private var message=""
    private var operation:Job?=null
    private var polling:Job?=null
    private var pdfFile:File?=null
    private var previewPage:Int?=null
    private var previewImage:Bitmap?=null
    private var started=false
    init{
        orientation=VERTICAL;setBackgroundColor(context.getColor(R.color.fb_page_bg))
        addView(status,LayoutParams(-1,-2))
        addView(ScrollView(context).apply{isFillViewport=true;addView(column,LayoutParams(-1,-2))},LayoutParams(-1,0,1f))
        render()
    }
    private fun dp(n:Int)=(n*resources.displayMetrics.density+0.5f).toInt()
    private fun checkOwner():Boolean {
        if(controller.ownerCurrent())return true
        stopPolling();operation?.cancel();busy=false
        clearPreview();column.removeAllViews()
        status.text="学习空间已改变，请返回后重新进入。"
        text("当前作业及私有文件不可在另一账号显示。")
        button("返回",ownerCheck=false){onExit()}
        return false
    }
    fun checkAccount():Boolean=checkOwner()
    private fun text(value:String,heading:Boolean=false) {
        column.addView(TextView(context).apply{
            text=value;textSize=if(heading)19f else 15f
            setTextColor(context.getColor(if(heading)R.color.fb_text_title else R.color.fb_text_body))
            setPadding(0,dp(5),0,dp(5));if(heading)setTypeface(typeface,android.graphics.Typeface.BOLD)
        },LayoutParams(-1,-2))
    }
    private fun button(label:String,enabled:Boolean=true,ownerCheck:Boolean=true,handler:()->Unit) {
        column.addView(Button(context).apply{
            text=label;isAllCaps=false;isEnabled=enabled
            setOnClickListener{if((!ownerCheck||checkOwner())&&(!busy||!ownerCheck))handler()}
        },LayoutParams(-1,-2).apply{topMargin=dp(4)})
    }
    private fun clearPreview(){
        previewImage?.recycle();previewImage=null;previewPage=null;pdfFile=null
    }
    private fun render(){
        if(!checkOwner())return
        column.removeAllViews()
        status.text=message.ifBlank{if(busy)"正在处理…" else "学习导出 · 仅当前账号"}
        val draft=controller.draft()
        val job=controller.job
        if(previewPage!=null&&previewImage!=null&&job?.ready==true){
            renderPreview(job)
        }else if(draft.jobId!=null){
            if(job==null) {
                text("恢复原导出作业",true);text("正在等待服务端确认原作业。")
                button("重新读取",!busy){runAction{controller.refresh()}}
            }else renderJob(job)
        }else if(draft.locked){
            text("作业创建尚未确认",true)
            text("保留原选材及幂等键。重试不会重新建立一份作业。")
            button("重试原作业",!busy){runAction{controller.submit()}}
        }else renderSelection(draft)
        button("返回（保留作业）",true,ownerCheck=false){
            stopPolling();operation?.cancel();clearPreview();onExit()
        }
    }
    private fun renderSelection(draft:StudyExportDraft){
        text("学习导出",true)
        text("保留题目原作答快照；重做卷不含答案。默认不导出个人笔记。")
        for(t in StudyExportTemplate.entries){
            val enabled=controller.templateAvailable(t)&&!busy
            button(if(t==draft.template)"✓ ${t.label}" else if(!controller.templateAvailable(t))"${t.label}（不可用）" else t.label,enabled) {
                runCatching{controller.select(t)}.onFailure{showFailure(it)};render()
            }
        }
        if(controller.supported!=true){
            text(if(controller.supported==false)"当前服务暂未开放学习导出，可保留选材。" else "尚未确认当前服务导出能力。")
            button("重新检查连接",!busy){runAction{controller.checkCapability()}}
        }
        text("已选 ${draft.selected.size} 项",true)
        controller.candidates().forEach { candidate->
            val checked=candidate.key in draft.selected
            column.addView(CheckBox(context).apply {
                text=candidate.label;isChecked=checked;isEnabled=!busy
                setOnClickListener {
                    if(checkOwner()&&!busy){runCatching{controller.toggle(candidate.key)}.onFailure(::showFailure);render()}
                }
            },LayoutParams(-1,-2))
            if(checked){
                if(candidate.word!=null){
                    text("词组版本 ${candidate.word.contentRev} · 使用当前已确认成员")
                }else if(candidate.key in draft.fallbacks){
                    text("缺历史快照时，已明确选择当前题版本。")
                    button("取消使用当前版本",!busy){runCatching{controller.allowCurrent(candidate.key,false)}.onFailure(::showFailure);render()}
                }else if(candidate.currentFallback!=null){
                    button("确认当前版本作为缺失快照备选",!busy){
                        AlertDialog.Builder(context).setTitle("原历史快照缺失时使用当前题目？")
                            .setMessage("当前题面与历史作答可能不同。仅在服务确认快照缺失时替代；版本变更仍需重新预检。")
                            .setNegativeButton("取消",null).setPositiveButton("确认"){_,_->
                                if(checkOwner()&&!busy){runCatching{controller.allowCurrent(candidate.key,true)}.onFailure(::showFailure);render()}
                            }.show()
                    }
                }else if(candidate.historical==null)text("缺少可用的历史快照指纹。")
            }
        }
        controller.preflight?.let{p->
            text(if(p.ready)"预检通过，共 ${p.itemCount} 项" else "预检未通过",true)
            p.issues.forEach { issue->
                val label=issue.label?:draft.selected.getOrNull(issue.index)?.let{key->controller.candidates().firstOrNull{it.key==key}?.label}
                text((label?.let{"$it："}?:"")+issueMessage(issue.code))
            }
        }
        button("预检选材",!busy&&draft.selected.isNotEmpty()){runAction{controller.runPreflight()}}
        button("生成 PDF",!busy&&controller.preflight?.ready==true&&controller.supported==true){
            runAction{controller.submit()}
        }
    }
    private fun renderJob(job:StudyExportJob){
        val description=when(job.status){
            "queued"->"等待排版";"rendering"->"正在排版";"ready"->"已生成，共 ${job.pageCount} 页";
            "cancelled"->"已取消";"expired"->"作业已过期";"failed"->"排版失败";else->job.status
        }
        text(description,true)
        job.errorCode?.let{text(issueMessage(it))}
        if(job.running){
            button("刷新作业",!busy){runAction{controller.refresh()}}
            button("取消作业",!busy){
                AlertDialog.Builder(context).setTitle("取消当前导出作业？")
                    .setNegativeButton("保留",null).setPositiveButton("取消作业"){_,_->
                        stopPolling();runAction{controller.cancel()}
                    }.show()
            }
        }
        if(job.ready){
            button("预览 PDF",!busy){runAction{pdfFile=controller.downloadPdf();loadPreview(1)}}
            button("用系统应用打开／打印",!busy){runAction{openPdf(controller.downloadPdf(),false)}}
            button("分享 PDF",!busy){runAction{openPdf(controller.downloadPdf(),true)}}
        }
        if(!job.running){
            button("重新选材",!busy){runCatching{clearPreview();controller.resetTerminal()}.onFailure(::showFailure);render()}
        }
    }
    private fun renderPreview(job:StudyExportJob){
        val page=previewPage?:return
        text("PDF 预览 · 第 $page/${job.pageCount} 页",true)
        val bitmap=previewImage?:return
        column.addView(ImageView(context).apply{
            adjustViewBounds=true;contentDescription="第 $page 页 PDF 预览";setImageBitmap(bitmap)
        },LayoutParams(-1,-2))
        button("上一页",!busy&&page>1){changePreview(page-1)}
        button("下一页",!busy&&page<(job.pageCount?:0)){changePreview(page+1)}
        button("返回作业",!busy){clearPreview();render()}
    }
    private fun changePreview(page:Int)=runAction{
        val refreshed=controller.refresh()
        if(!refreshed.ready)throw StudyExportFailure("EXPORT_NOT_READY")
        loadPreview(page)
    }
    private suspend fun loadPreview(page:Int){
        val file=pdfFile?:throw StudyExportFailure("EXPORT_NOT_READY")
        val bitmap=withContext(Dispatchers.IO){
            ParcelFileDescriptor.open(file,ParcelFileDescriptor.MODE_READ_ONLY).use{descriptor->
                PdfRenderer(descriptor).use{renderer->
                    require(page in 1..renderer.pageCount)
                    renderer.openPage(page-1).use{p->
                        val scale=minOf(1.0,1200.0/p.width,1600.0/p.height)
                        Bitmap.createBitmap(maxOf(1,(p.width*scale).toInt()),maxOf(1,(p.height*scale).toInt()),Bitmap.Config.ARGB_8888)
                            .also{p.render(it,null,null,PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)}
                    }
                }
            }
        }
        if(!controller.ownerCurrent()){bitmap.recycle();throw CancellationException("Study export owner changed")}
        previewImage?.recycle();previewImage=bitmap;previewPage=page
    }
    private fun openPdf(file:File,share:Boolean){
        if(!checkOwner())return
        val uri=FileProvider.getUriForFile(context,"${context.packageName}.fileprovider",file)
        val intent=if(share)Intent(Intent.ACTION_SEND).apply{type="application/pdf";putExtra(Intent.EXTRA_STREAM,uri)}
        else Intent(Intent.ACTION_VIEW).apply{setDataAndType(uri,"application/pdf")}
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        runCatching{context.startActivity(Intent.createChooser(intent,if(share)"分享 PDF" else "打开 PDF"))}
            .onFailure{message="未找到支持 PDF 的系统应用"}
    }
    private fun runAction(block:suspend ()->Unit){
        if(busy||!checkOwner())return
        stopPolling()
        busy=true;message="正在处理…";render()
        operation=scope.launch{
            try{block();message=""}
            catch(e:CancellationException){throw e}
            catch(e:Exception){showFailure(e)}
            finally{
                busy=false
                if(isAttachedToWindow){render();startPolling()}
            }
        }
    }
    private fun startPolling(){
        if(busy||polling?.isActive==true||controller.job?.running!=true||!controller.ownerCurrent())return
        polling=scope.launch {
            try {
                repeat(150){
                    if(!controller.ownerCurrent()||controller.job?.running!=true||!isAttachedToWindow)return@launch
                    delay(1000)
                    controller.refresh()
                    render()
                }
                if(controller.job?.running==true){message="排版尚未完成，可稍后返回查看。";render()}
            }catch(e:CancellationException){throw e}catch(e:Exception){showFailure(e);render()}
        }
    }
    private fun stopPolling(){polling?.cancel();polling=null}
    private fun showFailure(e:Throwable){message=issueMessage((e as? StudyExportFailure)?.code?:"NETWORK_UNAVAILABLE")}
    private fun issueMessage(code:String)=when(code){
        "EMPTY_SELECTION"->"请选择题目"
        "SNAPSHOT_UNAVAILABLE"->"缺少历史题目快照"
        "REFERENCE_UNAVAILABLE"->"记录、题目或权限不可用"
        "REVISION_CHANGED"->"内容或评分修订已改变，请重新选择"
        "MEDIA_UNAVAILABLE"->"引用图片缺失或不可用"
        "RENDER_PROJECTION_INVALID"->"选材无法安全排版"
        "RENDERER_UNAVAILABLE"->"服务端排版工具不可用"
        "STUDY_RESTORE_PAUSED"->"学习同步已暂停；已保留原导出选材，请先恢复核对。"
        "FEATURE_DISABLED"->"当前服务暂不支持学习导出"
        "TEMPLATE_NOT_READY"->"该模板尚未开放"
        "PRECHECK_REQUIRED"->"请先完成预检"
        "PRECHECK_FAILED"->"选材预检失败，请修正后重试"
        "EXPORT_EXPIRED"->"导出已过期，请重新生成"
        "EXPORT_NOT_READY"->"导出尚未完成"
        "EXPORT_CANNOT_CANCEL"->"作业已结束，无法取消"
        "IDEMPOTENCY_KEY_REUSED"->"原作业提交发生冲突，未覆盖"
        "QUEUE_LIMIT"->"当前导出任务已满"
        "LOCAL_DRAFT_SAVE_FAILED"->"本机选材或作业保存失败"
        "ARTIFACT_LIMIT"->"导出文件超出体积限制"
        "INVALID_ARTIFACT"->"服务返回了无效文件"
        "HTTP_401","HTTP_403"->"请重新确认账号权限"
        "NETWORK_UNAVAILABLE"->"网络不可用，已保存选材与原作业信息"
        else->"导出暂不可用（$code）"
    }
    override fun onAttachedToWindow(){
        super.onAttachedToWindow()
        if(started)return
        started=true
        if(controller.draft().jobId!=null)runAction{controller.refresh()}
        else runAction{controller.checkCapability()}
    }
    override fun onWindowFocusChanged(hasWindowFocus:Boolean){
        super.onWindowFocusChanged(hasWindowFocus)
        if(hasWindowFocus)checkAccount()
    }
    override fun onDetachedFromWindow(){
        stopPolling();operation?.cancel();operation=null;busy=false;started=false;clearPreview()
        super.onDetachedFromWindow()
    }
}
