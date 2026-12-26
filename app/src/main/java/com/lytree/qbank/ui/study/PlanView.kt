package com.lytree.qbank.ui.study

import android.app.AlertDialog
import android.content.Context
import android.widget.*
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.*
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneId

internal data class PlanAction(val redo:Boolean,val ids:List<Long>,val draftId:Long?=null,val calcCount:Int=0,val contrastCount:Int=0,val contrastGroupGid:String?=null)

internal class PlanView(context: Context, private val scope: CoroutineScope, val start: (PlanAction)->Unit) :
    LinearLayout(context) {
    private val db=QBankDb.get(context)
    private val label=TextView(context)
    private val edit=Button(context).apply { text="设置计划" }
    private var job:Job?=null
    private var editing=false

    init {
        gravity=android.view.Gravity.CENTER_VERTICAL
        addView(label,LayoutParams(0,LayoutParams.WRAP_CONTENT,1f))
        addView(edit)
        refresh()
        scope.launch {
            while(isActive){
                delay(60_000)
                if(isShown && !editing) refresh()
            }
        }
    }

    fun refresh(){
        if(job?.isActive==true || editing)return
        val owner=StudyStore.currentOwner(context)
        val key="study_plan:"+owner.key
        edit.isEnabled=false
        job=scope.launch {
            mutex.withLock {
                if(owner!=StudyStore.currentOwner(context))return@withLock
                val state=withContext(Dispatchers.IO) {
                    PlanState(db.syncState(key) ?: context.getSharedPreferences("daily_plan",Context.MODE_PRIVATE).getString(owner.key,null))
                }
                suspend fun store(){ withContext(Dispatchers.IO){ db.setSyncState(key,state.serialize()) } }
                suspend fun active(session:CloudSync.Session) {
                    check(owner==StudyStore.currentOwner(context) && CloudSync.load(context)==session)
                }
                if(!owner.cloud && state.pending!=null){state.migrateLocalPreview();store()}
                var status=if(owner.cloud)"本机暂估" else "仅本机"
                var fresh=false
                val session=CloudSync.load(context)
                if(owner.cloud && session?.accountId!=null && StudyStore.cloudOwner(session)==owner){
                    try {
                        val cap=CloudSync.syncStatus(session,0)
                        active(session)
                        withContext(Dispatchers.IO){StudyRestoreGuard.verify(db,owner,cap)}
                        state.setCalcCapability(cap.optJSONObject("studyFeatures")?.optBoolean("calcReplay")==true)
                        state.setContrastCapability(com.lytree.qbank.data.cloud.ContrastWireContract.supports(cap));store()
                        if(!PlanState.supported(cap)) {
                            status="旧服务 · 本机暂存"
                        } else {
                            val pending=state.pending
                            if(pending!=null && state.issue.isBlank() && state.remote==null){
                                StudyWriteGate.local(context,session)
                                val r=CloudSync.push(session,state.batch(),pending).single()
                                active(session)
                                state.acknowledge(r)
                                store()
                            }
                            var hasMore=true
                            repeat(100) {
                                if(hasMore) {
                                    val page=CloudSync.planChanges(session,state.cursor)
                                    active(session)
                                    withContext(Dispatchers.IO){StudyRestoreGuard.page(db,owner,state.cursor,page)}
                                    state.applyPage(page)
                                    store()
                                    hasMore=page.hasMore
                                }
                            }
                            val day=CloudSync.planDay(session)
                            active(session)
                            state.acceptDay(day)
                            store()
                            fresh=!hasMore && day.optBoolean("complete",false)
                            status=when {
                                state.remote!=null -> "需处理冲突"
                                state.issue.isNotBlank() -> "需处理 · ${state.issue}"
                                state.pending!=null -> "待同步"
                                fresh -> "已同步"
                                else -> "本机暂估"
                            }
                        }
                    } catch(e:CancellationException){throw e}
                    catch(_:StudyRestoreGuard.Paused){status="已暂停 · 核对中心恢复"}
                    catch(_:Exception){status=if(state.pending!=null)"待同步 · 本机暂存" else "本机暂估"}
                }
                if(owner!=StudyStore.currentOwner(context))return@withLock

                if(StudyRestoreGuard.blocked(db,owner))status="已暂停 · 核对中心恢复"
                val now=System.currentTimeMillis()
                val timeline=state.latest?.optJSONObject("payload") ?: state.draft?.optJSONObject("payload")
                val today=PlanState.dateAt(timeline,now)
                val cachedSummary=state.summary?.takeIf{it.optString("day")==today.toString()}
                val plan=state.draft?.takeIf { it.getJSONObject("payload").optString("effectiveDay")<=today.toString() }
                    ?: (if(fresh)cachedSummary?.optJSONObject("plan") else state.current(today)) ?: state.current(today)
                val data=plan?.optJSONObject("payload") ?: JSONObject()
                val weekend=today.dayOfWeek.value>=6
                val targets=data.optJSONObject(if(weekend)"weekendTargets" else "weekdayTargets")
                val x=targets?.optInt("exam")?:0
                val y=targets?.optInt("redo")?:0
                val calcEnabled=!owner.cloud || state.calcReplayEnabled
                val z=if(calcEnabled)targets?.optInt("calc")?:0 else 0
                val contrastEnabled=owner.cloud && state.contrastEnabled && db.syncState("contrast_denied:"+owner.key)!="true"
                val w=if(contrastEnabled)targets?.optInt("contrast")?:0 else 0
                val enabled=data.optBoolean("enabled") && (x>0||y>0||z>0||w>0)
                val bound=db.syncState("recordSyncOwner")
                val identity=CloudSync.savedStudyIdentity(context)
                val allowLocal=if(owner.cloud) identity!=null && bound=="${identity.baseUrl}\n${identity.identifier}" else bound==null
                val local=withContext(Dispatchers.IO) {
                    if(allowLocal) PlanCounts.query(db,today,timeline,fresh) else PlanCounts.Local(emptyList(),emptySet(),false)
                }
                val calcLocal=withContext(Dispatchers.IO) { if(calcEnabled)PlanCounts.calcLocal(db,owner,today,timeline,fresh) else PlanCounts.Local(emptyList(),emptySet(),false) }
                val contrastLocal=withContext(Dispatchers.IO){ if(contrastEnabled)PlanCounts.contrastLocal(db,owner,today,timeline,fresh) else PlanCounts.Local(emptyList(),emptySet(),false) }
                val totals=PlanCounts.combine(PlanCounts.confirmed(cachedSummary),local.rows+calcLocal.rows+contrastLocal.rows,local.deleted+calcLocal.deleted+contrastLocal.deleted)
                val contrast=totals.contrast
                val remainingContrast=(w-contrast).coerceAtLeast(0)
                val calc=totals.calc
                val remainingCalc=(z-calc).coerceAtLeast(0)
                val exam=totals.exam
                val redo=totals.redo
                val remainingExam=(x-exam).coerceAtLeast(0)
                val remainingRedo=(y-redo).coerceAtLeast(0)
                val action=withContext(Dispatchers.IO) {
                    val recent=if(allowLocal)db.listRecords(20,0) else emptyList()
                    val draft=recent.firstOrNull{it.status=="ongoing" && it.name.startsWith("今日计划")}
                    if(draft!=null) PlanAction(false,emptyList(),draft.id)
                    else {
                        val wrong=if(allowLocal && remainingRedo>0)
                            db.getQuestionsInOrder(db.wrongQuestionIds(db.reviewPreference("includePartialWrong","1")=="1"))
                                .filter{!it.disabled}.map{it.id}.take(remainingRedo) else emptyList()
                        if(wrong.isNotEmpty()) PlanAction(true,wrong)
                        else {
                            val paper=recent.firstOrNull{it.paperId>0}?.paperId
                            val candidates=if(remainingExam>0) {
                                (listOfNotNull(paper) + db.listPapers().map{it.id}).distinct().asSequence()
                                    .map{db.listQuestions(it,limit=remainingExam.coerceAtMost(500)).map{q->q.id}}
                                    .firstOrNull{it.isNotEmpty()}.orEmpty()
                            } else emptyList()
                            val rec=cachedSummary?.optJSONObject("recommendation")?.takeIf{it.optString("task")=="contrast"}
                            val groups=if(remainingContrast>0)runCatching{ContrastStore(db.readableDatabase).catalog(owner)?.groups.orEmpty()}.getOrDefault(emptyList())else emptyList()
                            val group=groups.filter{it.memberProofs.isNotEmpty()}.let{valid->valid.firstOrNull{it.groupGid==rec?.optString("groupGid")}?:valid.firstOrNull()}
                            val quantity=if(group!=null)minOf(remainingContrast,group.memberProofs.size,1000) else if(fresh&&rec!=null&&remainingContrast>0)minOf(remainingContrast,rec.optInt("quantity"),1000) else 0
                            val examRatio=if(candidates.isNotEmpty())remainingExam.toDouble()/x.coerceAtLeast(1)else -1.0
                            val calcRatio=if(remainingCalc>0)remainingCalc.toDouble()/z else -1.0
                            val contrastRatio=if(quantity>0)remainingContrast.toDouble()/w else -1.0
                            when {
                                quantity>0&&contrastRatio>examRatio&&contrastRatio>calcRatio->PlanAction(false,emptyList(),contrastCount=quantity,contrastGroupGid=group?.groupGid?:rec?.optString("groupGid"))
                                remainingCalc>0&&calcRatio>examRatio->PlanAction(false,emptyList(),calcCount=remainingCalc.coerceAtMost(100))
                                else->PlanAction(false,candidates)
                            }
                        }
                    }
                }
                if(owner!=StudyStore.currentOwner(context))return@withLock
                val left=if(action.redo)remainingRedo else remainingExam
                val estimate=withContext(Dispatchers.IO) { if(allowLocal && action.ids.isNotEmpty()) PlanCounts.estimate(PlanCounts.recentQuestionSeconds(db,action.redo),action.ids.size) else null }
                val recommended=when {
                    action.draftId!=null -> "继续草稿"
                    action.contrastCount>0 -> "继续辨析 ${action.contrastCount} 次"
                    action.calcCount>0 -> "继续速算 $remainingCalc 题"+if(action.calcCount<remainingCalc)"（本组 ${action.calcCount} 题）" else ""
                    action.ids.isNotEmpty() -> (if(action.redo)"错题重练" else "继续刷题")+" $left 题"+if(action.ids.size<left)"（本机可做 ${action.ids.size} 题）" else ""
                    remainingExam>0 -> "继续刷题 $remainingExam 题 · 选卷或下载"
                    remainingRedo>0 -> "暂无可离线重练题目"
                    remainingContrast>0 -> "暂无可辨析词组 · 请同步目录"
                    else -> "今日已完成"
                }
                if(fresh && (local.provisional || calcLocal.provisional || contrastLocal.provisional) && status=="已同步")status="暂估 · 本机待确认"
                val done=listOf(x to exam,y to redo,z to calc,w to contrast).filter{it.first>0}
                label.text=if(enabled) "今日计划 · $status  "+data.optString("examName")+" "+data.optString("examDate")+
                    "\n刷题 $exam/$x   重练 $redo/$y"+(if(calcEnabled && z>0)"   速算 $calc/$z" else "")+(if(contrastEnabled && w>0)"   辨析 $contrast/$w" else "")+"   完成 ${done.count{it.second>=it.first}}/${done.size}\n$recommended"+(estimate?.let{" · 约 $it 分钟"}.orEmpty())
                    else "自由练习 · $status"
                label.setOnClickListener {
                    if(owner==StudyStore.currentOwner(context) && enabled && (action.draftId!=null || action.ids.isNotEmpty() || action.calcCount>0 || action.contrastCount>0 || remainingExam>0)) start(action)
                }
                edit.isEnabled=true
                fun save(base:JSONObject?,payload:JSONObject) {
                    if(owner!=StudyStore.currentOwner(context))return
                    scope.launch {
                        mutex.withLock {
                            val current=withContext(Dispatchers.IO) { PlanState(db.syncState(key) ?: state.serialize()) }
                            try {
                                current.putDraft(base,payload,owner.cloud)
                                withContext(Dispatchers.IO) {db.setSyncState(key,current.serialize())}
                            } catch(e:Exception) {
                                Toast.makeText(context,"保存失败，旧版本已保留：${e.message.orEmpty()}",Toast.LENGTH_LONG).show()
                            }
                        }
                        refresh()
                    }
                }
                val remote=state.remote
                edit.text=when{
                    StudyRestoreGuard.blocked(db,owner)->"恢复核对"
                    remote!=null -> "处理冲突"
                    state.issue.isNotBlank()->"修改待处理"
                    state.pending!=null->"重试同步"
                    else->"设置计划"
                }
                edit.setOnClickListener {
                    if(owner!=StudyStore.currentOwner(context)){refresh();return@setOnClickListener}
                    if(StudyRestoreGuard.blocked(db,owner)){StudyRecoveryDialog.open(context,scope){refresh()};return@setOnClickListener}
                    if(remote!=null){
                        val localDraft=state.draft?.getJSONObject("payload") ?: JSONObject()
                        val remoteData=remote.getJSONObject("payload")
                        val original=state.versions().firstOrNull { it.optInt("rev")==state.draft?.optInt("rev") }?.optJSONObject("payload")
                        fun describe(p:JSONObject?) = if(p==null)"新计划" else p.optString("examName")+" · "+p.optJSONObject("weekdayTargets")?.let{"工作日 ${it.optInt("exam")}/${it.optInt("redo")}"}+" · "+p.optString("zoneId")
                        AlertDialog.Builder(context).setTitle("其他设备已修改计划")
                            .setMessage("原版本：${describe(original)}\n本机：${describe(localDraft)}\n服务器：${describe(remoteData)}")
                            .setPositiveButton("保留本机"){_,_->
                                confirmFuture(state,today,localDraft){save(remote,it)}
                            }
                            .setNegativeButton("采用云端"){_,_->
                                scope.launch {
                                    mutex.withLock {
                                        val current=withContext(Dispatchers.IO) { PlanState(db.syncState(key) ?: state.serialize()) }
                                        if(current.pending==state.pending) { current.adoptRemote(); withContext(Dispatchers.IO){ db.setSyncState(key,current.serialize()) } }
                                    }
                                    refresh()
                                }
                            }.setNeutralButton("取消",null).show()
                    } else if(state.pending!=null && state.issue.isBlank()) refresh()
                    else {
                        val editable=state.draft?.optJSONObject("payload") ?: data
                        showEditor(JSONObject(editable.toString()),calcEnabled,contrastEnabled){ payload->
                            payload.put("schemaVersion",1).put("effectiveDay",today.toString())
                            confirmFuture(state,today,payload){save(state.latest?:plan,it)}
                        }
                    }
                }
            }
        }
    }

    private fun confirmFuture(state:PlanState,today:LocalDate,payload:JSONObject,save:(JSONObject)->Unit) {
        val future=state.future ?: state.versions().filter { it.getJSONObject("payload").optString("effectiveDay")>today.toString() }.minByOrNull { it.getJSONObject("payload").getString("effectiveDay") }
        if(future==null){save(payload);return}
        AlertDialog.Builder(context).setTitle("已存在未来计划")
            .setMessage("未来版本将于 ${future.getJSONObject("payload").optString("effectiveDay")} 生效。是否同时修改未来版本？")
            .setPositiveButton("同时修改"){_,_->save(payload.put("futurePolicy","replace"))}
            .setNegativeButton("保留未来设置"){_,_->save(payload.put("futurePolicy","preserve"))}
            .setNeutralButton("取消",null).show()
    }

    private fun showEditor(data:JSONObject,calcEnabled:Boolean,contrastEnabled:Boolean,save:(JSONObject)->Unit){
        val form=LinearLayout(context).apply{orientation=VERTICAL;val p=(16*resources.displayMetrics.density).toInt();setPadding(p,0,p,0)}
        val toggle=CheckBox(context).apply{text="启用计划";isChecked=data.optBoolean("enabled",true)}
        form.addView(toggle)
        fun field(title:String,value:String)=EditText(context).apply{
            hint=title
            setText(value)
            form.addView(this)
        }
        val name=field("考试名称",data.optString("examName"))
        val zoneInput=field("计划时区（原时区次日零点切换）",data.optString("zoneId",ZoneId.systemDefault().id))
        val examDate=field("考试日期 YYYY-MM-DD",data.optString("examDate"))
        val rows=listOf("weekdayTargets","weekendTargets").mapIndexed{i,k->
            val row=data.optJSONObject(k)?:JSONObject().put("calc",0).put("contrast",0)
            data.put(k,row)
            form.addView(TextView(context).apply{text=if(i==0)"工作日 · 刷题 / 重练" else "周末 · 刷题 / 重练"})
            (listOf("exam","redo")+(if(calcEnabled)listOf("calc") else emptyList())+(if(contrastEnabled)listOf("contrast") else emptyList())).map{task->
                val input=field(when(task){"exam"->"刷题";"redo"->"重练";"contrast"->"辨析";else->"速算"},row.optInt(task,when(task){"exam"->10;"redo"->2;else->0}).toString())
                input.inputType=2
                Triple(row,task,input)
            }
        }.flatten()
        val dialog=AlertDialog.Builder(context).setTitle("今日计划").setView(ScrollView(context).apply{addView(form)})
            .setNegativeButton("取消",null).setPositiveButton("保存",null).show()
        editing=true
        dialog.setOnDismissListener { editing=false }
        dialog.getButton(-1).setOnClickListener {
            val date=examDate.text.toString()
            if(date.isNotEmpty() && runCatching{LocalDate.parse(date).toString()==date}.getOrDefault(false).not()){
                examDate.error="请输入有效日期";return@setOnClickListener
            }
            for((row,k,input) in rows){
                val n=input.text.toString().toIntOrNull()
                if(n==null||n !in 0..9999){input.error="请输入 0–9999";return@setOnClickListener}
                row.put(k,n)
            }
            val zoneId=zoneInput.text.toString().trim()
            if(zoneId !in ZoneId.getAvailableZoneIds()){zoneInput.error="请输入有效时区，如 Asia/Shanghai";return@setOnClickListener}
            dialog.dismiss()
            save(data.put("zoneId",zoneId).put("enabled",toggle.isChecked).put("examName",name.text.toString()).put("examDate",date))
        }
    }

    companion object {private val mutex=Mutex()}
}
