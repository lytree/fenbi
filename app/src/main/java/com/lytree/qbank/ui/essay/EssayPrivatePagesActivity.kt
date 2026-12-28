package com.lytree.qbank.ui.essay

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.BuildConfig
import com.lytree.qbank.R
import com.lytree.qbank.data.ai.EssayPrivatePageClient
import com.lytree.qbank.data.ai.EssayPageEditPlan
import com.lytree.qbank.data.ai.PrivateAnswerPagesClient
import com.lytree.qbank.data.ai.PrivatePageOutbox
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.databinding.ActivityEssayPrivatePagesBinding
import com.lytree.qbank.databinding.ItemEssayOriginalPageBinding
import com.lytree.qbank.databinding.DialogEssayOriginalImageBinding
import com.lytree.qbank.ui.layout.applyNavBarBottomPadding
import com.lytree.qbank.ui.render.MaterialRenderer
import com.lytree.qbank.ui.widget.FbDialog
import kotlinx.coroutines.*
import java.util.UUID

/** Separate managed essay original-page screen; reuse ordinary paper original controls and encrypted outbox. */
class EssayPrivatePagesActivity:AppCompatActivity(){
    companion object{
        const val RECORD="essay_original_record";const val QUESTION="essay_original_question"
        const val OWNER="essay_original_owner";const val POSITION="essay_original_position"
        fun enabled(context:android.content.Context)=context.resources.getBoolean(R.bool.essay_native_private_pages_enabled)||
            (BuildConfig.DEBUG&&context.packageName.endsWith(".bankqa"))
    }
    private lateinit var b:ActivityEssayPrivatePagesBinding
    private val api by lazy{EssayPrivatePageClient(this)}
    private val outbox by lazy{PrivatePageOutbox(this)}
    private var record="";private var question="";private var owner="";private var position=-1
    private var target:EssayPrivatePageClient.Target?=null
    private var ticket:PrivatePageOutbox.PickerTicket?=null
    private var pending=emptyList<PrivatePageOutbox.Pending>()
    private var imageDialog:android.app.Dialog?=null
    private var editDialog:android.app.Dialog?=null
    private var renderedPages:List<PrivateAnswerPagesClient.Page>?=null
    private var renderedSubmitted:Boolean?=null
    private var busy=false;private var expectedKey="";private var shown=false;private var localKnown=false
    private fun owns():Boolean=CloudSync.savedStudyIdentity(this)?.let{!it.accountId.isNullOrBlank()&&EssayPrivatePageClient.owner(it.baseUrl,it.accountId!!)==owner}==true
    private val picker=registerForActivityResult(ActivityResultContracts.OpenDocument()){uri->
        uri?.let{runCatching{contentResolver.takePersistableUriPermission(it,Intent.FLAG_GRANT_READ_URI_PERMISSION)}}
        lifecycleScope.launch{while(busy)delay(30);if(owns())completeResult(uri)else release(uri?.toString())}
    }
    override fun onCreate(state:Bundle?){
        super.onCreate(state)
        val data=state?:intent.extras?:Bundle()
        record=data.getString(RECORD).orEmpty();question=data.getString(QUESTION).orEmpty();owner=data.getString(OWNER).orEmpty();position=data.getInt(POSITION,-1)
        if(!enabled(this)||record.isBlank()||question.isBlank()||position<0||!owns()){finish();return}
        b=ActivityEssayPrivatePagesBinding.inflate(layoutInflater);setContentView(b.root);b.titleBar.setTitle("申论专用原稿");b.titleBar.onBack={finish()}
        b.bottomBar.applyNavBarBottomPadding();b.prev.visibility=View.GONE;b.next.visibility=View.GONE
        b.submit.text="返回申论答题卡";b.submit.setOnClickListener{finish()}
        b.picker.setOnClickListener{choose()};b.send.setOnClickListener{send()};b.refresh.setOnClickListener{refresh(true)}
        b.organizePages.setOnClickListener{organizePages()}
        b.cancelPending.setOnClickListener{cancelPending()};b.cancelPicker.setOnClickListener{cancelTicket()};b.recoverPicker.setOnClickListener{recover()}
        refresh(true)
        lifecycleScope.launch{while(isActive){delay(250);controls()}}
        lifecycleScope.launch{while(isActive){delay(2000);if(target?.attempt?.submitted!=true&&!busy&&editDialog?.isShowing!=true&&lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))refresh(false)}}
    }
    override fun onSaveInstanceState(out:Bundle){out.putString(RECORD,record);out.putString(QUESTION,question);out.putString(OWNER,owner);out.putInt(POSITION,position);super.onSaveInstanceState(out)}
    private fun run(label:String?,action:suspend()->String){
        if(busy||!owns())return
        busy=true;if(label!=null){b.status.text=label;b.status.setTextColor(getColor(R.color.fb_text_secondary))};controls()
        lifecycleScope.launch{
            try {val msg=withContext(Dispatchers.IO){action()};if(msg.isNotBlank()&&owns()){b.status.text=msg;b.status.setTextColor(getColor(R.color.fb_text_secondary))}}
            catch(e:CancellationException){throw e}
            catch(e:Exception){target=null;if(owns())withContext(Dispatchers.IO){runCatching{readLocal()}};b.status.text="中心未核对；原稿保留，不自动发送："+(e.message?:"请刷新");b.status.setTextColor(getColor(R.color.fb_danger))}
            finally{busy=false;render()}
        }
    }
    private fun readLocal(){
        require(owns());pending=outbox.list(owner,record,question);ticket=outbox.pickerTicket(owner,record);localKnown=true
    }
    private fun refresh(manual:Boolean)=run(if(manual)"正在核对中心原稿…" else null){
        if(manual||!localKnown)readLocal()
        val active=CloudSync.load(this)?:error("请登录原账号；本机待发副本不会丢失")
        val cur=api.target(active,record,question);require(cur.owner==owner&&cur.question.position==position)
        target=cur
        var reconciled=false;pending.forEach{if(api.reconcile(cur,it))reconciled=true};if(reconciled)readLocal()
        if(cur.attempt.submitted)"中心已冻结；未收原稿不计入答卷" else if(!cur.canWrite())"中心截止或收件已关闭；未收原稿保留" else if(manual)"中心："+active.baseUrl+"；仅明确确认后发送原始页" else ""
    }
    private fun render(){
        if(!owns()){target=null;ticket=null;pending=emptyList();b.material.removeAllViews();b.pages.removeAllViews();renderedPages=null;renderedSubmitted=null;b.pending.text="";b.received.text="中心账号已变化";controls();return}
        val cur=target
        if(cur!=null&&!shown){shown=true;b.material.removeAllViews();if(cur.question.material.isNotBlank())MaterialRenderer.render(this,b.material,cur.question.material,false);MaterialRenderer.renderStemRich(this,b.material,cur.question.stem,false)}
        b.received.text=cur?.manifest?.let{"中心已接收 "+it.pages.size+"/"+it.expected+" 页"+if(it.missing.isNotEmpty())"；缺 "+it.missing.joinToString("、")else ""}?:"原稿收件状态未知"
        // Do not replace actual row views during every read-only center poll.
        if(renderedPages!=cur?.manifest?.pages||renderedSubmitted!=cur?.attempt?.submitted){
            renderedPages=cur?.manifest?.pages;renderedSubmitted=cur?.attempt?.submitted
            b.pages.removeAllViews()
            cur?.manifest?.pages?.forEach{p->
                val row=ItemEssayOriginalPageBinding.inflate(layoutInflater,b.pages,false)
                row.pageTitle.text="第 "+p.order+" 页 · "+p.bytes+" 字节 · 已校验收件"
                row.pageAction.text=if(cur.attempt.submitted)"查看原图" else "编辑页"
                row.pageAction.contentDescription=(if(cur.attempt.submitted)"查看原图第 " else "编辑原稿第 ")+p.order+" 页"
                row.pageAction.setOnClickListener{
                    val latest=target?:return@setOnClickListener
                    val page=latest.manifest.pages.firstOrNull{it==p}?:return@setOnClickListener
                    if(latest.attempt.submitted)viewFrozen(latest,page) else editMenu(latest,page)
                }
                b.pages.addView(row.root)
            }
        }
        val key=cur?.manifest?.revision?.toString().orEmpty()
        if(cur!=null&&key!=expectedKey){expectedKey=key;b.expected.setText(maxOf(cur.manifest.expected,if(cur.manifest.missing.isEmpty())cur.manifest.expected+1 else cur.manifest.expected).coerceAtMost(cur.cap.pages).toString())}
        val lines=pending.map{"本机加密待发第 "+it.order+" 页 · "+it.bytes+" 字节；收件尚未核对，未确认不计分"}+
            listOfNotNull(ticket?.let{if(it.question!=question)"其他题目的系统选择未完成，请返回该题核对" else "系统原稿选择尚待完成；未发送"})
        b.pending.visibility=if(lines.isEmpty())View.GONE else View.VISIBLE;b.pending.text=lines.joinToString("\n")
        controls()
    }
    private fun show(v:View,yes:Boolean){v.visibility=if(yes)View.VISIBLE else View.GONE}
    private fun enable(v:View,yes:Boolean){v.isEnabled=yes;v.alpha=if(yes)1f else 0.5f}
    private fun controls(){
        if(!::b.isInitialized)return
        val active=owns();if(!active){imageDialog?.dismiss();editDialog?.dismiss();target=null;ticket=null;pending=emptyList();shown=false;b.material.removeAllViews();b.pages.removeAllViews();renderedPages=null;renderedSubmitted=null;b.pending.text="";b.received.text="中心账号已变化"};val current=target.takeIf{active};val can=active&&!busy&&current?.canWrite()==true
        if(imageDialog!=null&&CloudSync.load(this)!=current?.session)imageDialog?.dismiss()
        val a=current?.attempt
        b.progress.text=if(!active)"原账号未确认" else "第 "+(position+1)+" 题 · "+when{a==null->"中心时钟未知";a.submitted->"中心已冻结";a.mode=="simulation"->"剩余 "+((a.remaining()+999)/1000)+" 秒";else->"不限时"}
        show(b.pickerActions,can);enable(b.picker,can&&pending.isEmpty()&&ticket==null);enable(b.expected,can&&pending.isEmpty()&&ticket==null)
        show(b.send,pending.isNotEmpty());enable(b.send,can&&pending.size==1&&ticket==null)
        show(b.cancelPending,pending.size==1);enable(b.cancelPending,active&&!busy&&current!=null&&ticket==null)
        show(b.recoverPicker,ticket?.question==question&&ticket?.uri!=null);enable(b.recoverPicker,active&&!busy)
        show(b.cancelPicker,ticket?.question==question);enable(b.cancelPicker,active&&!busy)
        val showEdit=active&&current!=null&&current.canWrite()&&CloudSync.load(this)==current.session&&localKnown&&pending.isEmpty()&&ticket==null
        val canEdit=showEdit&&!busy
        show(b.organizePages,showEdit&&current?.manifest?.expected?.let{it>0}==true)
        enable(b.organizePages,canEdit)
        val showRead=active&&current!=null&&CloudSync.load(this)==current.session&&current.attempt.submitted&&current.manifest.frozenAt>0&&current.manifest.frozenAnswerRev>0
        val canRead=showRead&&!busy
        for(i in 0 until b.pages.childCount){
            val action=b.pages.getChildAt(i).findViewById<View>(R.id.pageAction)
            show(action,showEdit||showRead);enable(action,canEdit||canRead)
        }
        enable(b.refresh,active&&!busy);enable(b.submit,!busy)
    }
    private fun choose(){
        val old=target?:return;val desired=b.expected.text.toString().toIntOrNull()?:return
        if(!old.canWrite())return
        run("核对页序与中心截止…"){
            val cur=api.target(old.session,record,question);require(cur.canWrite()&&cur.owner==owner&&cur.question.position==position)
            readLocal();require(pending.isEmpty()&&ticket==null)
            val order=cur.manifest.missing.firstOrNull()?:cur.manifest.expected+1
            require(order in 1..cur.cap.pages&&desired in order..cur.cap.pages){"页序或总页数无效"}
            target=cur
            val t=PrivatePageOutbox.PickerTicket("page-"+UUID.randomUUID(),question,(position+1).toLong(),order,desired,cur.manifest.revision,cur.cap.pageBytes)
            outbox.savePickerTicket(owner,record,t);readLocal()
            withContext(Dispatchers.Main){picker.launch(arrayOf("image/png","image/jpeg"))}
            "选择原稿仅保存本机；中心未收件"
        }
    }
    private fun ownTicket(t:PrivatePageOutbox.PickerTicket){require(owns()&&t.question==question&&t.localQuestion==(position+1).toLong()){"原稿归属未确认"}}
    private fun release(uri:String?){uri?.let{runCatching{contentResolver.releasePersistableUriPermission(Uri.parse(it),Intent.FLAG_GRANT_READ_URI_PERMISSION)}}}
    private fun completeResult(uri:Uri?)=run("加密保存系统选择…"){
        val t=outbox.pickerTicket(owner,record)?:error("未找到原稿选择票据");ownTicket(t)
        if(uri==null){outbox.clearPickerTicket(owner,record,t.id);readLocal();return@run "已取消选择，中心不受影响"}
        val picked=t.copy(uri=uri.toString());outbox.savePickerTicket(owner,record,picked)
        outbox.completePicker(owner,record,picked);release(picked.uri);readLocal();"本机原稿已加密保留；只有明确上传且中心收件才计分"
    }
    private fun recover()=run("恢复本机原稿选择…"){
        val t=outbox.pickerTicket(owner,record)?:error("未找到选择票据");ownTicket(t)
        outbox.completePicker(owner,record,t);release(t.uri);readLocal();"本机原稿已加密恢复，未发送"
    }
    private fun cancelTicket(){editDialog=FbDialog.confirm(this,"仅取消本机尚未完成的选择票据；不删除原始文件或中心页。",okText="确认取消",cancelText="返回",onOk={run("取消本机选择…"){
        val t=outbox.pickerTicket(owner,record)?:error("未找到选择票据");ownTicket(t);outbox.clearPickerTicket(owner,record,t.id);release(t.uri);readLocal();"已取消选择，中心不受影响"
    }})}
    // Track the confirmation so the background refresh cannot consume the user's explicit action.
    private fun send(){val t=target?:return;val p=pending.singleOrNull()?:return;if(!t.canWrite())return
        editDialog=FbDialog.confirm(this,"将原始图片发送到 "+t.session.baseUrl+" 的本次申论答卷？超过中心截止将拒绝；未收稿保留。",okText="确认上传",cancelText="取消",onOk={run("正在确认原稿收件…"){
            target=api.send(t,p);readLocal();"中心已确认原稿收件，校验一致"
        }})
    }
    private fun cancelPending(){val t=target?:return;val p=pending.singleOrNull()?:return
        editDialog=FbDialog.confirm(this,"仅清除本机尚未收件的副本，原始文件仍保留。中心状态未知时不移除。",okText="确认移除",cancelText="取消",onOk={run("核对收件后清除本机副本…"){
            val cur=api.target(t.session,record,question);require(cur.owner==owner);target=cur
            if(!api.reconcile(cur,p)){require(cur.manifest.pages.none{it.id==p.id}){"收件标识冲突；原稿保留"};outbox.remove(owner,record,question,p.id)}
            readLocal();"已核对并移除本机副本，中心页不受影响"
        }})
    }
    private fun editingAllowed(t:EssayPrivatePageClient.Target)=
        owns()&&!busy&&CloudSync.load(this)==t.session&&t.canWrite()&&localKnown&&pending.isEmpty()&&ticket==null&&
            target?.let{it.session==t.session&&it.owner==t.owner&&it.question.gid==t.question.gid&&EssayPageEditPlan.same(it.manifest,t.manifest)}==true

    private fun editMenu(t:EssayPrivatePageClient.Target,page:PrivateAnswerPagesClient.Page){
        if(!editingAllowed(t))return
        editDialog=FbDialog.list(this,"中心第 "+page.order+" 页",arrayOf("移动或交换页位","删除已接收页"),
            message="仅调整中心收件目录，需再次确认；本机来源文件不变。"){choice->
            if(!editingAllowed(t))return@list
            if(choice==1)removeReceived(t,page) else chooseSlot(t,page)
        }
    }
    private fun chooseSlot(t:EssayPrivatePageClient.Target,page:PrivateAnswerPagesClient.Page){
        if(t.manifest.expected<=1){FbDialog.alert(this,"当前只有一个预计页位，可整理预计页数后再移动。");return}
        editDialog=FbDialog.input(this,title="移动 / 交换页位",initial=page.order.toString(),hint="输入 1–"+t.manifest.expected+"；已有页位则互换",
            multiline=false,okText="核对页位",onOk={raw->
            if(!editingAllowed(t))return@input
            val slot=raw.trim().toIntOrNull()
            if(slot==null||slot !in 1..t.manifest.expected||slot==page.order){FbDialog.alert(this,"请输入不同的有效页位。");return@input}
            val plan=EssayPageEditPlan.move(t.manifest,page,slot,t.cap.pages)
            val other=t.manifest.pages.firstOrNull{it.order==slot}
            val message=if(other!=null)"确认将第 "+page.order+" 页和第 "+slot+" 页互换？图片内容不变。"
                else "确认将第 "+page.order+" 页移至缺位 "+slot+"？原页位将成为缺页。"
            confirmOrder(t,plan,message)
        })
    }
    private fun organizePages(){
        val t=target?:return
        if(!editingAllowed(t))return
        editDialog=FbDialog.input(this,title="整理页序 / 预计总页数",initial=t.manifest.pages.size.toString(),
            hint="按当前顺序连续排列，输入 "+t.manifest.pages.size+"–"+t.cap.pages+" 页",multiline=false,okText="核对整理",onOk={raw->
            if(!editingAllowed(t))return@input
            val expected=raw.trim().toIntOrNull()
            if(expected==null||expected !in t.manifest.pages.size..t.cap.pages){FbDialog.alert(this,"预计总页数不能少于已接收页数，也不能超限。");return@input}
            val plan=runCatching{EssayPageEditPlan.compact(t.manifest,expected,t.cap.pages)}.getOrElse{FbDialog.alert(this,it.message?:"无有效整理");return@input}
            confirmOrder(t,plan,"确认将 "+t.manifest.pages.size+" 张已收原稿按当前顺序连续排列，预计总页数改为 "+expected+"？不删除任何已收原稿；减少的缺页将不再等待。")
        })
    }
    private fun confirmOrder(t:EssayPrivatePageClient.Target,plan:EssayPageEditPlan.Expected,message:String){
        editDialog=FbDialog.confirm(this,message,okText="确认调整",cancelText="取消",onOk={
            if(!editingAllowed(t)){FbDialog.alert(this,"原稿目录或中心截止已变化，请刷新后重新确认。");return@confirm}
            run("正在核对中心页位…"){
                target=api.reorder(t,plan.pages.map{it.id to it.order},plan.expected);readLocal()
                "中心已精确确认页序与预计页数"
            }
        })
    }
    private fun removeReceived(t:EssayPrivatePageClient.Target,page:PrivateAnswerPagesClient.Page){
        editDialog=FbDialog.confirm(this,"确定删除中心第 "+page.order+" 页已接收原稿？中心该页将不可恢复，预计页数保持不变，本机来源文件仍保留。",okText="确认删除中心页",cancelText="取消",destructive=true,onOk={
            if(!editingAllowed(t)){FbDialog.alert(this,"原稿目录或中心截止已变化，请刷新后重新确认。");return@confirm}
            run("正在核对中心删除…"){
                target=api.removeReceived(t,page);readLocal();"中心已精确确认删除；该页位成为缺页，可补页或明确调整预计总页数"
            }
        })
    }
    private fun viewFrozen(t:EssayPrivatePageClient.Target,page:PrivateAnswerPagesClient.Page){
        if(busy||imageDialog!=null||!owns())return
        run("正在读取并核验冻结原图…"){
            val bitmap=api.readFrozen(t,page)
            var handedOff=false
            try{
                withContext(Dispatchers.Main){
                    require(owns()&&CloudSync.load(this@EssayPrivatePagesActivity)==t.session&&!isDestroyed&&!isFinishing&&lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                    val view=DialogEssayOriginalImageBinding.inflate(layoutInflater)
                    val dialog=android.app.Dialog(this@EssayPrivatePagesActivity)
                    dialog.setContentView(view.root)
                    view.tvTitle.text="已冻结原稿 · 第 "+page.order+" 页"
                    view.originalImage.contentDescription="冻结原稿第 "+page.order+" 页，摘要已核验"
                    view.originalImage.maxHeight=(resources.displayMetrics.heightPixels*0.62f).toInt()
                    view.originalImage.setImageBitmap(bitmap)
                    view.btnOk.setOnClickListener{dialog.dismiss()}
                    dialog.setOnDismissListener{view.originalImage.setImageDrawable(null);if(!bitmap.isRecycled)bitmap.recycle();if(imageDialog==dialog)imageDialog=null}
                    dialog.window?.apply{
                        setBackgroundDrawable(android.graphics.drawable.ColorDrawable(android.graphics.Color.TRANSPARENT))
                        setLayout((resources.displayMetrics.widthPixels*0.88f).toInt().coerceAtMost((resources.displayMetrics.density*800f).toInt()),android.view.WindowManager.LayoutParams.WRAP_CONTENT)
                        setGravity(android.view.Gravity.CENTER)
                    }
                    dialog.show();imageDialog=dialog;handedOff=true
                }
                "中心冻结原稿摘要已核验；只读查看"
            }finally{if(!handedOff&&!bitmap.isRecycled)bitmap.recycle()}
        }
    }
    override fun onStop(){imageDialog?.dismiss();editDialog?.dismiss();super.onStop()}
    override fun onDestroy(){imageDialog?.dismiss();editDialog?.dismiss();super.onDestroy()}
}