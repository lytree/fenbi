package com.lytree.qbank.ui.essay

import android.content.Context
import android.os.Bundle
import android.view.ContextThemeWrapper
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.google.android.material.button.MaterialButton
import com.lytree.qbank.BuildConfig
import com.lytree.qbank.R
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.EssayLocalJournal
import com.lytree.qbank.data.cloud.EssayStudyToolsClient
import com.lytree.qbank.databinding.ActivityEssayStudyToolsBinding
import com.lytree.qbank.ui.layout.applyNavBarBottomPadding
import com.lytree.qbank.ui.widget.FbDialog
import kotlinx.coroutines.*
import java.util.UUID

/** Native manual study and private recitation. No AI dispatch, answer or grade writes. */
class EssayStudyToolsActivity:AppCompatActivity(){
    companion object{
        const val MODE="essay_tools_mode";const val RECORD="essay_tools_record";const val QUESTION="essay_tools_question"
        const val STUDY="study";const val EXCERPTS="excerpts";const val QUEUE="queue"
        fun enabled(context:Context)=context.resources.getBoolean(R.bool.essay_native_study_tools_enabled)||
            (BuildConfig.DEBUG&&context.packageName.endsWith(".bankqa"))
    }
    private lateinit var b:ActivityEssayStudyToolsBinding
    private lateinit var session:CloudSync.Session
    private lateinit var journal:EssayLocalJournal
    private val api by lazy{EssayStudyToolsClient(this)}
    private var mode="";private var record="";private var question=""
    private var busy=false;private var authorized=false;private var localKnown=false
    private var base:EssayStudyToolsClient.Study?=null
    private var draft:EssayLocalJournal.StudyDraft?=null
    private var conflict=false
    private var recitation:EssayStudyToolsClient.Recitation?=null
    private var queue:EssayStudyToolsClient.Due?=null
    private var lastStatus=""
    private var dialog:android.app.Dialog?=null
    private fun owns()=::session.isInitialized&&CloudSync.load(this)==session
    override fun onCreate(state:Bundle?){
        super.onCreate(state)
        mode=intent.getStringExtra(MODE).orEmpty();record=intent.getStringExtra(RECORD).orEmpty();question=intent.getStringExtra(QUESTION).orEmpty()
        val active=CloudSync.load(this)
        if(!enabled(this)||active==null||active.accountId.isNullOrBlank()||mode !in setOf(STUDY,EXCERPTS,QUEUE)||mode!=QUEUE&&(record.isBlank()||question.isBlank())){finish();return}
        session=active;journal=EssayLocalJournal(this,session)
        b=ActivityEssayStudyToolsBinding.inflate(layoutInflater);setContentView(b.root);b.bottomBar.applyNavBarBottomPadding()
        b.titleBar.setTitle(when(mode){STUDY->"人工材料拆解";EXCERPTS->"申论专用摘录";else->"申论到期复习"})
        b.titleBar.onBack={if(!busy)finish()}
        b.refresh.setOnClickListener{refresh()};b.save.setOnClickListener{save()}
        b.save.visibility=if(mode==STUDY)View.VISIBLE else View.GONE
        refresh()
        lifecycleScope.launch{while(isActive){delay(250);if(!owns()){dialog?.dismiss();b.content.removeAllViews();authorized=false;message("账号已切换；本机加密笔记保留",true);controls();finish();break}}}
    }
    private fun message(msg:String,error:Boolean=false){
        lastStatus=msg;b.status.text=msg;b.status.setTextColor(getColor(if(error)R.color.fb_danger else R.color.fb_text_secondary))
    }
    private fun run(label:String,work:suspend()->Unit){
        if(busy||!owns())return
        busy=true;message(label);controls();render()
        lifecycleScope.launch{
            try{work()}
            catch(e:CancellationException){throw e}
            catch(e:Exception){
                authorized=false
                if(e is com.lytree.qbank.data.cloud.EssayLearningClient.Failure&&e.status in listOf(401,403,404,503)){
                    base=null;recitation=null;queue=null
                }
                message((e.message?:"操作未确认")+"；请重新核对中心，不自动重试。",true)
            }finally{busy=false;if(owns())render()else b.content.removeAllViews();controls()}
        }
    }
    private fun controls(){
        if(!::b.isInitialized)return
        b.refresh.isEnabled=owns()&&!busy
        b.save.isEnabled=owns()&&!busy&&authorized&&localKnown&&draft!=null&&!conflict&&base!=null
    }
    private fun refresh(cursor:EssayStudyToolsClient.Cursor?=null)=run("正在读取中心…"){
        if(mode==STUDY)readStudy()
        else if(mode==EXCERPTS){recitation=api.recitation(session,record,question);authorized=true;message("专用摘录不改变成绩；明确确认才写入。")}
        else {queue=api.queue(session,cursor);authorized=true;message("只读取当前账号已到期的申论摘录；不修改普通背诵记录。")}
    }
    private suspend fun readStudy(){
        val saved=withContext(Dispatchers.IO){journal.study(record,question)}
        localKnown=true;draft=saved
        val latest=api.study(session,record,question)
        val exact=saved!=null&&saved.configRevision==latest.configRevision&&latest.revision==saved.baseRev+1&&saved.document==latest.document
        if(exact){withContext(Dispatchers.IO){journal.clearStudyIf(record,question,saved!!)};draft=null}
        base=latest
        conflict=draft?.let{it.configRevision!=latest.configRevision||it.baseRev!=latest.revision}?:false
        authorized=true
        message(if(conflict)"中心已有其他版本；保留本机笔记，请核对后再决定。"
            else if(exact)"中心已核对收到相同笔记；本机加密待存已移除。"
            else if(draft!=null)"本机加密未保存笔记已恢复；明确保存才发往中心。"
            else "中心已保存 v"+latest.revision+"；人工材料工具不计分。")
    }
    private fun change(next:EssayStudyToolsClient.Document){
        val server=base?:return
        if(busy||!authorized||!localKnown||!owns())return
        if(!next.valid(server.allowed)){message("笔记格式或长度无效",true);return}
        val target=draft?.copy(document=next)?:EssayLocalJournal.StudyDraft(server.configRevision,server.revision,next)
        run("正在保存本机加密笔记…"){
            withContext(Dispatchers.IO){journal.saveStudy(record,question,target)}
            draft=target;authorized=true;message("本机未保存笔记已加密；中心尚未收到。")
        }
    }
    private fun save(){
        val server=base?:return;val own=draft?:return
        if(busy||!authorized||conflict||own.configRevision!=server.configRevision||own.baseRev!=server.revision)return
        dialog=FbDialog.confirm(this,"将本机人工选段、笔记与提纲保存到中心？不会发送给 AI，不改变答卷/成绩。",okText="确认保存材料笔记",onOk={
            run("正在等待中心收件…"){
                // Keep exact local version if writes or response fail. Only authenticated readback can remove it.
                try{api.save(session,record,question,server,own.document)}
                catch(e:com.lytree.qbank.data.cloud.EssayLearningClient.Failure){if(e.status!=409)throw e}
                readStudy()
            }
        })
    }
    private fun rebind(){
        val remote=base?:return;val own=draft?:return
        if(!conflict||!authorized||remote.configRevision!=own.configRevision)return
        dialog=FbDialog.confirm(this,"确认已阅读中心 v"+remote.revision+"，保留本机版本并重新绑定？此操作不发送，随后仍需明确保存。",okText="保留本机并重新绑定",onOk={
            run("重新核对中心版本…"){
                val latest=api.study(session,record,question);base=latest
                if(latest.configRevision!=remote.configRevision||latest.revision!=remote.revision||latest.document!=remote.document){
                    conflict=true;authorized=true;message("中心再次变化，本机不变；请重新核对。",true);return@run
                }
                require(own.document.valid(latest.allowed))
                val rebound=own.copy(baseRev=latest.revision)
                withContext(Dispatchers.IO){journal.saveStudy(record,question,rebound)}
                draft=rebound;conflict=false;authorized=true;message("已重新绑定 v"+latest.revision+"；未发送，请再次确认保存。")
            }
        })
    }
    private fun discard(){
        val own=draft?:return
        dialog=FbDialog.confirm(this,"清除本机未保存的材料笔记？中心版本不会修改。",okText="清除本机材料笔记",destructive=true,onOk={
            run("正在清除本机笔记…"){
                withContext(Dispatchers.IO){journal.clearStudyIf(record,question,own)}
                draft=null;readStudy()
            }
        })
    }
    private fun dp(n:Int)=(resources.displayMetrics.density*n).toInt()
    private fun text(t:String,header:Boolean=false){
        b.content.addView(TextView(this).apply{
            text=t;setTextColor(getColor(if(header)R.color.fb_text_title else R.color.fb_text_body));textSize=if(header)16f else 14f
            if(header)setTypeface(typeface,android.graphics.Typeface.BOLD);setPadding(0,dp(if(header)14 else 6),0,dp(6));setTextIsSelectable(!header)
        })
    }
    private fun button(label:String,enabled:Boolean=authorized&&!busy,action:()->Unit){
        b.content.addView(MaterialButton(ContextThemeWrapper(this,R.style.FbGhostButton)).apply{
            text=label;isEnabled=enabled&&!busy&&owns();setOnClickListener{if(owns()&&!busy)action()}
        },LinearLayout.LayoutParams(-1,-2))
    }
    private fun input(title:String,value:String,max:Int,multiline:Boolean=true,accept:(String)->Unit){
        dialog=FbDialog.input(this,title=title,initial=value,multiline=multiline,okText="确认本机修改",onOk={v->
            if(!owns()||busy||!authorized)return@input
            if(v.length>max){message("最多 "+max+" 个字符，本机内容不变",true);return@input}
            accept(v)
        })
    }
    private fun describe(d:EssayStudyToolsClient.Document)=buildString{
        d.selections.forEach{append(it.reference.materialGid+"/"+it.reference.paragraphId+"："+it.tag+" "+it.note+"\n")}
        d.outline.forEach{append(it.title+"："+it.text+"\n")}
        if(isEmpty())append("无选段或提纲")
    }
    private fun render(){
        if(!::b.isInitialized)return
        b.content.removeAllViews()
        if(!owns())return
        when(mode){STUDY->renderStudy();EXCERPTS->renderExcerpts();QUEUE->renderQueue()}
        controls()
    }
    private fun renderStudy(){
        val s=base
        if(s==null){if(draft!=null){text("本机加密笔记已保留；中心未核对前不显示、不发送。");button("清除本机笔记",!busy){discard()}};return}
        text("中心版本 v"+s.revision+" · 冻结配置 v"+s.configRevision+if(draft!=null)" · 本机未保存" else "",true)
        val d=draft?.document?:s.document
        if(conflict){
            text("中心版本与本机不同，禁止直接保存。",true)
            button("查看中心笔记",authorized){dialog=FbDialog.text(this,describe(s.document),title="中心 v"+s.revision)}
            button("查看本机笔记",authorized){dialog=FbDialog.text(this,describe(d),title="本机未保存")}
            if(draft?.configRevision==s.configRevision)button("核对后保留本机版本"){rebind()}
        }
        if(draft!=null)button("放弃本机未保存笔记",!busy){discard()}
        val editable=authorized&&!conflict
        text("冻结材料段落",true)
        s.paragraphs.forEach{p->
            val index=d.selections.indexOfFirst{it.reference==p.ref}
            text(p.title+" · "+p.ref.paragraphId+"\n"+p.text)
            button(if(index<0)"选择段落 "+p.ref.paragraphId else "取消选择 "+p.ref.paragraphId,editable){
                val next=if(index<0)d.copy(selections=d.selections+EssayStudyToolsClient.Selection(p.ref,"","")) else d.copy(
                    selections=d.selections.filter{it.reference!=p.ref},outline=d.outline.map{it.copy(references=it.references.filter{r->r!=p.ref})})
                if(index<0)change(next)else dialog=FbDialog.confirm(this,"取消选段会移除该段的笔记及提纲引用。",onOk={change(next)})
            }
        }
        text("人工选段与笔记",true)
        d.selections.forEachIndexed{i,sel->
            text("第 "+(i+1)+" 个选段 · "+sel.reference.paragraphId+"\n标签："+sel.tag+"\n笔记："+sel.note)
            fun update(v:EssayStudyToolsClient.Selection)=change(d.copy(selections=d.selections.toMutableList().apply{set(i,v)}))
            button("编辑标签 "+(i+1),editable){input("选段标签",sel.tag,64,false){update(sel.copy(tag=it))}}
            button("编辑笔记 "+(i+1),editable){input("拆解笔记",sel.note,20000){update(sel.copy(note=it))}}
            if(i>0)button("上移选段 "+(i+1),editable){change(d.copy(selections=d.selections.toMutableList().apply{add(i-1,removeAt(i))}))}
            if(i<d.selections.lastIndex)button("下移选段 "+(i+1),editable){change(d.copy(selections=d.selections.toMutableList().apply{add(i+1,removeAt(i))}))}
        }
        text("人工提纲（不计分）",true)
        d.outline.forEachIndexed{i,n->
            text("提纲 "+(i+1)+"："+n.title+"\n"+n.text+"\n引用："+n.references.joinToString("、"){it.paragraphId})
            fun update(v:EssayStudyToolsClient.Node)=change(d.copy(outline=d.outline.toMutableList().apply{set(i,v)}))
            button("编辑标题 "+(i+1),editable){input("提纲标题",n.title,200,false){update(n.copy(title=it))}}
            button("编辑内容 "+(i+1),editable){input("提纲内容",n.text,20000){update(n.copy(text=it))}}
            d.selections.forEachIndexed{idx,sel->val ref=sel.reference
                button((if(ref in n.references)"取消引用 " else "引用 ")+"选段 "+(idx+1)+" / 提纲 "+(i+1),editable){update(n.copy(references=if(ref in n.references)n.references-ref else n.references+ref))}}
            button("删除提纲 "+(i+1),editable){dialog=FbDialog.confirm(this,"删除这一项本机提纲？",onOk={change(d.copy(outline=d.outline.filter{it.id!=n.id}))})}
        }
        button("添加提纲项",editable&&d.outline.size<100){change(d.copy(outline=d.outline+EssayStudyToolsClient.Node(UUID.randomUUID().toString(),"","",emptyList())))}
    }
    private fun renderExcerpts(){
        val r=recitation?:return
        text("已冻结来源 · 配置 v"+r.configRevision,true)
        r.sources.forEachIndexed{i,s->
            text(s.title+" · "+(s.ref?.paragraphId?:s.field.orEmpty())+"\n"+s.text)
            button("从来源 "+(i+1)+" 摘录"){newExcerpt(r,s)}
        }
        text("私有摘录 "+r.cards.size+" 张",true)
        if(r.cards.isEmpty())text("暂无摘录")
        r.cards.forEach{card->renderCard(card,r.now)}
    }
    private fun newExcerpt(r:EssayStudyToolsClient.Recitation,source:EssayStudyToolsClient.Source){
        // The user picks an exact substring of a frozen source. Never create automatically.
        dialog=FbDialog.input(this,title="选择原文摘录（必须为连续原文）",initial=source.text.take(2000),okText="下一步",onOk={excerpt->
            if(!owns()||!authorized||busy)return@input
            if(excerpt.isBlank()||excerpt.length>2000||!source.text.contains(excerpt)){message("摘录必须是来源的连续原文且最多2000字",true);return@input}
            dialog=FbDialog.list(this,"摘录类别",arrayOf("论点","表达")){choice->
                if(!owns()||busy||!authorized)return@list
                val kind=if(choice==0)"argument"else"phrase"
                dialog=FbDialog.input(this,title="摘录笔记（可留空）",initial="",okText="核对摘录",onOk={note->
                    if(note.length>4000){message("笔记最多4000字",true);return@input}
                    dialog=FbDialog.confirm(this,"将以下摘录保存到本次申论记录？\n"+excerpt,okText="确认保存摘录",onOk={
                        run("正在等待摘录收件…"){api.create(session,record,question,r.configRevision,source,kind,excerpt,note);recitation=api.recitation(session,record,question);authorized=true;message("摘录已核对，尚未自动加入复习。")}
                    })
                })
            }
        })
    }
    private fun renderCard(c:EssayStudyToolsClient.Card,now:Long){
        text((if(c.kind=="argument")"论点" else "表达")+" · "+if(c.queued){if(c.due<=now)"已到期" else "等待下次复习"} else "未加入复习",true)
        text(c.excerpt+"\n笔记："+c.note+"\n已复习 "+c.count+" 次 · v"+c.revision)
        button("编辑摘录笔记"){input("摘录笔记",c.note,4000){cardAction(c,"note",it,"确认修改摘录笔记")}}
        if(!c.queued)button("加入申论复习"){cardAction(c,"queue","","确认加入复习")}
        else if(c.due<=now){button("已记住"){cardAction(c,"known","","确认已记住")};button("再练一次"){cardAction(c,"again","","确认再练一次")}}
    }
    private fun cardAction(c:EssayStudyToolsClient.Card,action:String,note:String,label:String){
        dialog=FbDialog.confirm(this,label+"？此操作仅修改这一张申论摘录。",okText=label,onOk={
            run("正在等待复习状态收件…"){
                api.action(session,c,action,note)
                if(mode==QUEUE)queue=api.queue(session)else recitation=api.recitation(session,record,question)
                authorized=true;message("中心已确认，且未改动普通记录或成绩。")
            }
        })
    }
    private fun renderQueue(){
        val page=queue?:return
        text("到期 "+page.total+" 张",true)
        if(page.entries.isEmpty())text("当前没有到期的申论摘录")
        page.entries.forEach{entry->text(entry.paperName+" · 第 "+(entry.position+1)+" 题",true);renderCard(entry.card,page.now)}
        page.next?.let{cursor->button("下一页到期摘录"){refresh(cursor)}}
    }
}