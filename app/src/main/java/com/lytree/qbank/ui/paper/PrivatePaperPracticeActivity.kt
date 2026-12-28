package com.lytree.qbank.ui.paper

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.ContextThemeWrapper
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.google.android.material.button.MaterialButton
import com.lytree.qbank.R
import com.lytree.qbank.data.ai.*
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.*
import com.lytree.qbank.databinding.ActivityPrivatePaperPracticeBinding
import com.lytree.qbank.engine.Judge
import com.lytree.qbank.ui.ReportActivity
import com.lytree.qbank.ui.layout.applyNavBarBottomPadding
import com.lytree.qbank.ui.render.MaterialRenderer
import com.lytree.qbank.ui.widget.FbDialog
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Dedicated, explicitly untimed paper practice. Private drafts are local even when the center is unavailable. */
class PrivatePaperPracticeActivity : AppCompatActivity() {
    companion object { const val PAPER="private_paper_id";const val RECORD="private_record_id" }
    private val db by lazy{QBankDb.get(this)}
    private val client by lazy{PrivatePaperPracticeClient(this)}
    private val outbox by lazy{PrivatePageOutbox(this)}
    private lateinit var b:ActivityPrivatePaperPracticeBinding
    private var rid=0L
    private var paper=0L
    private var questions=emptyList<Question>()
    private var selected=0
    private var target:PrivatePaperPracticeClient.Target?=null
    private var centerVerified=false
    private var localAnswer=""
    private var local:PrivatePaperLocalScope.Value?=null
    private var busy=false
    private var pending=emptyList<PrivatePageOutbox.Pending>()
    private var ticket:PrivatePageOutbox.PickerTicket?=null
    private var renderedQuestion=0L
    private var expectedKey=""
    private val picker=registerForActivityResult(ActivityResultContracts.OpenDocument()){uri->
        // The ticket was committed before launch. A restarted Activity can bind the result without any network.
        val grant=uri?.let{runCatching{contentResolver.takePersistableUriPermission(it,Intent.FLAG_GRANT_READ_URI_PERMISSION)}.isSuccess}?:true
        lifecycleScope.launch {
            while(busy) delay(30)
            completeResult(uri,grant)
        }
    }
    override fun onCreate(state:Bundle?){
        super.onCreate(state)
        rid=state?.getLong(RECORD)?:intent.getLongExtra(RECORD,0)
        paper=state?.getLong(PAPER)?:intent.getLongExtra(PAPER,0)
        selected=state?.getInt("selected")?:0
        b=ActivityPrivatePaperPracticeBinding.inflate(layoutInflater);setContentView(b.root)
        b.titleBar.setTitle("纸质答卷（不限时）");b.titleBar.onBack={finish()}
        b.bottomBar.applyNavBarBottomPadding()
        b.prev.setOnClickListener{navigate(-1)};b.next.setOnClickListener{navigate(1)}
        b.picker.setOnClickListener{choose()};b.send.setOnClickListener{send()}
        b.submit.setOnClickListener{confirmSubmit()};b.refresh.setOnClickListener{initialize()}
        b.cancelPending.setOnClickListener{cancelPending()}
        b.recoverPicker.setOnClickListener{recoverTicket()}
        b.cancelPicker.setOnClickListener{cancelTicket()}
        initialize()
    }
    override fun onSaveInstanceState(out:Bundle){out.putLong(RECORD,rid);out.putLong(PAPER,paper);out.putInt("selected",selected);super.onSaveInstanceState(out)}
    private fun initialize() = run("正在核对纸质答卷…"){
        target=null;centerVerified=false
        if(rid<=0 && paper>0)rid=db.findOngoingSessionForLaunch(paper,"private-paper","practice","paper_practice")?.first?:0
        if(rid<=0){
            val s=CloudSync.load(this)?:error("登录中心后才能开始新的纸质答卷")
            val capability=client.capability(s);StudyWriteGate.verify(this,s)
            require(db.syncState("recordSyncOwner").let{it==null||it==s.baseUrl+"\n"+s.identifier}){"本机答卷已绑定其他账号或中心，请先完成迁移"}
            val p=db.getPaper(paper)?:error("请先下载实际试卷")
            require(p.gid.isNotBlank()&&PrivateMixedPracticeRules.supports(p.questions,capability,PrivateMixedPracticeRules.enabled(this))){"仅支持已发布纯主观卷或已明确开放的权威普通混合卷"}
            val cfg=JSONObject().put("timingEnabled",false).put("durationMin",0).put("sessionMode","practice").put("order","paper")
            val selection=JSONObject().put("privatePaper",true).put("questionGids",JSONArray(p.questions.map{it.gid}))
            require(capability.snapshotVersion in listOf(0,com.lytree.qbank.data.db.PrivateQuestionEvidence.VERSION)){"中心权威题面版本暂不兼容"}
            val owner=if(capability.snapshotVersion==com.lytree.qbank.data.db.PrivateQuestionEvidence.VERSION) {
                selection.put("privateSnapshotVersion",capability.snapshotVersion)
                com.lytree.qbank.data.db.PrivateQuestionEvidence.Owner.of(s)?:error("中心账号未核实")
            }else null
            rid=db.ensureDraftRecord(paper,"practice",System.currentTimeMillis(),p.name+" · 纸质答卷","private-paper",p.questions.size,
                "android-private-"+UUID.randomUUID(),"practice","paper","paper_practice",cfg.toString(),selection.toString(),p.sourceKind.code,p.profile.code,
                p.questions.map{SessionItemSpec(it.id,paper,"paper",p.sourceKind.code,p.profile.code)},p.questions,privateEvidenceOwner=owner)
            val sync=RecordSyncCoordinator.sync(this,s,pushOnly=true);require(sync.errors.isEmpty()){"本机记录已建，中心尚未确认"}
        }
        val r=db.recordById(rid)?:error("答卷不存在");paper=r.paperId
        require(r.scope=="private-paper"&&r.isOngoing){"已交卷或原稿会话不匹配"}
        questions=db.sessionQuestions(rid);require(questions.isNotEmpty()&&(questions.all{it.type==QuestionType.SUBJECTIVE}||PrivateMixedPracticeRules.isMixed(questions)&&PrivateMixedPracticeRules.enabled(this))){"混合卷能力未开放，本地草稿保留"}
        selected=selected.coerceIn(questions.indices)
        readLocal()
        // A previous picker may have returned before Android killed our process. Restore only locally.
        ticket?.takeIf{it.uri!=null}?.let{t->
            try { finishLocalTicket(t) } catch(e:Exception) {
                readLocal()
                return@run "选择已保留，待恢复原稿："+(e.message?:"请重试")
            }
        }
        val session=CloudSync.load(this)
        if(session==null)return@run "离线：本机原稿保留；登录原账号并核对中心后才能上传或交卷"
        try{
            val sync=RecordSyncCoordinator.sync(this,session,pushOnly=true)
            require(sync.errors.isEmpty()){"中心尚未确认答卷"}
            val q=questions[selected]
            if(q.type==QuestionType.SUBJECTIVE)target=client.target(rid,q.id) else client.verifyQuestion(rid,q.id)
            centerVerified=true;readLocal()
            "仅上传明确选择的原始页；中心："+session.baseUrl
        } catch(e:CancellationException){throw e}
        catch(_:Exception){
            target=null
            "中心未核对或功能已关闭；本机原稿保留，暂不可上传或交卷"
        }
    }
    private fun readLocal(){
        val q=questions.getOrNull(selected)?:error("题面不存在")
        local=null;pending=emptyList();ticket=null;localAnswer=""
        local=PrivatePaperLocalScope.resolve(this,rid,q.id,allowObjective=true)
        if(q.type.objective){
            localAnswer=db.loadDraftAnswers(rid).singleOrNull{it.questionId==q.id}?.userAnswer.orEmpty()
            require(PrivateMixedPracticeRules.answerValid(q,localAnswer)){"本机客观答案格式异常，保留原稿并停止编辑"}
        }
        val l=local!!;pending=outbox.list(l.owner,l.record,l.question);ticket=outbox.pickerTicket(l.owner,l.record)
    }
    private fun dp(n:Int)=(n*resources.displayMetrics.density).toInt()
    private fun rowButton(label:String,enabled:Boolean,action:()->Unit)=MaterialButton(ContextThemeWrapper(this,R.style.FbGhostButton)).apply{
        text=label;isEnabled=enabled;alpha=if(enabled)1f else 0.5f;setOnClickListener{if(!busy)action()}
    }
    private fun show(v:View,visible:Boolean){v.visibility=if(visible)View.VISIBLE else View.GONE}
    private fun enable(v:View,enabled:Boolean){v.isEnabled=enabled;v.alpha=if(enabled)1f else 0.5f}
    private fun run(label:String,action:suspend()->String){
        if(busy)return
        busy=true;b.status.text=label;b.status.setTextColor(getColor(R.color.fb_text_secondary));render()
        lifecycleScope.launch {
            try{b.status.text=withContext(Dispatchers.IO){action()}}
            catch(e:CancellationException){throw e}
            catch(e:Exception){
                b.status.text="操作未确认，原稿/进度保留："+(e.message?:"请核对后重试")
                b.status.setTextColor(getColor(R.color.fb_danger))
            } finally{busy=false;render()}
        }
    }
    private fun render(){
        val identity=CloudSync.savedStudyIdentity(this)
        if(local?.owner?.let{it!=identity?.baseUrl+"\n"+identity?.accountId}==true){local=null;target=null;centerVerified=false;localAnswer="";pending=emptyList();ticket=null}
        val q=questions.getOrNull(selected)
        b.progress.text=q?.let{"第 "+(selected+1)+"/"+questions.size+" 题"}.orEmpty()
        enable(b.prev,!busy&&ticket==null&&selected>0);enable(b.next,!busy&&ticket==null&&selected<questions.lastIndex)
        if(q!=null&&renderedQuestion!=q.id){
            renderedQuestion=q.id;b.material.removeAllViews()
            if(q.material.isNotBlank())MaterialRenderer.render(this,b.material,q.material,night=false)
            MaterialRenderer.renderStemRich(this,b.material,q.stem,night=false)
        }
        val objective=q?.type?.objective==true
        b.objectiveChoices.removeAllViews()
        show(b.objectiveChoices,objective)
        if(objective&&q!=null){
            val chosen=localAnswer.split(",").filter{it.isNotBlank()}.toSet()
            val enabled=!busy&&local!=null&&ticket==null&&PrivateMixedPracticeRules.enabled(this)
            for(option in PrivateMixedPracticeRules.choices(q)){
                val label=(if(option.key in chosen)"✓ " else "")+option.key+" · "+option.text
                val checked=option.key in chosen
                val row=layoutInflater.inflate(R.layout.item_private_objective_option,b.objectiveChoices,false) as MaterialButton
                row.text=label;row.isSelected=checked;row.isEnabled=enabled;row.alpha=if(enabled)1f else 0.65f
                row.backgroundTintList=android.content.res.ColorStateList.valueOf(getColor(if(checked)R.color.fb_primary_bg else R.color.fb_card_bg))
                row.strokeColor=android.content.res.ColorStateList.valueOf(getColor(if(checked)R.color.fb_primary else R.color.fb_border))
                row.setTextColor(getColor(if(checked)R.color.fb_primary else R.color.fb_text_body))
                row.setOnClickListener{if(!busy)chooseObjective(q,option.key)}
                b.objectiveChoices.addView(row)
            }
        }
        show(b.received,!objective);show(b.pages,!objective);show(b.send,!objective)
        val t=target;val m=t?.manifest
        b.pages.removeAllViews()
        b.received.text=if(m==null)"中心收件未核对（本机只读恢复）" else "中心已接收 "+m.pages.size+"/"+m.expected+" 页"+if(m.missing.isEmpty())"" else "；缺页 "+m.missing.joinToString("、")
        if(t!=null&&m!=null){
            for((i,page) in m.pages.withIndex()){
                val text=TextView(this).apply{text="第 "+page.order+" 页 · "+page.bytes+" 字节 · 已校验收件";setTextColor(getColor(R.color.fb_text_body))}
                b.pages.addView(text)
                val controls=LinearLayout(this).apply{orientation=LinearLayout.HORIZONTAL}
                fun add(label:String,allowed:Boolean,action:()->Unit){controls.addView(rowButton(label,!busy&&allowed&&pending.isEmpty()&&ticket==null,action),LinearLayout.LayoutParams(0,dp(48),1f))}
                add("上移",i>0){reorder(t,i,-1)};add("下移",i<m.pages.lastIndex){reorder(t,i,1)};add("移除",true){removeReceived(t,page)}
                b.pages.addView(controls)
            }
            if(m.missing.isNotEmpty()&&pending.isEmpty()&&ticket==null)b.pages.addView(rowButton("以已接收原稿重新确定总页数",!busy){compact(t)})
            val key=t.question+":"+m.revision
            if(expectedKey!=key){expectedKey=key;b.expected.setText(maxOf(m.expected,if(m.missing.isEmpty())m.pages.size+1 else m.expected).coerceAtMost(t.capability.pages).toString())}
        }
        show(b.pickerActions,!objective&&t!=null)
        enable(b.picker,!busy&&t!=null&&pending.isEmpty()&&ticket==null)
        enable(b.expected,!busy&&t!=null&&pending.isEmpty()&&ticket==null)
        val lines=pending.map{"本机加密待发：第 "+it.order+" 页，"+it.bytes+" 字节；未发送"}+
            listOfNotNull(ticket?.let{if(it.uri==null)"系统选择尚未完成；可以取消后重新选择。" else "已选择原稿，尚待完成本机加密保存。"})
        show(b.pending,lines.isNotEmpty());b.pending.text=lines.joinToString("\n")
        enable(b.send,!busy&&t!=null&&pending.size==1&&ticket==null)
        show(b.cancelPending,pending.size==1);enable(b.cancelPending,!busy&&t!=null&&ticket==null)
        show(b.recoverPicker,ticket?.uri!=null);enable(b.recoverPicker,!busy&&ticket?.uri!=null)
        show(b.cancelPicker,ticket!=null);enable(b.cancelPicker,!busy&&ticket!=null)
        enable(b.refresh,!busy);enable(b.submit,!busy&&centerVerified&&local!=null&&ticket==null)
    }
    private fun navigate(diff:Int){
        if(busy||questions.isEmpty()||ticket!=null)return
        selected=(selected+diff).coerceIn(questions.indices);target=null;local=null;pending=emptyList();ticket=null
        initialize()
    }
    private fun chooseObjective(q:Question,key:String){
        run("正在保存本机客观答案…"){
            require(PrivateMixedPracticeRules.enabled(this)&&q.id==questions[selected].id)
            val bound=PrivatePaperLocalScope.resolve(this,rid,q.id,allowObjective=true)
            require(bound==local&&outbox.pickerTicket(bound.owner,bound.record)==null)
            val previous=db.loadDraftAnswers(rid).singleOrNull{it.questionId==q.id}?.userAnswer.orEmpty()
            require(PrivateMixedPracticeRules.answerValid(q,previous))
            val next=PrivateMixedPracticeRules.next(q,previous,key)
            val now=System.currentTimeMillis()
            val state=AnswerState.text(q.id,next,q.type.code,now)
            require(db.saveDraftAnswer(rid,q.id,state.toEnvelopeJson().toString(),next,clientUpdatedAt=now)){"本机草稿写入失败"}
            readLocal()
            "客观答案已保存本机；交卷前将核对全部题面"
        }
    }
    private fun choose(){
        val t=target?:return;val m=t.manifest
        val order=m.missing.firstOrNull()?:m.expected+1
        val desired=b.expected.text.toString().toIntOrNull()
        if(desired==null||order !in 1..t.capability.pages||desired !in order..t.capability.pages){
            b.status.text="页序或总页数无效";b.status.setTextColor(getColor(R.color.fb_danger));return
        }
        run("准备系统文件选择器…"){
            val l=PrivatePaperLocalScope.resolve(this,rid,t.localQuestion)
            require(CloudSync.load(this)==t.session&&l.owner==t.owner&&l.record==t.record&&l.question==t.question)
            require(outbox.pickerTicket(l.owner,l.record)==null&&outbox.list(l.owner,l.record,l.question).isEmpty()){"已有未完成选择或待发原稿"}
            val p=PrivatePageOutbox.PickerTicket("page-"+UUID.randomUUID(),l.question,l.localQuestion,order,desired,m.revision,t.capability.pageBytes)
            outbox.savePickerTicket(l.owner,l.record,p);readLocal()
            withContext(Dispatchers.Main){picker.launch(arrayOf("image/png","image/jpeg"))}
            "系统选择原稿，尚未外发"
        }
    }
    private fun completeResult(uri:Uri?,hasGrant:Boolean){
        run("核对系统选择结果…"){
            val localPrior=local
            val l=try {PrivatePaperLocalScope.resolve(this,rid,questions.getOrNull(selected)?.id?:error("答卷未确认"))}catch(e:Exception){uri?.let{runCatching{contentResolver.releasePersistableUriPermission(it,Intent.FLAG_GRANT_READ_URI_PERMISSION)}};throw e}
            require(localPrior?.owner==l.owner && localPrior.record==l.record){"原答卷归属已变化"}
            val p=outbox.pickerTicket(l.owner,l.record)?:error("找不到已绑定的原稿选择，请重新选择")
            if(uri==null){outbox.clearPickerTicket(l.owner,l.record,p.id);readLocal();return@run "已取消选择；未发送原稿"}
            if(uri.scheme!="content")error("系统选择未提供可安全读取的图片；原件未修改")
            // Commit source grant and stable page target before copying; on interruption we reuse the same ticket.
            outbox.savePickerTicket(l.owner,l.record,p.copy(uri=uri.toString()))
            readLocal();try{finishLocalTicket(ticket!!)}catch(e:Exception){if(!hasGrant)error("此来源只提供临时读取权限，加密保存未完成；原始文件未修改，请取消后重选") else throw e}
            "待发原稿已加密保留；明确确认后才上传"
        }
    }
    private fun finishLocalTicket(p:PrivatePageOutbox.PickerTicket){
        val l=PrivatePaperLocalScope.resolve(this,rid,p.localQuestion)
        require(l.question==p.question)
        outbox.completePicker(l.owner,l.record,p)
        p.uri?.let{runCatching{contentResolver.releasePersistableUriPermission(Uri.parse(it),Intent.FLAG_GRANT_READ_URI_PERMISSION)}}
        selected=questions.indexOfFirst{it.id==p.localQuestion}.coerceAtLeast(0)
        if(target?.question!=l.question)target=null
        readLocal()
    }
    private fun recoverTicket(){run("正在恢复系统选择的原稿…"){readLocal();finishLocalTicket(ticket?:error("没有未完成选择"));"已恢复本机加密待发；未发送"}}
    private fun cancelTicket(){
        FbDialog.confirm(this,"取消尚未完成的本机选择？不会修改选取来源，也不会删除已收到原稿。",okText="确认取消",cancelText="返回",onOk={
            run("取消未完成选择…"){
                val l=local?:error("无法核对账号");val p=outbox.pickerTicket(l.owner,l.record)?:error("没有未完成选择")
                outbox.clearPickerTicket(l.owner,l.record,p.id);p.uri?.let{runCatching{contentResolver.releasePersistableUriPermission(Uri.parse(it),Intent.FLAG_GRANT_READ_URI_PERMISSION)}}
                readLocal();"已取消选择，原始文件保留"
            }
        })
    }
    internal fun stageSelectedUri(uri:Uri,desired:Int){
        // Synthetic fixture hook; the normal user flow uses OpenDocument and the durable ticket.
        val t=target?:error("答卷尚未确认");run("加密保存所选原稿…"){
            val l=PrivatePaperLocalScope.resolve(this,rid,t.localQuestion);require(l.owner==t.owner&&CloudSync.load(this)==t.session)
            require(outbox.list(t.owner,t.record,t.question).isEmpty()&&outbox.pickerTicket(t.owner,t.record)==null)
            outbox.stage(t.owner,t.record,t.question,uri,t.manifest.missing.firstOrNull()?:t.manifest.expected+1,desired,t.manifest.revision,maxBytes=t.capability.pageBytes);readLocal()
            "待发原稿已加密保留；请确认上传"
        }
    }
    private fun cancelPending(){
        val t=target?:return
        FbDialog.confirm(this,"仅移除本机待发副本，选取来源仍保留；不删除中心已接收页。",okText="确认移除",cancelText="取消",onOk={
            run("核对待发副本…"){
                val latest=client.target(rid,t.localQuestion);val queued=outbox.list(t.owner,t.record,t.question).single()
                require(latest.manifest.pages.none{it.id==queued.id}){"中心已收到该页，请刷新确认"}
                outbox.remove(t.owner,t.record,t.question,queued.id);readLocal();"已移除明确取消的本机待发副本"
            }
        })
    }
    private fun reorder(t:PrivatePaperPracticeClient.Target,i:Int,d:Int)=run("核对原稿页序…"){
        val pages=t.manifest.pages;val j=i+d;require(j in pages.indices)
        val placements=pages.mapIndexed{k,p->p.id to if(k==i)pages[j].order else if(k==j)pages[i].order else p.order}
        client.changeOrder(t,placements,t.manifest.expected);target=client.target(rid,t.localQuestion);readLocal();"页序已确认"
    }
    private fun compact(t:PrivatePaperPracticeClient.Target)=FbDialog.confirm(this,"确认按现有原稿重新确定总页数？被取消的缺页将不再等待。",okText="确认页数",cancelText="取消",onOk={
        run("核对总页数…"){client.changeOrder(t,t.manifest.pages.mapIndexed{i,p->p.id to i+1},t.manifest.pages.size);target=client.target(rid,t.localQuestion);readLocal();"总页数已确认"}
    })
    private fun removeReceived(t:PrivatePaperPracticeClient.Target,page:PrivateAnswerPagesClient.Page)=FbDialog.confirm(this,"确认移除中心第 "+page.order+" 页原稿？本机选取来源不受影响。",okText="确认移除",cancelText="取消",onOk={
        run("核对移除原稿…"){client.removeReceived(t,page);target=client.target(rid,t.localQuestion);readLocal();"已确认移除；请补齐缺页或确认现有页数"}
    })
    private fun send(){
        val t=target?:return
        FbDialog.confirm(this,"将本机待发原稿发送至 "+t.session.baseUrl+"？只接收当前题私有原稿，不调用AI。",okText="确认上传",cancelText="取消",onOk={
            run("正在核对并上传待发原稿…"){
                require(outbox.pickerTicket(t.owner,t.record)==null)
                val p=outbox.list(t.owner,t.record,t.question).single();client.send(t,p)
                val q=questions[selected]
            if(q.type==QuestionType.SUBJECTIVE)target=client.target(rid,q.id) else client.verifyQuestion(rid,q.id)
            centerVerified=true;readLocal();"中心已确认原稿收件，校验一致"
            }
        })
    }
    private fun confirmSubmit(){
        if(!centerVerified||local==null)return
        FbDialog.confirm(this,"交卷前逐题核对全部题面、客观答案和主观原稿；存在缺页或待发页立即阻止。确认完成后不再编辑。",okText="核对并交卷",cancelText="取消",onOk={
            run("交卷前核对私有原稿和客观答案…"){
                val s=CloudSync.load(this)?:error("请先登录");StudyWriteGate.verify(this,s)
                val cap=client.capability(s)
                require(PrivateMixedPracticeRules.supports(questions,cap,PrivateMixedPracticeRules.enabled(this))){"答卷类型或能力已变化"}
                if(PrivateMixedPracticeRules.isMixed(questions)){
                    val sync=RecordSyncCoordinator.sync(this,s,pushOnly=true)
                    require(sync.errors.isEmpty()){"中心尚未确认客观答题草稿"}
                }
                val verified=questions.map{client.verifyQuestion(rid,it.id)}
                require(verified.all{it.session==s&&it.owner==verified.first().owner&&it.record==verified.first().record})
                require(outbox.pickerTicket(verified.first().owner,verified.first().record)==null){"存在尚未完成的原稿选择"}
                for(v in verified)require(outbox.list(v.owner,v.record,v.question).isEmpty()){"存在未确认的本机待发原稿"}
                val targets=questions.filter{it.type==QuestionType.SUBJECTIVE}.associate{it.id to client.target(rid,it.id)}
                for(t in targets.values)require(t.manifest.missing.isEmpty()){"存在缺页，不能交卷"}
                if(PrivateMixedPracticeRules.isMixed(questions))require(targets.values.all{it.manifest.pages.isNotEmpty()}){"混合卷每道主观题均需完整原稿"}
                else require(targets.values.any{it.manifest.pages.isNotEmpty()}){"请至少接收一页实际原稿"}
                val row=db.recordById(rid)?:error("答卷不存在")
                val drafts=db.loadDraftAnswers(rid).associateBy{it.questionId}
                val results=questions.map{q->
                    if(q.type==QuestionType.SUBJECTIVE)Judge.judge(q,"").let{if(targets.getValue(q.id).manifest.pages.isNotEmpty())it.copy(pending=false,pendingReview=true,reviewStatus="pending_review")else it}
                    else {
                        val value=drafts[q.id]?.userAnswer.orEmpty()
                        require(PrivateMixedPracticeRules.answerValid(q,value)){"客观答案格式不符合冻结题型"}
                        // Local deterministic result is provisional; explicit center grading supplies formal signed evidence.
                        Judge.judge(q,value,state=AnswerState.text(q.id,value,q.type.code,drafts[q.id]?.clientUpdatedAt?:0L))
                    }
                }
                val now=System.currentTimeMillis()
                db.finishSubmission(paper,rid,row.copy(mode="practice",status="done",submittedAt=now,durationSec=((now-row.startedAt)/1000).coerceAtMost(Int.MAX_VALUE.toLong()).toInt(),
                    score=results.sumOf{it.earned},fullScore=questions.sumOf{it.score},answeredCount=results.count{it.userAnswer.isNotBlank()}+targets.values.count{it.manifest.pages.isNotEmpty()},totalCount=questions.size),results,"private-paper")
                val sync=RecordSyncCoordinator.sync(this,s);require(sync.errors.isEmpty()){"交卷已保存本机，中心尚未确认，请同步后核对"}
                for(t in targets.values.filter{it.manifest.pages.isNotEmpty()}){
                    val m=PrivateAnswerPagesClient(this).manifest(t.record,t.question)?:error("交卷原稿收件待核对")
                    require(m.frozenAt>0&&m.frozenAnswerRev>0&&m.missing.isEmpty()&&m.pages==t.manifest.pages){"交卷原稿冻结未确认"}
                }
                withContext(Dispatchers.Main){startActivity(Intent(this@PrivatePaperPracticeActivity,ReportActivity::class.java).putExtra(ReportActivity.EXTRA_RECORD_ID,rid));finish()}
                "中心已确认交卷"
            }
        })
    }
}