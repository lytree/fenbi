package com.lytree.qbank.ui.paper

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.lytree.qbank.R
import com.google.android.material.button.MaterialButton
import android.widget.*
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.data.ai.*
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.*
import com.lytree.qbank.engine.Judge
import com.lytree.qbank.ui.ReportActivity
import com.lytree.qbank.ui.render.MaterialRenderer
import com.lytree.qbank.ui.widget.FbDialog
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Explicit paper-only, untimed activity. Never shares the ordinary/timed examination picker. */
class PrivatePaperPracticeActivity:AppCompatActivity(){
    companion object {const val PAPER="private_paper_id";const val RECORD="private_record_id"}
    private val db by lazy{QBankDb.get(this)}
    private val client by lazy{PrivatePaperPracticeClient(this)}
    private val outbox by lazy{PrivatePageOutbox(this)}
    private var rid=0L
    private var paper=0L
    private var questions=emptyList<Question>()
    private var selected=0
    private var target:PrivatePaperPracticeClient.Target?=null
    private var busy=false
    private var pending:List<PrivatePageOutbox.Pending> = emptyList()
    private lateinit var body:LinearLayout
    private lateinit var status:TextView
    private lateinit var title:TextView
    private lateinit var pickerButton:Button
    private lateinit var sendButton:Button
    private lateinit var submitButton:Button
    private lateinit var expected:EditText
    private var picking:PrivatePaperPracticeClient.Target?=null
    private var pickingOrder=0
    private var pickingExpected=0
    private lateinit var prev:Button
    private lateinit var next:Button
    private val picker=registerForActivityResult(ActivityResultContracts.OpenDocument()){uri->
        val t=picking;picking=null
        if(uri!=null&&t!=null)stage(t,uri,pickingOrder,pickingExpected)
        else if(uri!=null) status.text="选择未关联到当前答卷，原始文件未修改；请重新核对后选择。"
    }
    override fun onCreate(state:Bundle?){
        super.onCreate(state)
        rid=state?.getLong(RECORD)?:intent.getLongExtra(RECORD,0)
        paper=intent.getLongExtra(PAPER,0)
        val scroll=ScrollView(this);body=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(dp(18),dp(16),dp(18),dp(16));setBackgroundColor(getColor(R.color.fb_page_bg))}
        scroll.addView(body);setContentView(scroll)
        ViewCompat.setOnApplyWindowInsetsListener(scroll){v,insets->val i=insets.getInsets(WindowInsetsCompat.Type.systemBars());v.setPadding(i.left,i.top,i.right,i.bottom);insets}
        status=TextView(this).apply{setTextColor(getColor(R.color.fb_text_secondary));textSize=14f}
        title=TextView(this).apply{textSize=20f;setTextColor(getColor(R.color.fb_text_title))};body.addView(title);body.addView(status)
        val nav=LinearLayout(this).apply{orientation=LinearLayout.HORIZONTAL}
        prev=styled("上一题"){navigate(-1)};next=styled("下一题"){navigate(1)}
        nav.addView(prev,LinearLayout.LayoutParams(0,dp(48),1f));nav.addView(next,LinearLayout.LayoutParams(0,dp(48),1f));body.addView(nav)
        expected=EditText(this).apply{hint="预计页数（缺页先补）";inputType=android.text.InputType.TYPE_CLASS_NUMBER}
        pickerButton=styled("选择PNG / JPEG原稿"){choose()}
        sendButton=styled("确认上传本机待发原稿",true){send()}
        submitButton=styled("确认交卷并冻结原稿",true){confirmSubmit()}
        run("正在确认不限时纸质练习…"){
            val s=CloudSync.load(this@PrivatePaperPracticeActivity)?:error("登录中心后才能使用纸质答卷")
            client.capability(s);StudyWriteGate.verify(this@PrivatePaperPracticeActivity,s)
            require(db.syncState("recordSyncOwner").let{it==null||it==s.baseUrl+"\n"+s.identifier}){"本机答卷已绑定其他账号或中心，请先完成迁移"}
            if(rid<=0){
                rid=db.findOngoingSessionForLaunch(paper,"private-paper","practice","paper_practice")?.first?:0
                if(rid<=0){
                    val p=db.getPaper(paper)?:error("请先下载实际试卷")
                    require(!p.gid.isNullOrBlank() && p.questions.isNotEmpty() && p.questions.all{it.type==QuestionType.SUBJECTIVE && it.gid.isNotBlank() && it.score.isFinite() && it.score>0}){"当前版本仅开放已发布的纯主观题试卷"}
                    val cfg=JSONObject().put("timingEnabled",false).put("durationMin",0).put("sessionMode","practice").put("order","paper")
                    val selection=JSONObject().put("privatePaper",true).put("questionGids",JSONArray(p.questions.map{it.gid}))
                    rid=db.ensureDraftRecord(paper,"practice",System.currentTimeMillis(),p.name+" · 纸质答卷","private-paper",p.questions.size,
                        "android-private-"+UUID.randomUUID(),"practice","paper","paper_practice",cfg.toString(),selection.toString(),p.sourceKind.code,p.profile.code,
                        p.questions.map{SessionItemSpec(it.id,paper,"paper",p.sourceKind.code,p.profile.code)},p.questions)
                }
            }
            val r=db.recordById(rid)?:error("记录不存在");paper=r.paperId
            require(r.scope=="private-paper" && r.isOngoing)
            questions=db.sessionQuestions(rid)
            require(questions.isNotEmpty()&&questions.all{it.type==QuestionType.SUBJECTIVE})
            val report=RecordSyncCoordinator.sync(this@PrivatePaperPracticeActivity,s,pushOnly=true)
            require(report.errors.isEmpty()){"记录尚未同步，不能上传原稿"}
            target=client.target(rid,questions[selected].id)
            updatePending()
            "仅上传明确选择的原始页；中心："+s.baseUrl
        }
    }
    override fun onSaveInstanceState(out:Bundle){out.putLong(RECORD,rid);super.onSaveInstanceState(out)}
    private fun dp(n:Int)=(n*resources.displayMetrics.density).toInt()
    private fun styled(label:String,primary:Boolean=false,action:()->Unit)=MaterialButton(this).apply {
        text=label;isAllCaps=false;cornerRadius=dp(10);minHeight=dp(48)
        backgroundTintList=android.content.res.ColorStateList.valueOf(getColor(if(primary)R.color.fb_primary_solid else R.color.fb_primary_soft))
        setTextColor(getColor(if(primary)R.color.fb_text_on_primary else R.color.fb_primary));setOnClickListener{if(!busy)action()}
    }
    private fun button(label:String,action:()->Unit)=styled(label,false,action).also{body.addView(it)}
    private fun run(label:String,action:suspend()->String){
        if(busy)return;busy=true;status.text=label;render()
        lifecycleScope.launch{
            try {status.text=withContext(Dispatchers.IO){action()}}
            catch(e:CancellationException){throw e}
            catch(e:Exception){status.text="操作未确认，原稿/进度保留："+(e.message?:"请核对后重试")}
            finally{busy=false;render()}
        }
    }
    private fun render(){
        while(body.childCount>3)body.removeViewAt(3)
        val q=questions.getOrNull(selected);title.text="纸质答卷（不限时）"+(q?.let{" · 第 "+(selected+1)+"/"+questions.size+" 题"}?:"")
        prev.isEnabled=!busy&&selected>0;next.isEnabled=!busy&&selected<questions.lastIndex
        prev.alpha=if(prev.isEnabled)1f else 0.5f;next.alpha=if(next.isEnabled)1f else 0.5f
        if(q!=null){
            val material=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL}
            if(q.material.isNotBlank())MaterialRenderer.render(this,material,q.material,night=false)
            MaterialRenderer.renderStemRich(this,material,q.stem,night=false)
            body.addView(material)
        }
        val t=target
        if(t!=null&&!busy){
            val m=t.manifest
            val info=TextView(this).apply{text="中心已接收 "+m.pages.size+"/"+m.expected+" 页"+if(m.missing.isEmpty())"" else "；缺页 "+m.missing.joinToString("、")}
            body.addView(info)
            // Read encrypted queue on IO during action. Never infer success from a local chosen file.
            for((i,page) in m.pages.withIndex()){
                body.addView(TextView(this).apply{text="第 "+page.order+" 页 · "+page.bytes+" 字节 · 已校验收件"})
                val controls=LinearLayout(this).apply{orientation=LinearLayout.HORIZONTAL}
                fun add(label:String,enabled:Boolean,action:()->Unit){controls.addView(styled(label,false,action).apply{isEnabled=enabled&&pending.isEmpty()},LinearLayout.LayoutParams(0,dp(48),1f))}
                add("上移",i>0){reorder(t,i,-1)};add("下移",i<m.pages.lastIndex){reorder(t,i,1)};add("移除",true){removeReceived(t,page)}
                body.addView(controls)
            }
            if(m.missing.isNotEmpty()&&pending.isEmpty())button("以已接收原稿重新确定总页数"){compact(t)}
            expected.setText(maxOf(m.expected,if(m.missing.isEmpty()) m.pages.size+1 else m.expected).coerceAtMost(t.capability.pages).toString())
            body.addView(TextView(this).apply{text="添加下一页后的总页数（可先声明全部预计页数）";setTextColor(getColor(R.color.fb_text_secondary))})
            body.addView(expected)
            body.addView(pickerButton);body.addView(sendButton)
            pickerButton.isEnabled=pending.isEmpty();sendButton.isEnabled=pending.isNotEmpty()
            pickerButton.alpha=if(pickerButton.isEnabled)1f else 0.5f;sendButton.alpha=if(sendButton.isEnabled)1f else 0.5f
            if(pending.isNotEmpty()) {
                body.addView(TextView(this).apply{text="本机加密待发：第 "+pending.single().order+" 页，"+pending.single().bytes+" 字节"})
                button("移除本机待发页（保留选取来源）"){cancelPending(t)}
            }
            button("刷新确认收件 / 重试连接"){refresh()}
            body.addView(submitButton)
        }else if(!busy){button("重试连接"){refresh()}}
    }
    private fun refresh(){run("核对中心答卷…"){val s=CloudSync.load(this)?:error("请先登录");val r=RecordSyncCoordinator.sync(this,s,pushOnly=true)
        require(r.errors.isEmpty());target=client.target(rid,questions[selected].id);updatePending();"已刷新收件状态"}}
    private fun navigate(diff:Int){if(busy||questions.isEmpty())return;selected=(selected+diff).coerceIn(questions.indices);target=null;refresh()}
    private fun updatePending(){target?.let{pending=outbox.list(it.owner,it.record,it.question)}}
    private fun cancelPending(t:PrivatePaperPracticeClient.Target){
        FbDialog.confirm(this,"仅移除本机待发副本，选取来源仍保留；不删除中心已接收页。",okText="确认移除",cancelText="取消",onOk={run("核对待发副本…"){
            require(CloudSync.load(this)==t.session);val latest=client.target(rid,t.localQuestion)
            val queued=outbox.list(t.owner,t.record,t.question).single()
            require(latest.manifest.pages.none{it.id==queued.id}){"中心已收到该页，请刷新确认，不应作为本机未发页移除"}
            outbox.remove(t.owner,t.record,t.question,queued.id);updatePending();"已移除明确取消的本机待发副本"
        }})
    }
    private fun choose(){
        val t=target?:return;val m=t.manifest
        val order=m.missing.firstOrNull()?:m.expected+1
        val desired=expected.text.toString().toIntOrNull()?:return
        if(order !in 1..t.capability.pages||desired !in order..t.capability.pages){status.text="页序或总页数无效";return}
        picking=t;pickingOrder=order;pickingExpected=desired
        picker.launch(arrayOf("image/png","image/jpeg"))
    }
    internal fun stageSelectedUri(uri:Uri,desired:Int){ val t=target?:error("答卷尚未确认");stage(t,uri,t.manifest.missing.firstOrNull()?:t.manifest.expected+1,desired) }
    private fun stage(t:PrivatePaperPracticeClient.Target,uri:Uri,order:Int,desired:Int){
        run("加密保存所选原稿…"){
            require(outbox.list(t.owner,t.record,t.question).isEmpty()){"先上传或保留现有待发页，不重复选页"}
            require(CloudSync.load(this)==t.session);outbox.stage(t.owner,t.record,t.question,uri,order,desired,t.manifest.revision);updatePending()
            "待发原稿已加密保留；请确认上传，失败/取消可重新打开本卷核对"
        }
    }
    private fun reorder(t:PrivatePaperPracticeClient.Target,i:Int,d:Int){run("核对原稿页序…"){
        val pages=t.manifest.pages;val j=i+d;require(j in pages.indices)
        val placements=pages.mapIndexed{k,p->p.id to if(k==i)pages[j].order else if(k==j)pages[i].order else p.order}
        client.changeOrder(t,placements,t.manifest.expected);target=client.target(rid,t.localQuestion);updatePending();"页序已确认"
    }}
    private fun compact(t:PrivatePaperPracticeClient.Target){FbDialog.confirm(this,"确认按现有原稿重新确定总页数？被取消的缺页将不再等待。",okText="确认页数",cancelText="取消",onOk={run("核对总页数…"){
        client.changeOrder(t,t.manifest.pages.mapIndexed{i,p->p.id to i+1},t.manifest.pages.size);target=client.target(rid,t.localQuestion);updatePending();"总页数已确认"
    }})}
    private fun removeReceived(t:PrivatePaperPracticeClient.Target,page:PrivateAnswerPagesClient.Page){FbDialog.confirm(this,"确认移除中心第 "+page.order+" 页原稿？本机选取来源不受影响。",okText="确认移除",cancelText="取消",onOk={run("核对移除原稿…"){
        client.removeReceived(t,page);target=client.target(rid,t.localQuestion);updatePending();"已确认移除；请补齐缺页或确认现有页数"
    }})}
    private fun send(){
        val t=target?:return
        FbDialog.confirm(this,"将本机待发原稿发送至 "+t.session.baseUrl+"？只接收当前题私有原稿，不调用AI。",okText="确认上传",cancelText="取消",onOk={
            run("正在核对并上传待发原稿…"){
                val pending=outbox.list(t.owner,t.record,t.question)
                require(pending.size==1){"本题没有待发原稿"}
                client.send(t,pending.single());target=client.target(rid,questions[selected].id);updatePending()
                "中心已确认原稿收件，校验一致"
            }
        })
    }
    private fun confirmSubmit(){
        if(target==null)return
        FbDialog.confirm(this,"交卷前在线核对每题全部页序；缺页或待发页会阻止交卷。确认冻结后不能再补传。",okText="核对并交卷",cancelText="取消",onOk={
            run("交卷前核对私有原稿…"){
                val s=CloudSync.load(this)?:error("请先登录");StudyWriteGate.verify(this,s)
                val targets=questions.map{client.target(rid,it.id)}
                for(t in targets){require(outbox.list(t.owner,t.record,t.question).isEmpty()){"存在尚未确认的本机待发原稿"};require(t.manifest.missing.isEmpty()){"存在缺页，不能交卷"}}
                require(targets.any{it.manifest.pages.isNotEmpty()}){"至少添加一页答卷原稿"}
                val row=db.recordById(rid)?:error("答卷不存在")
                val results=questions.mapIndexed{i,q->Judge.judge(q,"").let{if(targets[i].manifest.pages.isNotEmpty())it.copy(pending=false,pendingReview=true,reviewStatus="pending_review")else it}}
                val now=System.currentTimeMillis()
                db.finishSubmission(paper,rid,row.copy(mode="practice",status="done",submittedAt=now,durationSec=((now-row.startedAt)/1000).coerceAtMost(Int.MAX_VALUE.toLong()).toInt(),
                    score=0.0,fullScore=questions.sumOf{it.score},answeredCount=targets.count{it.manifest.pages.isNotEmpty()},totalCount=questions.size),results,"private-paper")
                val sync=RecordSyncCoordinator.sync(this,s)
                require(sync.errors.isEmpty()){"交卷已本机保存，中心尚未确认；请同步核对"}
                for(t in targets.filter{it.manifest.pages.isNotEmpty()}){
                    val m=PrivateAnswerPagesClient(this).manifest(t.record,t.question)?:error("中心冻结收件待核对")
                    require(m.frozenAt>0&&m.frozenAnswerRev>0 &&m.missing.isEmpty()&&m.pages==t.manifest.pages){"中心冻结收件待确认"}
                }
                withContext(Dispatchers.Main){startActivity(Intent(this@PrivatePaperPracticeActivity,ReportActivity::class.java).putExtra(ReportActivity.EXTRA_RECORD_ID,rid));finish()}
                "中心已确认交卷"
            }
        })
    }
}
