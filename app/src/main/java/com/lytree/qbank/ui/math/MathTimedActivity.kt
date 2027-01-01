package com.lytree.qbank.ui.math

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.ImageView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.lifecycleScope
import com.google.android.material.button.MaterialButton
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.ai.PrivatePageOutbox
import com.lytree.qbank.data.ai.PrivateAnswerPagesClient
import com.lytree.qbank.databinding.ActivityMathTimedBinding
import com.lytree.qbank.ui.layout.applyNavBarBottomPadding
import com.lytree.qbank.ui.render.MaterialRenderer
import com.lytree.qbank.ui.widget.FbDialog
import kotlinx.coroutines.*
import org.json.JSONObject
import java.io.File
import java.util.UUID

/** Native strict math practice; unsent drafts encrypted locally, only exact center receipts are formal. */
class MathTimedActivity:AppCompatActivity(){
    companion object{const val PAPER="math_paper_gid"}
    private lateinit var b:ActivityMathTimedBinding
    private lateinit var api:MathTimedClient
    private lateinit var journal:EssayLocalJournal
    private lateinit var box:PrivatePageOutbox
    private var attempt:MathTimedClient.Attempt?=null
    private var record="";private var selected="";private var pendingPaper="";private var busy=false;private var applying=false;private var initialized=false
    private var local:EssayLocalJournal.LocalDraft?=null
    private val journalRecord get()="math:"+record
    private val current get()=attempt?.questions?.find{it.gid==selected}
    private val picker=registerForActivityResult(ActivityResultContracts.OpenDocument()){uri->if(initialized)lifecycleScope.launch{while(busy)delay(30);complete(uri,false)}}
    private val camera=registerForActivityResult(ActivityResultContracts.TakePicture()){ok->if(initialized){lifecycleScope.launch{while(busy)delay(30);val t=withContext(Dispatchers.IO){box.pickerTicket(api.owner,record)};complete(if(ok)t?.uri?.let(Uri::parse)else null,true)}}}
    override fun onCreate(state:Bundle?){super.onCreate(state);b=ActivityMathTimedBinding.inflate(layoutInflater);setContentView(b.root);b.bottomBar.applyNavBarBottomPadding();b.titleBar.setTitle("数学限时正式作答");b.titleBar.onBack={back()};onBackPressedDispatcher.addCallback(this,object:OnBackPressedCallback(true){override fun handleOnBackPressed(){back()}})
        val s=CloudSync.load(this);if(s==null||s.accountId.isNullOrBlank()){b.status.text="请连接并登录中心";return}
        api=MathTimedClient(this,s);journal=EssayLocalJournal(this,s);box=PrivatePageOutbox(this);initialized=true
        record=state?.getString("record").orEmpty();selected=state?.getString("selected").orEmpty();pendingPaper=intent.getStringExtra(PAPER).orEmpty()
        b.answer.filters=arrayOf(android.text.InputFilter.LengthFilter(120000));b.answer.doAfterTextChanged{v->if(!applying&&attempt?.canReceive()==true&&current!=null){val q=current!!;val draft=local?:EssayLocalJournal.LocalDraft("",1,q.revision);local=draft.copy(text=v.toString());persist();updateControls()}}
        b.save.setOnClickListener{submitText()};b.discard.setOnClickListener{val old=local?:return@setOnClickListener;val q=current?:return@setOnClickListener;FbDialog.confirm(this,"放弃本机未收文字？不影响服务器已经接收的版本。",okText="放弃",onOk={journal.clearIf(journalRecord,q.gid,old);local=null;render(q.gid)})}
        b.refresh.setOnClickListener{if(record.isBlank())catalog()else refresh()};b.submit.setOnClickListener{runOp{persist();require(noPending()){"有尚未确认的文字或原稿"};set(api.submit(record))}}
        if(record.isBlank())catalog()else refresh()
        lifecycleScope.launch{while(isActive){delay(250);if(api.active())updateControls()else{attempt=null;local=null;b.attempt.visibility=View.GONE;b.catalog.removeAllViews();b.status.text="账号已切换；原答卷已隐藏"}}}
    }
    override fun onSaveInstanceState(out:Bundle){out.putString("record",record);out.putString("selected",selected);persist();super.onSaveInstanceState(out)}
    override fun onPause(){persist();super.onPause()}
    private fun persist(){if(initialized&&record.isNotBlank()&&selected.isNotBlank())local?.let{runCatching{journal.save(journalRecord,selected,it)}.onFailure{b.status.text="本机文字加密保存失败；请勿退出"}}}
    private fun runOp(fn:suspend()->Unit){if(!initialized||busy)return;busy=true;updateControls();lifecycleScope.launch{try{require(api.active());fn()}catch(e:CancellationException){throw e}catch(e:Exception){b.status.text=e.message?:"中心操作失败；未收答卷保留"}finally{busy=false;updateControls()}}}
    private fun button(text:String,box:LinearLayout,fn:()->Unit):MaterialButton=MaterialButton(this).apply{this.text=text;isAllCaps=false;minHeight=(44*resources.displayMetrics.density).toInt();box.addView(this);setOnClickListener{fn()}}
    private fun catalog()=runOp{b.catalog.removeAllViews();b.catalog.visibility=View.VISIBLE;b.attempt.visibility=View.GONE;require(api.capability()){"中心未开放严格数学收件"};val c=api.catalog();val unresolved=withContext(Dispatchers.IO){journal.mathStart()};if(unresolved!=null&&c.papers.none{it.gid==unresolved.optString("paperGid")})button("核对未确认的启动回执",b.catalog){runOp{val a=api.start(unresolved.getString("paperGid"),unresolved.getInt("contentRev"),unresolved.getString("id"));withContext(Dispatchers.IO){journal.clearMathStart(unresolved)};set(a)}};for(p in c.papers.filter{c.newStartsEnabled&&(pendingPaper.isBlank()||it.gid==pendingPaper)})button("${p.name} · ${p.duration}分钟 · 开始 / 核对启动",b.catalog){runOp{val j=unresolved?:JSONObject().put("paperGid",p.gid).put("contentRev",p.rev).put("id",UUID.randomUUID().toString());require(j.getString("paperGid")==p.gid&&j.getInt("contentRev")==p.rev){"先核对上次启动"};withContext(Dispatchers.IO){journal.preserveMathStart(j)};val a=api.start(p,j.getString("id"));withContext(Dispatchers.IO){journal.clearMathStart(j)};set(a)}};for(r in c.attempts.filter{pendingPaper.isBlank()||it.paper==pendingPaper})button(r.name+if(r.submitted>0)" · 复盘" else " · 继续",b.catalog){runOp{set(api.get(r.gid))}};b.status.text=(if(c.newStartsEnabled)"" else "新增会话已暂停，已开考答卷仍可继续及复盘。\n")+"中心截止前完整收件才计入；本机草稿不等于正式交卷。"}
    private fun refresh()=runOp{set(api.get(record))}
    private suspend fun set(a:MathTimedClient.Attempt){persist();attempt=a;record=a.record;b.catalog.visibility=View.GONE;b.attempt.visibility=View.VISIBLE;val old=selected;selected=a.questions.firstOrNull{it.gid==old}?.gid?:a.questions.first().gid;b.nav.removeAllViews();for(q in a.questions)button((q.position+1).toString(),b.nav){persist();render(q.gid)};render(selected);b.status.text=if(a.submitted>0)"中心已冻结" else "中心已核实当前答卷"}
    private fun render(gid:String){val q=attempt?.questions?.find{it.gid==gid}?:return;selected=gid;local=runCatching{journal.draft(journalRecord,gid)}.getOrNull();if(local?.let{it.draftRev+1==q.revision&&it.text==q.text}==true){journal.clearIf(journalRecord,gid,local!!);local=null};applying=true;b.answer.inputType=if(q.type=="fill")android.text.InputType.TYPE_CLASS_TEXT else android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE;b.answer.minLines=if(q.type=="fill")1 else 5;b.answer.setText(if(attempt?.submitted!=0L)q.text else local?.text?:q.text);applying=false
        b.material.removeAllViews();b.stem.removeAllViews();if(q.material.isNotBlank())MaterialRenderer.render(this,b.material,q.material,false);MaterialRenderer.renderStemRich(this,b.stem,q.stem,false);b.questionLabel.text="第 ${q.position+1} 题 · ${q.full} 分";b.formulas.removeAllViews();if(q.type=="subjective")for((label,formula) in listOf("平方" to "x^2","分式" to "\\frac{a}{b}","根式" to "\\sqrt{x}","求和" to "\\sum_{i=1}^{n}x_i"))button(label,b.formulas){if(attempt?.canReceive()==true){val from=b.answer.selectionStart.coerceAtLeast(0);val to=b.answer.selectionEnd.coerceAtLeast(from);b.answer.text.replace(from,to,"$"+formula+"$")}};b.preview.removeAllViews();if(q.type=="subjective")button("预览公式",b.preview){val expression=Regex("\\$([^$\\n]{1,2048})\\$").findAll(b.answer.text.toString()).take(30).joinToString("\n") { it.value };b.preview.removeAllViews();if(expression.isNotBlank())MaterialRenderer.renderStemRich(this,b.preview,expression,false)}
        b.result.removeAllViews();q.result?.let{val t=TextView(this);t.text=if(it.optInt("pendingReview")>0)"待人工评分" else "得分 ${it.optDouble("earned")}/${q.full}";b.result.addView(t);MaterialRenderer.renderStemRich(this,b.result,"参考答案："+it.optString("answer")+"\n解析："+it.optString("analysis"),false)};b.originals.removeAllViews();if(q.type=="subjective")button("原稿 · 查看 / 收件",b.originals){runOp{renderPages(q)}};updateControls()}
    private fun updateControls(){val a=attempt;val can=a?.canReceive()==true&&!busy&&initialized&&api.active();b.clock.text=if((a?.submitted?:0L)>0L)"中心已交卷" else "剩余 ${(a?.remain()?:0L)/1000} 秒";b.answer.isEnabled=can;b.save.isEnabled=!busy&&local!=null;b.save.text=if(can)"发送正式答案" else "核对精确收件";b.discard.isEnabled=!busy&&local!=null;b.receipt.text=if(local!=null)"本机加密文字未收件；中心 v${current?.revision?:0}" else if((current?.receivedAt?:0L)>0L)"中心已确认文字 v${current?.revision}" else "中心尚未收到文字";b.submit.visibility=if(a!=null&&a.submitted==0L)View.VISIBLE else View.GONE;b.submit.isEnabled=!busy&&local==null;b.refresh.isEnabled=!busy}
    private fun submitText()=runOp{persist();val a=attempt?:return@runOp;val q=current?:return@runOp;val d=local?:return@runOp;val receipt=api.save(record,q.gid,d.text,d.draftRev);require(receipt.first==d.draftRev+1&&receipt.second>=a.started&&receipt.second<a.deadline){"回执不匹配；保留本机文字"};set(api.get(record))}
    private suspend fun noPending()=withContext(Dispatchers.IO){val a=attempt?:return@withContext true;a.questions.all{journal.draft(journalRecord,it.gid)==null&&box.list(api.owner,record,it.gid).isEmpty()}&&box.pickerTicket(api.owner,record)==null}
    private suspend fun renderPages(q:MathTimedClient.Answer){if(current?.gid!=q.gid)return;val m=api.manifest(record,q.gid);val pending=withContext(Dispatchers.IO){box.list(api.owner,record,q.gid)};b.originals.removeAllViews();val title=TextView(this);title.text="已收 ${m.pages.size}/${m.expected} 页；未收 ${pending.size} 页";b.originals.addView(title)
        for(page in m.pages)button("第 ${page.order} 页（已收）",b.originals){runOp{require(m.frozenAt>0){"交卷后可查看冻结原稿"};val bitmap=PrivateAnswerPagesClient(this@MathTimedActivity).page(m,page);val image=ImageView(this@MathTimedActivity).apply{adjustViewBounds=true;setImageBitmap(bitmap)};b.originals.addView(image)}}
        for(page in pending){button("核对 / 重试第 ${page.order} 页",b.originals){runOp{api.send(record,q.gid,page);renderPages(q)}};button("核对并放弃本机未收第 ${page.order} 页",b.originals){FbDialog.confirm(this,"只清除本机等待项，不删除中心原稿。",okText="确认",onOk={runOp{val remote=api.manifest(record,q.gid);if(api.matches(remote,page))b.status.text="中心已接收该页";withContext(Dispatchers.IO){box.remove(api.owner,record,q.gid,page.id)};renderPages(q)}})}}
        val ticket=withContext(Dispatchers.IO){box.pickerTicket(api.owner,record)};if(ticket!=null){button("取消未完成照片选择",b.originals){FbDialog.confirm(this,"放弃未完成的选择，不删除中心原稿。",okText="确认",onOk={runOp{withContext(Dispatchers.IO){box.clearPickerTicket(api.owner,record,ticket.id);File(File(cacheDir,"math-camera-private"),ticket.id+".jpg").delete()};renderPages(q)}})};if(ticket.question==q.gid&&ticket.uri!=null)button("恢复已选照片（核对格式）",b.originals){complete(Uri.parse(ticket.uri),Uri.parse(ticket.uri).authority=="$packageName.fileprovider")}}
        if(attempt?.canReceive()==true&&pending.isEmpty()&&ticket==null){button("选择原稿照片",b.originals){choose(q,m,false)};button("拍照原稿",b.originals){choose(q,m,true)}}
        button("刷新原稿清单",b.originals){runOp{renderPages(q)}}
    }
    private fun choose(q:MathTimedClient.Answer,m:PrivateAnswerPagesClient.Manifest,takePhoto:Boolean)=runOp{require(attempt?.canReceive()==true);val order=m.missing.firstOrNull()?:m.expected+1;require(order<=40);val id="page-"+UUID.randomUUID();var ticket=PrivatePageOutbox.PickerTicket(id,q.gid,q.position.toLong()+1,order,maxOf(m.expected,order),m.revision,PrivatePageOutbox.LIMIT);if(takePhoto){val folder=File(cacheDir,"math-camera-private").apply{mkdirs()};val f=File(folder,id+".jpg");val uri=FileProvider.getUriForFile(this@MathTimedActivity,"$packageName.fileprovider",f);ticket=ticket.copy(uri=uri.toString())};withContext(Dispatchers.IO){box.savePickerTicket(api.owner,record,ticket)};if(takePhoto)camera.launch(Uri.parse(ticket.uri!!))else picker.launch(arrayOf("image/png","image/jpeg"))}
    private fun complete(uri:Uri?,cameraResult:Boolean)=runOp{val ticket=withContext(Dispatchers.IO){box.pickerTicket(api.owner,record)}?:return@runOp
        if(uri==null){withContext(Dispatchers.IO){box.clearPickerTicket(api.owner,record,ticket.id);if(cameraResult)File(File(cacheDir,"math-camera-private"),ticket.id+".jpg").delete()};return@runOp}
        val page=withContext(Dispatchers.IO){val t=ticket.copy(uri=uri.toString());box.savePickerTicket(api.owner,record,t);box.completePicker(api.owner,record,t).also{if(cameraResult)File(File(cacheDir,"math-camera-private"),ticket.id+".jpg").delete()}}
        b.status.text="原始照片已加密保留；仅中心收件后计入";if(attempt?.canReceive()==true)runCatching{api.send(record,ticket.question,page)}.onFailure{b.status.text=it.message};current?.let{renderPages(it)}
    }
    private fun back(){if(!initialized||record.isBlank()){finish();return};runOp{persist();require(noPending()){"仍有未确认的本机文字或原稿；请核对后退出"};record="";selected="";attempt=null;local=null;finish()}}
}
