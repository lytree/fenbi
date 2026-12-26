package com.lytree.qbank.ui.recite

import android.app.AlertDialog
import android.content.Context
import android.widget.*
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.*
import com.lytree.qbank.engine.*
import com.lytree.qbank.ui.widget.FbTitleBar
import kotlinx.coroutines.*
import java.util.Date

/** Owner-bound M5 group directory and durable practice host; no automatic fallback to another source. */
internal class ContrastHubView(
    context:Context,private val bar:FbTitleBar,private val jobs:CoroutineScope,
    private val exit:()->Unit,private val planLimit:Int?=null,private val preferredGroup:String?=null
):LinearLayout(context) {
    private val owner=StudyStore.currentOwner(context)
    private val db=QBankDb.get(context)
    private val store=ContrastStore(db.writableDatabase)
    private var practice:ContrastPracticeView?=null
    private var controller:ContrastPracticeController?=null
    private var historyShowing=false
    private var autoOpen=preferredGroup
    private var generation=0
    private var loading=false
    init {orientation=VERTICAL;if(CloudSync.load(context)==null)showDirectory("离线 · 签名缓存") else {screen("实词对比辨析");load()}}

    fun checkAccount():Boolean {
        val active=StudyStore.currentOwner(context)==owner && db.syncState("contrast_denied:"+owner.key)!="true"
        if(!active){
            generation++;practice?.checkAccount();practice=null;controller=null
            removeAllViews();addView(TextView(context).apply{text="学习空间或访问权限已改变，请返回重新进入。"})
        }
        return active
    }

    private fun vertical()=LinearLayout(context).apply{orientation=VERTICAL;val p=(14*resources.displayMetrics.density).toInt();setPadding(p,p,p,p)}
    private fun label(parent:LinearLayout,text:String){parent.addView(TextView(context).apply{this.text=text;textSize=16f;setPadding(0,6,0,6)})}
    private fun button(parent:LinearLayout,text:String,action:()->Unit){parent.addView(Button(context).apply{this.text=text;isAllCaps=false;setOnClickListener{if(checkAccount())action()}})}
    private fun screen(title:String):LinearLayout {
        removeAllViews();bar.clearActions();bar.setTitle(title);bar.showBack(true);bar.onBack={back()}
        return vertical().also{column->addView(ScrollView(context).apply{addView(column)},LayoutParams(-1,-1))}
    }

    private fun load(){
        if(!checkAccount()||loading)return
        val session=CloudSync.load(context)
        if(session==null){showDirectory("离线 · 仅使用当前学习空间已签名词组");return}
        if(session.accountId==null||StudyStore.cloudOwner(session)!=owner){showDirectory("账号身份尚未确认");return}
        val ticket=++generation;loading=true
        jobs.launch {
            val result=runCatching { ContrastSyncCoordinator.sync(context,session) }
            if(ticket!=generation||!checkAccount())return@launch
            loading=false
            val note=when{
                result.getOrNull()?.supported==false->"服务暂未开放辨析；已有记录保留"
                result.getOrNull()?.catalogRefreshed==true->"已同步目录"
                result.isFailure->"连接失败 · 仅当前空间的签名缓存"
                else->"目录待确认 · 保留本机缓存"
            }
            if(practice==null&&!historyShowing)showDirectory(note)
        }
    }

    private fun showDirectory(note:String?=null) {
        if(!checkAccount())return
        practice=null;controller=null;historyShowing=false
        val column=screen("实词对比辨析")
        if(note!=null)label(column,note)
        val catalog=runCatching {store.catalog(owner)}.getOrNull()
        val permitted=ContrastSyncCoordinator.available(context)
        val pending=store.pendingCount(owner)
        label(column,"辨析记录待同步 $pending 场")
        button(column,"学习记录 / 易混历史"){showHistory()}
        button(column,"刷新目录与同步"){load()}
        if(!permitted){label(column,"当前服务未开放或未确认辨析能力；既有历史仅回看。");return}
        if(catalog==null||catalog.groups.isEmpty()){
            label(column,"暂无可用词组。请连接当前中心下载；不会自动切回另一份旧词库。")
            return
        }
        val group=autoOpen?.let{gid->catalog.groups.firstOrNull{it.groupGid==gid}}
        autoOpen=null
        label(column,if(catalog.source=="workspace")"工作集词组" else "旧词库 · 对比分组")
        catalog.groups.forEach{g->
            val available=g.memberProofs.size+g.choices.size
            val label=g.path.joinToString(" / ").ifBlank{g.library}+" · ${g.members.size} 词 · "+if(available>0)"可训练" else "仅回看"
            button(column,label){open(g)}
        }
        if(group!=null)open(group)
    }

    private fun open(group:ContrastGroupSnapshot) {
        if(!checkAccount()||!ContrastSyncCoordinator.available(context))return
        val c=ContrastPracticeController(owner.key,group,android.os.SystemClock::elapsedRealtime,System::currentTimeMillis)
        controller=c
        bar.clearActions();bar.setTitle(group.path.lastOrNull()?:group.library);bar.onBack={back()}
        jobs.launch {
            if(com.lytree.qbank.ui.paper.StudyExportHost.capability(context)&&controller==c&&checkAccount())
                bar.addTextAction("对折默写纸"){com.lytree.qbank.ui.paper.StudyExportHost.openGroup(context,jobs,group)}
        }
        val view=ContrastPracticeView(context,c,currentOwner={
            StudyStore.currentOwner(context).takeIf{it==owner && db.syncState("contrast_denied:"+owner.key)!="true"}?.key
        },save={completion,ack->
            jobs.launch {
                val result=withContext(Dispatchers.IO) {
                    if(StudyStore.currentOwner(context)!=owner)ContrastSaveResult.CONFLICT
                    else runCatching{store.complete(owner,completion)}.getOrDefault(ContrastSaveResult.RETRY)
                }
                ack(result)
                if(result in setOf(ContrastSaveResult.SAVED,ContrastSaveResult.ALREADY_SAVED))StudySyncCoordinator.request(context)
            }
        },history={store.history(owner)},onExit={leavePractice()},onSaved={StudySyncCoordinator.request(context)},planLimit=planLimit)
        practice=view;removeAllViews();addView(view,LayoutParams(-1,-1))
    }

    private fun leavePractice() {
        val c=controller
        if(c!=null&&c.itemCount()>0&&!c.isCompleted()){
            AlertDialog.Builder(context).setTitle("本次辨析尚未保存").setMessage("返回将放弃尚未保存的练习；已完成的历史不会删除。")
                .setNegativeButton("继续练习",null).setPositiveButton("放弃本次"){_,_->showDirectory()}.show()
        }else showDirectory()
    }

    private fun showHistory(){
        if(!checkAccount())return
        historyShowing=true
        val column=screen("辨析学习记录")
        val rows=store.rows(owner).sortedByDescending{it.updatedAt}
        if(rows.isEmpty())label(column,"暂无辨析记录")
        rows.forEach{row->
            val p=row.payload;val s=ContrastPracticeStatistics.summarize(p)
            val time=java.text.DateFormat.getDateTimeInstance().format(Date(p.getLong("finishedAt")))
            button(column,"$time · ${s.planCount} 次 · 选词 ${s.choiceCorrect}/${s.choiceAnswered} · ${row.state}"){showRecord(row)}
        }
    }

    private fun showRecord(row:ContrastStore.Row){
        if(!checkAccount())return
        historyShowing=true
        val p=row.payload;val column=screen("冻结辨析历史")
        label(column,"原词组版本 ${p.getLong("contentRev")} · ${p.getString("source")} · 原题快照")
        val items=p.getJSONArray("items")
        for(i in 0 until items.length()){
            val item=items.getJSONObject(i);val s=item.getJSONObject("snapshot")
            if(item.optString("mode")=="choice"){
                label(column,s.optString("stem"))
                val options=s.getJSONArray("options")
                for(j in 0 until options.length()){
                    val o=options.getJSONObject(j);val id=o.getString("wordId")
                    label(column,o.getString("text")+(if(id==item.optString("correctId"))" · 正确" else "")+(if(id==item.optString("selectedId"))" · 已选" else ""))
                }
                label(column,s.optString("explanation"))
            }else {
                val m=s.getJSONObject("reveal")
                label(column,m.optString("word")+" · "+m.optString("meaning")+" · "+if(s.optString("value")=="known")"已掌握"else"不确定")
            }
        }
        button(column,"删除本场记录"){
            AlertDialog.Builder(context).setTitle("删除这场辨析？")
                .setNegativeButton("取消",null).setPositiveButton("删除"){_,_->
                    jobs.launch {
                        val ok=withContext(Dispatchers.IO){StudyStore.currentOwner(context)==owner && store.requestDelete(owner,row.gid,System.currentTimeMillis())}
                        if(!checkAccount())return@launch
                        if(ok){StudySyncCoordinator.request(context);showHistory()}else Toast.makeText(context,"已有待同步记录，请先同步确认",Toast.LENGTH_SHORT).show()
                    }
                }.show()
        }
        button(column,"返回历史"){showHistory()}
    }

    fun back(){
        if(practice!=null){leavePractice();return}
        if(historyShowing){showDirectory();return}
        generation++;exit()
    }
}
