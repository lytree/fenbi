package com.lytree.qbank.ui.essay

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.ContextThemeWrapper
import android.view.View
import android.view.MotionEvent
import android.view.KeyEvent
import android.widget.LinearLayout
import android.widget.EditText
import com.lytree.qbank.data.cloud.EssayNoticeFields
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.lifecycleScope
import com.google.android.material.button.MaterialButton
import com.lytree.qbank.R
import com.lytree.qbank.data.ai.AiSuggestion
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.databinding.ActivityEssayLearningBinding
import com.lytree.qbank.engine.EssayTrainingPolicy
import com.lytree.qbank.ui.layout.applyNavBarBottomPadding
import com.lytree.qbank.ui.render.MaterialRenderer
import com.lytree.qbank.ui.widget.FbDialog
import com.lytree.qbank.ui.widget.FbSettingRow
import kotlinx.coroutines.*
import java.util.Locale
import java.util.UUID

/** Dedicated personal S6 text training. Ordinary exam and private-paper records are never written here. */
class EssayLearningActivity:AppCompatActivity(){
    private lateinit var b:ActivityEssayLearningBinding
    private val api by lazy{EssayLearningClient(this)}
    private lateinit var session:CloudSync.Session
    private lateinit var journal:EssayLocalJournal
    private var catalog:EssayLearningClient.Catalog?=null
    private var snapshot:EssayLearningClient.Snapshot?=null
    private var gid=""
    private var selected=""
    private var requestedPaper=""
    private var openRequestedMode=false
    private var busy=false
    private var polling=false
    private var online=false
    private var applying=false
    private var showingCatalog=true
    private var rendered=""
    private var renderedMaterial:String?=null
    private var navKey=""
    private var reviewed=""
    private var initialized=false
    private var originalPending=emptyMap<String,Int>()
    private var originalTicketQuestion:String?=null
    private var originalLocalKnown=false
    private val local=linkedMapOf<String,EssayLocalJournal.LocalDraft>()
    private val persisted=linkedMapOf<String,EssayLocalJournal.LocalDraft>()
    private val layoutPositions=linkedMapOf<String,EssayLayoutPosition>()
    private var lastWidth=0
    private var lastHeight=0
    private fun widthDp()=(b.layoutPanes.width/resources.displayMetrics.density).toInt().takeIf{it>0}?:resources.configuration.screenWidthDp
    private fun layoutMode()=layoutPositions[selected]?.mode?:EssayLayoutState.initial(currentQuestion()?.kind.orEmpty(),widthDp())
    private fun selectedMaterial(q:EssayLearningClient.Question?=currentQuestion())=q?.materials?.firstOrNull{it.key==layoutPositions[selected]?.materialKey}?:q?.materials?.firstOrNull()
    private fun materialKey()=selectedMaterial()?.key?:"legacy"
    private fun renderMaterialChoice(q:EssayLearningClient.Question){
        val chosen=selectedMaterial(q);val text=chosen?.text?:q.material
        val identity=(chosen?.key?:"legacy")+"\n"+text
        if(renderedMaterial!=identity||b.material.childCount==0){b.material.removeAllViews();if(text.isNotBlank())MaterialRenderer.render(this,b.material,text,false);renderedMaterial=identity}
        if(q.materials.size>1&&chosen!=null){val index=q.materials.indexOf(chosen)+1;b.materialChoice.text="材料 $index/${q.materials.size} · ${chosen.title}";b.materialChoice.contentDescription="选择关联材料，当前第 $index 份 ${chosen.title}"}
        b.materialChoice.visibility=if(q.materials.size>1&&layoutMode()!=EssayLayoutMode.ANSWER)View.VISIBLE else View.GONE
    }
    private fun rememberLayout(){if(selected.isBlank()||rendered!=selected)return
        val previous=layoutPositions[selected]?:EssayLayoutPosition()
        val old=if(layoutMode()!=EssayLayoutMode.ANSWER)EssayLayoutState.rememberMaterial(previous,materialKey(),b.materialScroll.scrollY) else previous
        layoutPositions[selected]=old.copy(
            answerY=if(layoutMode()!=EssayLayoutMode.MATERIAL)b.answerScroll.scrollY else old.answerY,
            selectionStart=if(layoutMode()!=EssayLayoutMode.MATERIAL)activeAnswer().selectionStart.coerceAtLeast(0) else old.selectionStart,
            selectionEnd=if(layoutMode()!=EssayLayoutMode.MATERIAL)activeAnswer().selectionEnd.coerceAtLeast(0) else old.selectionEnd,
            textY=if(layoutMode()!=EssayLayoutMode.MATERIAL)activeAnswer().scrollY else old.textY)
    }
    private fun restoreLayout(){val id=selected;val key=materialKey();val p=layoutPositions[id]?:EssayLayoutPosition();b.layoutPanes.post{
        if(id!=selected||rendered!=id||materialKey()!=key)return@post
        if(layoutMode()!=EssayLayoutMode.ANSWER)b.materialScroll.scrollTo(0,EssayLayoutState.materialPosition(p,key))
        if(layoutMode()!=EssayLayoutMode.MATERIAL){b.answerScroll.scrollTo(0,p.answerY);activeAnswer().let{it.setSelection(EssayLayoutState.cursor(p.selectionStart,it.length()),EssayLayoutState.cursor(p.selectionEnd,it.length()));it.scrollTo(0,p.textY)}}
    }}
    private fun chooseMaterial(key:String){val q=currentQuestion()?:return;if(!checkOwner()||q.materials.none{it.key==key})return;rememberLayout();layoutPositions[selected]=(layoutPositions[selected]?:EssayLayoutPosition()).copy(materialKey=key);renderMaterialChoice(q);restoreLayout()}
    private fun chooseLayout(mode:EssayLayoutMode){rememberLayout();layoutPositions[selected]=(layoutPositions[selected]?:EssayLayoutPosition()).copy(mode=mode);applyLayout();restoreLayout()}
    private fun changeRatio(ratio:Int){layoutPositions[selected]=(layoutPositions[selected]?:EssayLayoutPosition()).copy(ratio=EssayLayoutState.ratio(ratio));applyLayout()}
    private fun applyLayout(){if(selected.isBlank())return
        val mode=layoutMode();val wide=widthDp()>=EssayLayoutState.WIDE_DP;val split=mode==EssayLayoutMode.SPLIT
        val showChoice=(currentQuestion()?.materials?.size?:0)>1&&mode!=EssayLayoutMode.ANSWER;b.materialChoice.visibility=if(showChoice)View.VISIBLE else View.GONE
        val height=(b.scroll.height-dp(if(showChoice)160 else 112)).coerceAtLeast(dp(220));val ratio=(layoutPositions[selected]?.ratio?:42)/100f
        b.layoutPanes.orientation=if(wide)LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
        fun pane(view:View,visible:Boolean,weight:Float,phoneHeight:Int){view.visibility=if(visible)View.VISIBLE else View.GONE
            val params=if(wide)LinearLayout.LayoutParams(if(split)0 else -1,height,if(split)weight else 0f) else LinearLayout.LayoutParams(-1,phoneHeight)
            if(view.layoutParams.width!=params.width||view.layoutParams.height!=params.height||(view.layoutParams as? LinearLayout.LayoutParams)?.weight!=params.weight)view.layoutParams=params
        }
        pane(b.materialScroll,mode!=EssayLayoutMode.ANSWER,ratio,if(split)(height*0.35f).toInt().coerceAtLeast(dp(100)) else height)
        pane(b.answerScroll,mode!=EssayLayoutMode.MATERIAL,1-ratio,if(split)(height*0.65f).toInt().coerceAtLeast(dp(160)) else height)
        b.layoutDivider.visibility=if(wide&&split)View.VISIBLE else View.GONE
        b.layoutDivider.layoutParams=LinearLayout.LayoutParams(dp(16),height)
        b.materialOnly.isSelected=mode==EssayLayoutMode.MATERIAL;b.materialAndAnswer.isSelected=split;b.answerOnly.isSelected=mode==EssayLayoutMode.ANSWER
        b.materialOnly.contentDescription="只看材料"+if(mode==EssayLayoutMode.MATERIAL)"，已选" else ""
        b.materialAndAnswer.contentDescription="材料与作答同屏"+if(split)"，已选" else ""
        b.answerOnly.contentDescription="专注作答"+if(mode==EssayLayoutMode.ANSWER)"，已选" else ""
    }
    private val storageLock=Any()
    private val handler=Handler(Looper.getMainLooper())
    private val storeRunnable=Runnable{persistCurrentMessage()}
    companion object{const val RECORD="essay_record_gid";const val PAPER="essay_paper_gid"}
    override fun onCreate(state:Bundle?){
        super.onCreate(state)
        b=ActivityEssayLearningBinding.inflate(layoutInflater);setContentView(b.root);b.bottomBar.applyNavBarBottomPadding()
        b.titleBar.setTitle("申论专用训练");b.titleBar.onBack={back()}
        onBackPressedDispatcher.addCallback(this,object:OnBackPressedCallback(true){override fun handleOnBackPressed(){back()}})
        state?.getBundle("essay_layout")?.let{saved->saved.keySet().forEach{id->saved.getBundle(id)?.let{v->layoutPositions[id]=EssayLayoutPosition(v.getString("mode")?.let{m->runCatching{EssayLayoutMode.valueOf(m)}.getOrNull()},v.getInt("ratio",42),v.getInt("materialY"),v.getInt("answerY"),v.getInt("start"),v.getInt("end"),v.getInt("textY"),v.getString("materialKey"),v.getBundle("materialYs")?.let{m->m.keySet().associateWith{m.getInt(it)}}.orEmpty())}}}
        b.materialChoice.setOnClickListener{val q=currentQuestion()?:return@setOnClickListener;if(!checkOwner()||q.materials.size<2)return@setOnClickListener;val keys=q.materials.map{it.key};val id=q.gid;FbDialog.list(this,"选择关联材料",q.materials.mapIndexed{i,m->"${i+1}. ${m.title}"}.toTypedArray()){index->if(selected==id&&checkOwner())keys.getOrNull(index)?.let(::chooseMaterial)}}
        b.materialOnly.setOnClickListener{chooseLayout(EssayLayoutMode.MATERIAL)};b.materialAndAnswer.setOnClickListener{chooseLayout(EssayLayoutMode.SPLIT)};b.answerOnly.setOnClickListener{chooseLayout(EssayLayoutMode.ANSWER)}
        b.root.addOnLayoutChangeListener{_,left,top,right,bottom,_,_,_,_->if(right-left!=lastWidth||bottom-top!=lastHeight){rememberLayout();lastWidth=right-left;lastHeight=bottom-top;applyLayout();restoreLayout()}}
        b.layoutDivider.setOnTouchListener{view,event->when(event.actionMasked){MotionEvent.ACTION_DOWN,MotionEvent.ACTION_MOVE->{view.parent.requestDisallowInterceptTouchEvent(true);val screen=IntArray(2);b.layoutPanes.getLocationOnScreen(screen);if(b.layoutPanes.width>0)changeRatio(((event.rawX-screen[0])/b.layoutPanes.width*100).toInt());true};MotionEvent.ACTION_UP,MotionEvent.ACTION_CANCEL->{view.parent.requestDisallowInterceptTouchEvent(false);true};else->false}}
        b.layoutDivider.setOnKeyListener{_,key,event->if(event.action==KeyEvent.ACTION_DOWN&&(key==KeyEvent.KEYCODE_DPAD_LEFT||key==KeyEvent.KEYCODE_DPAD_RIGHT)){changeRatio((layoutPositions[selected]?.ratio?:42)+(if(key==KeyEvent.KEYCODE_DPAD_LEFT)-2 else 2));true}else false}
        listOf(b.materialScroll,b.answerScroll).forEach{scroll->scroll.setOnTouchListener{view,event->view.parent.requestDisallowInterceptTouchEvent(event.actionMasked!=MotionEvent.ACTION_UP&&event.actionMasked!=MotionEvent.ACTION_CANCEL);false}}
        b.answer.filters=arrayOf(android.text.InputFilter.LengthFilter(120000))
        b.answer.doAfterTextChanged{value->
            val s=snapshot?:return@doAfterTextChanged
            if(applying||!s.attempt.canEdit()||selected.isBlank())return@doAfterTextChanged
            val d=s.drafts[selected]
            val base=local[selected]?:EssayLocalJournal.LocalDraft("",s.attempt.revision,d?.revision?:0)
            local[selected]=base.copy(text=value?.toString().orEmpty(),sections=null)
            b.receipt.text="本机未收文字；加密草稿保存中"
            handler.removeCallbacks(storeRunnable);handler.postDelayed(storeRunnable,250)
            updateWordCount();updateControls()
        }
        fields().forEach{field->field.filters=arrayOf(android.text.InputFilter.LengthFilter(120000));field.doAfterTextChanged{
            val s=snapshot?:return@doAfterTextChanged;if(applying||!noticeShown()||!s.attempt.canEdit()||selected.isBlank())return@doAfterTextChanged
            val sections=noticeValue();val base=local[selected]?:EssayLocalJournal.LocalDraft("",s.attempt.revision,s.drafts[selected]?.revision?:0);local[selected]=base.copy(text=sections.text,sections=sections)
            handler.removeCallbacks(storeRunnable);handler.postDelayed(storeRunnable,250);updateWordCount();updateControls()
        }}
        b.convertNotice.setOnClickListener{val s=snapshot?:return@setOnClickListener;val id=selected;if(!s.attempt.canEdit()||noticeShown())return@setOnClickListener;FbDialog.confirm(this,"旧原文完整保留在正文，不自动拆分。",title="转换为通知四栏",okText="转换",cancelText="取消",onOk={if(selected==id&&snapshot?.attempt?.canEdit()==true){val sections=EssayNoticeFields(body=b.answer.text.toString());val base=local[id]?:EssayLocalJournal.LocalDraft("",s.attempt.revision,s.drafts[id]?.revision?:0);local[id]=base.copy(text=sections.text,sections=sections);persistCurrentMessage();renderAttempt()}})}
        b.save.setOnClickListener{saveDraft()};b.submit.setOnClickListener{submitAttempt()}
        b.resolveConflict.setOnClickListener{resolveConflict()};b.discardDraft.setOnClickListener{discardDraft()}
        b.studyTools.setOnClickListener{openStudyTools(EssayStudyToolsActivity.STUDY)};b.excerpts.setOnClickListener{openStudyTools(EssayStudyToolsActivity.EXCERPTS)}
        b.originals.setOnClickListener{openOriginals()};b.review.setOnClickListener{readReview()};b.refresh.setOnClickListener{if(showingCatalog)loadCatalog()else lifecycleScope.launch{refreshSnapshot(true)}}
        val active=CloudSync.load(this)
        if(active==null||active.accountId.isNullOrBlank()){status("请连接并登录中心后使用申论专用训练",true);b.refresh.isEnabled=false;return}
        session=active;journal=EssayLocalJournal(this,session);initialized=true
        gid=state?.getString(RECORD)?:intent.getStringExtra(RECORD).orEmpty();selected=state?.getString("question").orEmpty()
        requestedPaper=state?.getString(PAPER)?:intent.getStringExtra(PAPER).orEmpty();openRequestedMode=state==null&&requestedPaper.isNotBlank()&&gid.isBlank()
        if(gid.isBlank())loadCatalog()else openAttempt(gid)
        lifecycleScope.launch{
            while(isActive){delay(250);if(!showingCatalog)updateControls()}
        }
        lifecycleScope.launch{
            while(isActive){delay(2000);if(!showingCatalog&&snapshot?.attempt?.submitted!=true&&lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))refreshSnapshot(false)}
        }
    }
    override fun onSaveInstanceState(out:Bundle){rememberLayout();out.putString(RECORD,gid);out.putString(PAPER,requestedPaper);out.putString("question",selected)
        out.putBundle("essay_layout",Bundle().apply{layoutPositions.forEach{(id,p)->putBundle(id,Bundle().apply{putString("mode",p.mode?.name);putInt("ratio",p.ratio);putInt("materialY",p.materialY);putInt("answerY",p.answerY);putInt("start",p.selectionStart);putInt("end",p.selectionEnd);putInt("textY",p.textY);putString("materialKey",p.materialKey);putBundle("materialYs",Bundle().apply{p.materialYs.forEach{(key,y)->putInt(key,y)}})})}});super.onSaveInstanceState(out)}
    override fun onResume(){super.onResume();if(initialized&&!showingCatalog)lifecycleScope.launch{refreshOriginalLocal();refreshSnapshot(false)}}
    override fun onPause(){rememberLayout();super.onPause();handler.removeCallbacks(storeRunnable);persistCurrentMessage()}
    override fun onDestroy(){handler.removeCallbacks(storeRunnable);super.onDestroy()}
    private fun status(text:String,error:Boolean=false){b.status.text=text;b.status.setTextColor(getColor(if(error)R.color.fb_danger else R.color.fb_text_secondary))}
    private fun checkOwner()=initialized&&CloudSync.load(this)==session
    private fun run(label:String,work:suspend()->Unit){
        if(busy||!checkOwner())return
        busy=true;status(label);updateControls()
        lifecycleScope.launch{
            try{work()}
            catch(e:CancellationException){throw e}
            catch(e:Exception){status(e.message?:"中心操作未确认",true)}
            finally{busy=false;updateControls()}
        }
    }
    private fun loadCatalog(){
        showingCatalog=true;gid="";snapshot=null;selected="";layoutPositions.clear();local.clear();persisted.clear();rendered="";reviewed=""
        b.titleBar.setTitle("申论专用训练");b.titleBar.setTimer(null);b.catalog.visibility=View.VISIBLE;b.attempt.visibility=View.GONE
        run("正在读取中心申论目录…"){
            catalog=api.catalog(session)
            val stat=runCatching{api.statistics(session)}.getOrNull()
            val pending=withContext(Dispatchers.IO){journal.pendingStart()}
            renderCatalog(stat,pending,EssayStudyToolsActivity.enabled(this)&&api.recitationQueueCapability(session))
            online=true;status("专用训练由中心收件及计时；普通题库记录不参与")
            if(openRequestedMode){
                openRequestedMode=false
                if(pending==null){
                    val requested=catalog?.papers?.find{it.gid==requestedPaper}
                    if(requested!=null)chooseMode(requested)else status("所选试卷的申论配置已不可用，请刷新目录",true)
                }
            }
        }
    }
    private fun renderCatalog(stat:org.json.JSONObject?,pending:EssayLearningClient.Start?,dueQueue:Boolean){
        b.catalog.removeAllViews()
        fun section(text:String){b.catalog.addView(TextView(this).apply{this.text=text;setTextColor(getColor(R.color.fb_text_title));textSize=16f;setTypeface(typeface,android.graphics.Typeface.BOLD);setPadding(0,dp(16),0,dp(6))})}
        fun row(title:String,summary:String,action:()->Unit){b.catalog.addView(FbSettingRow(this).apply{setTitle(title);setSummary(summary);showOpenLabel();setOnClickListener{if(!busy)action()}})}
        if(stat!=null){
            section("独立申论统计")
            val modes=stat.optJSONArray("modes")
            if(modes!=null)for(i in 0 until modes.length()){
                val m=modes.getJSONObject(i)
                b.catalog.addView(TextView(this).apply{text=(if(m.optString("mode")=="simulation")"严格模拟" else "专项练习")+"："+m.optInt("submitted")+"/"+m.optInt("attempts")+" 已交卷，进行中 "+m.optInt("active");setTextColor(getColor(R.color.fb_text_secondary))})
            }
        }
        if(pending!=null)row("核对上次未确认启动","使用同一启动标识，不会重复建卷"){start(pending)}
        if(dueQueue)row("申论到期复习","仅已交卷专用摘录"){openStudyTools(EssayStudyToolsActivity.QUEUE)}
        section("已发布申论试卷")
        val papers=catalog?.papers.orEmpty().sortedBy{if(it.gid==requestedPaper)0 else 1}
        if(papers.isEmpty())b.catalog.addView(TextView(this).apply{text="暂无已发布申论配置";setTextColor(getColor(R.color.fb_text_secondary))})
        papers.forEach{p->row(p.name,p.questions.size.toString()+" 题 · 严格模拟 "+p.durationMinutes+" 分钟"){chooseMode(p)}}
        section("专用尝试 / 跨端续做")
        catalog?.attempts.orEmpty().forEach{a->row(a.name,(if(a.mode=="simulation")"严格模拟" else "专项练习")+" · "+when(a.state){"submitted"->"已交卷 / 复核";"active"->"进行中";else->"等待冻结"}){openAttempt(a.gid)}}
    }
    private fun chooseMode(p:EssayLearningClient.Paper){
        FbDialog.list(this,p.name,arrayOf("专项练习（不限时）","严格模拟（整卷，中心计时）")){i->
            if(i==0){
                val options=arrayOf("整卷练习")+p.questions.map{"第 "+(it.position+1)+" 题 · "+it.full/100.0+" 分"}.toTypedArray()
                FbDialog.list(this,"选择练习题集",options){n->
                    val ids=if(n==0)p.questions.map{it.gid}else listOf(p.questions[n-1].gid)
                    start(EssayLearningClient.Start(p.gid,p.revision,UUID.randomUUID().toString(),"practice",ids))
                }
            }else FbDialog.confirm(this,"严格模拟由中心立即开始计时，截止不会延长。仅服务器已收文字计入答卷，本机未收文字不自动补传。",okText="确认开始",cancelText="取消",onOk={
                start(EssayLearningClient.Start(p.gid,p.revision,UUID.randomUUID().toString(),"simulation",emptyList()))
            })
        }
    }
    private fun start(request:EssayLearningClient.Start)=run("中心正在开始专用尝试…"){
        withContext(Dispatchers.IO){journal.preserveStart(request)}
        val a=api.start(session,request)
        withContext(Dispatchers.IO){journal.clearStart(request)}
        busy=false;openAttempt(a.gid)
    }
    private fun openAttempt(id:String){
        val resume=gid==id&&selected.isNotBlank();if(!resume){selected="";layoutPositions.clear()};showingCatalog=false;gid=id;snapshot=null;online=false;rendered="";reviewed="";local.clear();persisted.clear();originalPending=emptyMap();originalTicketQuestion=null;originalLocalKnown=false
        b.catalog.visibility=View.GONE;b.attempt.visibility=View.VISIBLE
        b.nav.removeAllViews();navKey="";b.questionLabel.text="";b.progress.text="";b.material.removeAllViews();b.stem.removeAllViews();b.materialChoice.visibility=View.GONE;renderedMaterial=null;b.formatHint.text="";b.formatHint.visibility=View.GONE
        // The previous attempt's input must never be interactive while the new snapshot is still loading.
        clearAnswers();updateControls()
        b.titleBar.setTitle("申论答题卡")
        lifecycleScope.launch{refreshSnapshot(true)}
    }
    private suspend fun refreshSnapshot(manual:Boolean){
        if(gid.isBlank()||showingCatalog||busy||polling||!checkOwner())return
        val id=gid;polling=true
        if(manual)status("正在核对中心答卷…")
        try{
            val next=api.snapshot(session,id)
            if(gid!=id||showingCatalog)return
            val saved=withContext(Dispatchers.IO){next.questions.associate{q->q.gid to journal.draft(id,q.gid)}}
            if(gid!=id||showingCatalog)return
            next.questions.forEach{q->
                val previous=local[q.gid]?:saved[q.gid]
                saved[q.gid]?.let{persisted[q.gid]=it}
                val remote=next.drafts[q.gid]
                if(previous!=null&&remote!=null&&remote.revision==previous.draftRev+1&&remote.text==previous.text&&(previous.sections==null||previous.sections==remote.sections)){
                    local.remove(q.gid);persisted.remove(q.gid);withContext(Dispatchers.IO){journal.clearIf(id,q.gid,previous)}
                }else if(previous!=null)local[q.gid]=previous
            }
            snapshot=next;online=true
            if(!originalLocalKnown)refreshOriginalLocal()
            if(next.questions.none{it.gid==selected})selected=next.questions.first().gid
            renderAttempt()
            if(manual||next.attempt.submitted)status(if(next.attempt.submitted)"中心已冻结；仅服务器已收文字和原稿计入答卷" else "以中心收件与截止为准")
        }catch(e:CancellationException){throw e}
        catch(e:Exception){
            online=false
            if(e is EssayLearningClient.Failure&&e.status in listOf(401,403,404,503)){snapshot=null;b.material.removeAllViews();b.stem.removeAllViews();b.materialChoice.visibility=View.GONE;b.formatHint.text="";b.formatHint.visibility=View.GONE;clearAnswers()}
            status("中心未核对；未收文字保留、不自动发送："+(e.message?:"请重新连接"),true)
        }finally{polling=false;updateControls()}
    }
    private fun dp(n:Int)=(n*resources.displayMetrics.density).toInt()
    private fun fields()=listOf(b.noticeTitle,b.noticeSalutation,b.noticeBody,b.noticeSignature)
    private fun noticeShown()=b.noticeFields.visibility==View.VISIBLE
    private fun activeAnswer():EditText=if(noticeShown())fields().firstOrNull{it.hasFocus()}?:b.noticeBody else b.answer
    private fun noticeValue()=EssayNoticeFields(b.noticeTitle.text.toString(),b.noticeSalutation.text.toString(),b.noticeBody.text.toString(),b.noticeSignature.text.toString())
    private fun clearAnswers(){applying=true;b.answer.setText("");fields().forEach{it.setText("")};b.noticeFields.visibility=View.GONE;b.answer.visibility=View.VISIBLE;b.convertNotice.visibility=View.GONE;applying=false}
    private fun currentQuestion()=snapshot?.questions?.firstOrNull{it.gid==selected}
    private fun renderAttempt(){
        val s=snapshot?:return;val q=currentQuestion()?:return
        b.progress.text=(if(s.attempt.mode=="simulation")"严格模拟" else "专项练习（不限时）")+" · 第 "+(q.position+1)+"/"+s.questions.size+" 题"
        val navState=s.questions.joinToString(","){it.gid}+":"+selected
        if(navKey!=navState){navKey=navState;b.nav.removeAllViews()
        s.questions.forEach{item->
            val nav=MaterialButton(ContextThemeWrapper(this,R.style.FbGhostButton)).apply{
                text=(item.position+1).toString();isSelected=item.gid==selected;contentDescription="第 "+(item.position+1)+" 题"
                setOnClickListener{if(!busy){rememberLayout();persistCurrentMessage();if(layoutPositions[item.gid]==null&&currentQuestion()?.material==item.material&&currentQuestion()?.materials?.map{it.key}==item.materials.map{it.key}){val old=layoutPositions[selected];layoutPositions[item.gid]=EssayLayoutPosition(materialY=old?.materialY?:0,materialKey=old?.materialKey,materialYs=old?.materialYs.orEmpty())};selected=item.gid;rendered="";reviewed="";renderAttempt()}}
            };b.nav.addView(nav,android.widget.LinearLayout.LayoutParams(dp(52),dp(48)))
        }}
        val switching=rendered!=q.gid
        if(switching){
            rendered=q.gid;b.stem.removeAllViews()
            renderMaterialChoice(q)
            MaterialRenderer.renderStemRich(this,b.stem,q.stem,false)
            b.questionLabel.text="第 "+(q.position+1)+" 题 · "+q.full/100.0+" 分"
            b.formatHint.text=if(q.formatHint.isNotBlank())"格式要求："+q.formatHint else "";b.formatHint.visibility=if(q.formatHint.isNotBlank())View.VISIBLE else View.GONE
            b.reviewContent.text="";b.reviewContent.visibility=View.GONE
        }
        val remote=s.drafts[q.gid];val own=local[q.gid]
        val text=if(s.attempt.submitted)remote?.text.orEmpty()else own?.text?:remote?.text.orEmpty()
        val enabled=q.kind=="application"&&q.answerFormat==EssayNoticeFields.FORMAT
        val sections=if(!enabled)null else if(!s.attempt.submitted&&own!=null)own.sections else if(remote!=null)remote.sections else if(!s.attempt.submitted)EssayNoticeFields() else null
        if(b.answer.text.toString()!=text||noticeShown()!=(sections!=null)||(sections!=null&&noticeValue()!=sections)){if(!switching)rememberLayout();applying=true;b.answer.setText(text);b.answer.visibility=if(sections==null)View.VISIBLE else View.GONE;b.noticeFields.visibility=if(sections!=null)View.VISIBLE else View.GONE;val f=sections?:EssayNoticeFields();fields().zip(listOf(f.title,f.salutation,f.body,f.signature)).forEach{(v,t)->if(v.text.toString()!=t)v.setText(t)};applying=false;if(!switching)restoreLayout()}
        b.convertNotice.visibility=if(enabled&&sections==null&&s.attempt.canEdit())View.VISIBLE else View.GONE
        if(switching){applyLayout();restoreLayout()}
        updateWordCount();updateControls()
    }
    private fun updateWordCount(){val q=currentQuestion()?:return;b.wordCount.text="建议字数 "+q.minWords+"–"+q.maxWords+" · 当前 "+EssayTrainingPolicy.countWords(if(noticeShown())noticeValue().text else b.answer.text.toString())}
    private fun conflict():Boolean{
        val s=snapshot?:return false;val draft=local[selected]?:return false;val remote=s.drafts[selected]
        return draft.attemptRev!=s.attempt.revision||draft.draftRev!=(remote?.revision?:0)
    }
    private fun updateControls(){
        val active=checkOwner();if(initialized&&!active){snapshot=null;local.clear();persisted.clear();b.catalog.removeAllViews();b.material.removeAllViews();b.stem.removeAllViews();b.materialChoice.visibility=View.GONE;b.formatHint.text="";b.formatHint.visibility=View.GONE;b.reviewContent.text="";b.summary.text="";clearAnswers();status("账号已切换；已隐藏原答卷",true)}
        val s=snapshot;val questionReady=s!=null&&selected.isNotBlank()&&rendered==selected&&currentQuestion()!=null&&b.nav.childCount==s.questions.size
        val can=active&&!busy&&questionReady&&s?.attempt?.canEdit()==true
        val layoutReady=active&&questionReady
        b.materialChoice.isEnabled=layoutReady;b.materialOnly.isEnabled=layoutReady;b.materialAndAnswer.isEnabled=layoutReady;b.answerOnly.isEnabled=layoutReady
        b.layoutDivider.isEnabled=layoutReady
        b.refresh.isEnabled=active&&!busy&&!polling
        if(showingCatalog){b.submit.visibility=View.GONE;return}
        val a=s?.attempt
        if(a!=null&&a.mode=="simulation"){
            val secs=(a.remaining()+999)/1000
            b.clock.text=if(a.submitted)"中心已冻结" else String.format(Locale.CHINA,"%02d:%02d",secs/60,secs%60)
            if(!a.submitted&&secs==0L)status("中心截止时间已到；未收文字不能再提交，等待冻结确认")
        }else b.clock.text=when{a==null->"中心时钟未确认";a.submitted->"中心已冻结";else->"不限时"}
        b.answer.isEnabled=can;fields().forEach{it.isEnabled=can};b.convertNotice.isEnabled=can
        val own=local[selected];val remote=s?.drafts?.get(selected);val collided=conflict()
        b.save.isEnabled=can&&online&&!polling&&own!=null&&!collided
        b.save.visibility=if(a?.submitted==true)View.GONE else View.VISIBLE
        b.receipt.text=when{
            a==null->"中心未核对"
            own!=null->(if(persisted[selected]==own)"本机草稿已加密保留，未获中心收件" else "本机未收文字，正在保存本机草稿")+"；中心已收版本 "+(remote?.revision?:0)
            remote!=null->"中心已收文字 · 版本 "+remote.revision
            else->"中心尚未收到文字"
        }
        b.conflictText.visibility=if((collided||a?.submitted==true)&&own!=null)View.VISIBLE else View.GONE
        if(own!=null&&b.conflictText.visibility==View.VISIBLE)b.conflictText.text=if(a?.submitted==true)
            "本机未收文字（不计分）：\n"+own.text else "另一端文字已变化；本机草稿仍保留。\n服务器已收文字：\n"+remote?.text.orEmpty()
        b.resolveConflict.visibility=if(collided&&a?.submitted!=true)View.VISIBLE else View.GONE
        b.resolveConflict.isEnabled=can&&online&&collided
        b.discardDraft.visibility=if(own!=null)View.VISIBLE else View.GONE
        b.discardDraft.isEnabled=!busy&&active
        b.submit.visibility=if(a?.submitted==false)View.VISIBLE else View.GONE
        b.submit.isEnabled=can&&online&&!polling&&local.isEmpty()&&(!EssayPrivatePagesActivity.enabled(this)||
            (originalLocalKnown&&originalPending.values.all{it==0}&&originalTicketQuestion==null))
        val showOriginals=EssayPrivatePagesActivity.enabled(this)&&active&&s!=null
        b.originals.visibility=if(showOriginals)View.VISIBLE else View.GONE
        b.originalStatus.visibility=if(showOriginals)View.VISIBLE else View.GONE
        b.originals.isEnabled=active&&!busy&&questionReady
        if(showOriginals){val sum=a?.answers?.firstOrNull{it.gid==selected}
            b.originalStatus.text=(sum?.let{"中心原稿 "+it.validPages+"/"+it.expectedPages+" 页"+if(it.missing.isEmpty())"" else "；缺 "+it.missing.joinToString("、")}?:"中心原稿状态待核对")+
                if(!originalLocalKnown)"；本机待发未核对" else if((originalPending[selected]?:0)>0||originalTicketQuestion==selected)"；本机未确认收件，进入原稿核对" else ""
        }
        b.summary.visibility=if(a?.submitted==true)View.VISIBLE else View.GONE
        if(a?.submitted==true)b.summary.text=a.answers.joinToString("\n"){item->
            val pos=s.questions.indexOfFirst{it.gid==item.gid}+1
            "第 "+pos+" 题："+(if(item.pending)"待复核" else if(item.hasText||item.validPages>0)"已收答卷" else "未作答")+" · 原稿 "+item.validPages+"/"+item.expectedPages+" 页"+if(item.missing.isEmpty())"" else "；缺 "+item.missing.joinToString("、")
        }
        val tools=EssayStudyToolsActivity.enabled(this)&&active&&s!=null&&online
        b.studyTools.visibility=if(tools&&(a?.mode=="practice"||a?.submitted==true)) View.VISIBLE else View.GONE
        b.studyTools.isEnabled=tools&&!busy
        b.excerpts.visibility=if(tools&&a?.submitted==true)View.VISIBLE else View.GONE
        b.excerpts.isEnabled=tools&&!busy
        b.review.visibility=if(a?.submitted==true)View.VISIBLE else View.GONE
        b.review.isEnabled=!busy&&online&&active
    }
    private fun persistCurrentMessage(){
        if(!initialized||gid.isBlank()||selected.isBlank())return
        val d=local[selected]?:return
        try{synchronized(storageLock){journal.save(gid,selected,d)};persisted[selected]=d;b.receipt.text="本机草稿已加密保留，未获中心收件"}
        catch(e:Exception){status("本机草稿保存未确认："+(e.message?:"请勿离开"),true)}
    }
    private fun saveDraft(){
        val s=snapshot?:return;val q=selected;val d=local[q]?:return
        if(!s.attempt.canEdit()||!online||conflict())return
        handler.removeCallbacks(storeRunnable);persistCurrentMessage()
        run("等待中心文字收件…"){
            val receipt=api.save(session,gid,q,d.attemptRev,d.draftRev,d.text,d.sections)
            withContext(Dispatchers.IO){journal.clearIf(gid,q,d)}
            local.remove(q);persisted.remove(q)
            // Receipt was exact for this revision; don't expose stale local text while loading next snapshot.
            status("中心已确认文字收件 · 版本 "+receipt.revision)
            busy=false;refreshSnapshot(true)
        }
    }
    private fun resolveConflict(){
        val s=snapshot?:return;val q=selected;val d=local[q]?:return
        if(!conflict()||!s.attempt.canEdit())return
        FbDialog.confirm(this,"服务器已收文字已展示。保留本机草稿并绑定当前服务器版本？之后仍需明确保存。",okText="保留并重新核对",cancelText="取消",onOk={
            val next=d.copy(attemptRev=s.attempt.revision,draftRev=s.drafts[q]?.revision?:0)
            local[q]=next;persistCurrentMessage();updateControls();status("已重新绑定草稿；未发送")
        })
    }
    private fun discardDraft(){
        val q=selected;val d=local[q]?:return
        FbDialog.confirm(this,"仅清除本机尚未收件文字？中心已收文字不会修改。",okText="确认清除",cancelText="取消",onOk={
            handler.removeCallbacks(storeRunnable)
            run("清除本机副本…"){withContext(Dispatchers.IO){journal.clearIf(gid,q,d)};local.remove(q);persisted.remove(q);renderAttempt();status("仅清除本机未收文字")}
        })
    }
    private fun submitAttempt(){
        val s=snapshot?:return;if(!s.attempt.canEdit()||local.isNotEmpty())return
        FbDialog.confirm(this,"确认交卷并冻结中心已收文字和原稿？未获收件的文字不会计入。",okText="确认交卷",cancelText="取消",onOk={
            run("正在等待中心冻结确认…"){
                if(EssayPrivatePagesActivity.enabled(this))verifyOriginalsBeforeSubmit(s)
                api.submit(session,gid,s.attempt.revision);busy=false;refreshSnapshot(true)
            }
        })
    }
    private fun originalOwner()=com.lytree.qbank.data.ai.EssayPrivatePageClient.owner(session.baseUrl,session.accountId!!)
    private suspend fun refreshOriginalLocal(){
        if(!EssayPrivatePagesActivity.enabled(this)||!checkOwner())return
        val s=snapshot?:return;val id=gid;val key=originalOwner()
        try{
            val result=withContext(Dispatchers.IO){val out=com.lytree.qbank.data.ai.PrivatePageOutbox(this@EssayLearningActivity)
                s.questions.associate{it.gid to out.list(key,id,it.gid).size} to out.pickerTicket(key,id)?.question}
            if(gid==id&&checkOwner()){originalPending=result.first;originalTicketQuestion=result.second;originalLocalKnown=true;updateControls()}
        }catch(e:CancellationException){throw e}catch(_:Exception){originalLocalKnown=false;updateControls()}
    }
    private fun openOriginals(){
        val q=currentQuestion()?:return;if(!checkOwner()||busy||!EssayPrivatePagesActivity.enabled(this))return
        persistCurrentMessage();originalLocalKnown=false
        startActivity(android.content.Intent(this,EssayPrivatePagesActivity::class.java)
            .putExtra(EssayPrivatePagesActivity.RECORD,gid).putExtra(EssayPrivatePagesActivity.QUESTION,q.gid)
            .putExtra(EssayPrivatePagesActivity.OWNER,originalOwner()).putExtra(EssayPrivatePagesActivity.POSITION,q.position))
    }
    private suspend fun verifyOriginalsBeforeSubmit(s:EssayLearningClient.Snapshot){
        val id=s.attempt.gid;val key=originalOwner()
        withContext(Dispatchers.IO){val out=com.lytree.qbank.data.ai.PrivatePageOutbox(this@EssayLearningActivity)
            require(out.pickerTicket(key,id)==null&&s.questions.all{out.list(key,id,it.gid).isEmpty()}){"存在本机未确认收件原稿，交卷前须核对"}
            val originals=com.lytree.qbank.data.ai.EssayPrivatePageClient(this@EssayLearningActivity)
            s.questions.forEach{q->val target=originals.target(session,id,q.gid)
                require(target.canWrite()&&target.attempt.revision==s.attempt.revision&&target.manifest.missing.isEmpty()&&target.manifest.pages.size==target.manifest.expected){"原稿存在缺页、收件未知或中心截止/版本变化，暂不可交卷"}
            }
        }
    }
    private fun openStudyTools(mode:String){
        if(!EssayStudyToolsActivity.enabled(this)||!checkOwner()||busy)return
        val s=snapshot
        if(mode!=EssayStudyToolsActivity.QUEUE){
            if(!online||s==null||currentQuestion()==null)return
            if(mode==EssayStudyToolsActivity.STUDY&&s.attempt.mode!="practice"&&!s.attempt.submitted)return
            if(mode==EssayStudyToolsActivity.EXCERPTS&&!s.attempt.submitted)return
            persistCurrentMessage()
        }
        startActivity(android.content.Intent(this,EssayStudyToolsActivity::class.java).putExtra(EssayStudyToolsActivity.MODE,mode)
            .putExtra(EssayStudyToolsActivity.RECORD,gid).putExtra(EssayStudyToolsActivity.QUESTION,selected))
    }
    private fun readReview(){
        if(snapshot?.attempt?.submitted!=true)return
        val q=selected
        run("读取中心本题冻结复核…"){
            val r=api.review(session,gid,q);if(q!=selected)return@run
            val ai=r.suggestion?.let{runCatching{AiSuggestion.fromStoredJson(it)}.getOrNull()}
            b.reviewContent.visibility=View.VISIBLE
            b.reviewContent.text=(if(r.status=="confirmed")"中心人工确认： " else "暂计（尚待人工复核）： ")+r.earned+"/"+r.full+" 分"+
                (ai?.let{"\nAI整题建议（仅参考）： "+it.suggestedScore+"/"+it.fullScore+"\n"+it.reason}.orEmpty())+
                "\n中心已收文字：\n"+r.answer.ifBlank{"（无文字）"}+"\n参考答案：\n"+r.reference.ifBlank{"（未提供）"}
            reviewed=q;status("中心复核只读，不修改成绩")
        }
    }
    private fun back(){
        handler.removeCallbacks(storeRunnable);persistCurrentMessage()
        if(showingCatalog){finish();return}
        loadCatalog()
    }
}
