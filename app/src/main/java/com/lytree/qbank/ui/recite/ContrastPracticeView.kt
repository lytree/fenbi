package com.lytree.qbank.ui.recite

import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.lytree.qbank.R
import com.lytree.qbank.engine.*
import org.json.JSONObject

/**
 * M5 standalone contrast surface. Host must supply a trusted current-space controller and
 * durable owner-partitioned commit callback. No network, database, marks, or account writes here.
 * Learning navigation/capability registration is deliberately deferred to M5 integration.
 */
class ContrastPracticeView(
    context:Context,
    private val controller:ContrastPracticeController,
    private val currentOwner:()->String?,
    private val save:(ContrastCompletion,(ContrastSaveResult)->Unit)->Unit,
    private val history:()->List<ContrastStoredSession> = { emptyList() },
    private val onExit:()->Unit = {},
    private val onSaved:()->Unit = {},
    private val planLimit:Int? = null,
):LinearLayout(context) {
    private val column=LinearLayout(context).apply {
        orientation=VERTICAL; setPadding(dp(14),dp(10),dp(14),dp(16))
    }
    private val footer=LinearLayout(context).apply {
        orientation=VERTICAL; setPadding(dp(14),dp(6),dp(14),dp(10))
    }
    private val status=TextView(context).apply {
        setTextColor(context.getColor(R.color.fb_text_secondary));textSize=14f
    }
    private val finish=Button(context).apply {
        text="完成练习"; isAllCaps=false
        setOnClickListener { commit() }
    }
    private val group=controller.groupSnapshot()
    private var busy=false
    private var active=true
    private var saveGeneration=0L

    init {
        require(planLimit==null||planLimit>=0)
        orientation=VERTICAL
        setBackgroundColor(context.getColor(R.color.fb_page_bg))
        addView(ScrollView(context).apply {
            isFillViewport=true; addView(column, LayoutParams(-1,-2))
        },LayoutParams(-1,0,1f))
        footer.addView(status,LayoutParams(-1,-2))
        footer.addView(finish,LayoutParams(-1,-2))
        addView(footer,LayoutParams(-1,-2))
        overview()
    }

    private fun dp(n:Int)=(n*resources.displayMetrics.density+0.5f).toInt()
    /** Call on account-change and resume before revealing the previously displayed view. */
    fun checkAccount():Boolean=checkOwner()
    private fun checkOwner():Boolean {
        if(controller.matchesOwner(currentOwner()))return true
        active=false
        saveGeneration++
        busy=false
        column.removeAllViews()
        footer.visibility=GONE
        paragraph("学习空间已改变，请退出后重新打开。")
        action("返回",onExit)
        return false
    }
    private fun paragraph(text:String,heading:Boolean=false,parent:LinearLayout=column) {
        if(text.isBlank())return
        parent.addView(TextView(context).apply {
            this.text=text; textSize=if(heading)19f else 16f
            setTextColor(context.getColor(if(heading)R.color.fb_text_title else R.color.fb_text_body))
            setLineSpacing(dp(3).toFloat(),1f)
            setPadding(0,dp(4),0,dp(4))
            if(heading)setTypeface(typeface,Typeface.BOLD)
        },LayoutParams(-1,-2))
    }
    private fun action(label:String,handler:()->Unit):Button = Button(context).apply {
        text=label; isAllCaps=false
        setOnClickListener { if(checkOwner()&&!busy)handler() }
        column.addView(this,LayoutParams(-1,-2).apply { topMargin=dp(4) })
    }
    private fun pair(first:String,second:String,one:()->Unit,two:()->Unit) {
        val row=LinearLayout(context).apply { orientation=HORIZONTAL }
        listOf(first to one,second to two).forEachIndexed { i,(label,callback)->
            row.addView(Button(context).apply {
                text=label;isAllCaps=false
                setOnClickListener { if(checkOwner()&&!busy)callback() }
            }, LayoutParams(0,-2,1f).apply { if(i>0)marginStart=dp(6) })
        }
        column.addView(row,LayoutParams(-1,-2))
    }
    private fun card(block:(LinearLayout)->Unit) {
        val box=LinearLayout(context).apply {
            orientation=VERTICAL;setPadding(dp(12),dp(8),dp(12),dp(8))
            background=GradientDrawable().apply {
                setColor(context.getColor(R.color.fb_card_bg)); cornerRadius=dp(10).toFloat()
                setStroke(dp(1),context.getColor(R.color.fb_border))
            }
        }
        column.addView(box,LayoutParams(-1,-2).apply { topMargin=dp(6);bottomMargin=dp(4) })
        block(box)
    }
    private fun memberView(member:ContrastMember,parent:LinearLayout) {
        paragraph(member.word,true,parent)
        paragraph("释义："+member.meaning,false,parent)
        if(member.comparison.isNotBlank())paragraph("辨析："+member.comparison,false,parent)
        if(member.collocation.isNotBlank())paragraph("搭配："+member.collocation,false,parent)
        member.example?.takeIf { it.isNotBlank() }?.let { paragraph("例句："+it,false,parent) }
    }
    private fun limitReached()=planLimit?.let { controller.summary().planCount>=it }==true
    private fun updateStatus(note:String?=null) {
        val s=controller.summary()
        val score=if(s.choiceAnswered>0)" · 选词 ${s.choiceCorrect}/${s.choiceAnswered}" else ""
        val goal=planLimit?.let { " · 本次计划 ${s.planCount}/$it" }.orEmpty()
        status.text=note ?: "本次 ${s.planCount} 次 · 自评 ${s.selfAssessed} 次"+score+goal
        finish.text=if(controller.isFrozen()&&!controller.isCompleted())"重试保存" else "完成练习"
        finish.isEnabled=active&&!busy&&!controller.isCompleted()&&controller.itemCount()>0
    }

    private var budgetMessage:String?=null
    private fun chooseStart(count:Int,open:(Int)->Unit){
        if(!controller.needsSplit()){open(0);return}
        val input=android.widget.EditText(context).apply{inputType=2;setText("1");hint="起始序号 1–$count"}
        val dlg=android.app.AlertDialog.Builder(context).setTitle("词组较长，请分场练习")
            .setMessage("从指定序号开始，接近单场大小限制时先保存，下一场仍用同一词组版本。").setView(input)
            .setNegativeButton("取消",null).setPositiveButton("开始",null).show()
        dlg.getButton(-1).setOnClickListener{
            val n=input.text.toString().toIntOrNull()
            if(n==null||n !in 1..count){input.error="请输入有效序号";return@setOnClickListener}
            dlg.dismiss();open(n-1)
        }
    }
    private fun budgetStop(){
        budgetMessage="本次已接近 1 MiB 单场上限，请完成保存；下次从未练序号继续。"
        overview()
    }
    private fun overview() {
        if(!checkOwner())return
        controller.browse()
        column.removeAllViews()
        paragraph(group.path.lastOrNull()?:group.library,true)
        paragraph(group.path.joinToString(" / "))
        paragraph("${group.members.size} 个词 · 版本 ${group.contentRev}")
        if(limitReached())paragraph("本次计划目标已达到，请完成保存或返回。")
        if(controller.needsSplit())paragraph("本组完整练习约 ${controller.estimatedGroupBytes()/1024} KiB，超过单场限制，请按序号分场；原版本不变。")
        budgetMessage?.let{paragraph(it)}
        if(!controller.isFrozen()&&!limitReached()) {
            val hasSelf=group.members.any { controller.canAssess(it.wordId) }
            action(if(hasSelf)"遮挡自评" else "遮挡阅读（仅回看）") { chooseStart(group.members.size,::selfPrompt) }
            if(group.choices.isNotEmpty())action("确认选词 · ${group.choices.size} 题") { chooseStart(group.choices.size,::choicePrompt) }
            else paragraph("尚无人工确认的选词题，可对照阅读、自评。")
            action("易混错例") { mistakes() }
        }
        group.members.forEach { m->card { memberView(m,it) } }
        action("返回",onExit)
        updateStatus()
    }

    private fun selfPrompt(index:Int) {
        if(controller.isFrozen()||limitReached())return overview()
        if(index !in group.members.indices)return overview()
        if(!controller.fitsSelf(group.members[index].wordId))return budgetStop()
        val m=controller.beginSelf(group.members[index].wordId)
        column.removeAllViews()
        paragraph("遮挡学习 ${index+1}/${group.members.size}",true)
        card { paragraph(m.word,true,it) }
        action("揭示释义") {
            if(controller.reveal(m.wordId)!=null)selfRevealed(index,m)
        }
        action("换下一词（不计次）") { selfPrompt(index+1) }
        action("返回对照") { overview() }
        updateStatus()
    }
    private fun selfRevealed(index:Int,m:ContrastMember) {
        column.removeAllViews()
        paragraph("遮挡学习 ${index+1}/${group.members.size}",true)
        card { memberView(m,it) }
        if(controller.canAssess(m.wordId)) {
            pair("已掌握","不确定",
                { if(controller.assess(m.wordId,ContrastAssessment.KNOWN))selfResult(index,m,"已记录：已掌握") },
                { if(controller.assess(m.wordId,ContrastAssessment.UNSURE))selfResult(index,m,"已记录：不确定") })
        } else paragraph("当前词仅可回看；缺少已确认内容凭证，不计入训练。")
        action("换下一词（不计次）") { selfPrompt(index+1) }
        action("返回对照") { overview() }
        updateStatus()
    }
    private fun selfResult(index:Int,m:ContrastMember,label:String) {
        column.removeAllViews()
        paragraph(label,true)
        card { memberView(m,it) }
        if(!limitReached())action("下一词") { selfPrompt(index+1) } else paragraph("本次计划目标已达到，请完成保存。")
        action("返回对照") { overview() }
        updateStatus()
    }

    private fun choicePrompt(index:Int) {
        if(controller.isFrozen()||limitReached()||index !in group.choices.indices)return overview()
        if(!controller.fitsChoice(group.choices[index].choiceId))return budgetStop()
        val q=controller.beginChoice(group.choices[index].choiceId)?:return overview()
        column.removeAllViews()
        paragraph("确认选词 ${index+1}/${group.choices.size}",true)
        card { paragraph(q.stem,true,it) }
        q.options.forEach { option ->
            action(option.text) { if(controller.choose(q.choiceId,option.wordId))choiceResult(index,q,option.wordId) }
        }
        action("跳过（不计完成）") { if(controller.choose(q.choiceId,null))choiceResult(index,q,null) }
        action("返回对照") { overview() }
        updateStatus()
    }
    private fun choiceResult(index:Int,q:ContrastChoice,selected:String?) {
        column.removeAllViews()
        paragraph(when(selected){ null->"已跳过";q.correctId->"回答正确";else->"回答错误" },true)
        card { box->
            paragraph(q.stem,false,box)
            val answer=q.options.single { it.wordId==q.correctId }
            paragraph("正确答案："+answer.text,true,box)
            q.options.firstOrNull { it.wordId==selected }?.let { paragraph("你的答案："+it.text,false,box) }
            paragraph(q.explanation,false,box)
        }
        if(!limitReached())action("下一题") { choicePrompt(index+1) } else paragraph("本次计划目标已达到，请完成保存。")
        action("返回对照") { overview() }
        updateStatus()
    }
    private fun mistakes() {
        controller.browse()
        column.removeAllViews()
        paragraph("易混错例",true)
        val owner=currentOwner()?:return overview()
        val rows=runCatching { ContrastPracticeStatistics.mistakes(owner,listOf(group),history()) }.getOrDefault(emptyList())
            .filter { it.source==group.source&&it.groupGid==group.groupGid }
        if(rows.isEmpty())paragraph("暂无错例")
        rows.forEach { row->
            card { box->
                val snapshot=row.latestSnapshot
                val options=snapshot.optJSONArray("options")
                fun label(id:String):String {
                    if(options==null)return id
                    return (0 until options.length()).mapNotNull { options.optJSONObject(it) }
                        .firstOrNull { it.optString("wordId")==id }?.optString("text")?:id
                }
                paragraph("${label(row.correctId)} → ${label(row.selectedId)} · ${row.occurrences} 次",true,box)
                paragraph("历史版本 ${row.contentRev}",false,box)
                paragraph(snapshot.optString("stem"),false,box)
                paragraph(snapshot.optString("explanation"),false,box)
                if(!row.canPractice)paragraph("当前成员已变更或题目未确认，仅回看历史。",false,box)
            }
            if(row.canPractice&&!controller.isFrozen()&&!limitReached()) {
                val idx=group.choices.indexOfFirst { q->q.correctId==row.correctId&&q.options.any { it.wordId==row.selectedId } }
                if(idx>=0)action("按当前版本重练") { choicePrompt(idx) }
            }
        }
        action("返回对照") { overview() }
        updateStatus()
    }

    private fun commit() {
        if(!checkOwner()||busy||controller.isCompleted())return
        val frozen=runCatching { controller.prepareCompletion(currentOwner()) }.getOrNull()
        if(frozen==null) { updateStatus("无可保存的练习记录或内容超出限制");return }
        busy=true
        val generation=++saveGeneration
        column.removeAllViews()
        paragraph("正在保存冻结练习",true)
        updateStatus("未确认保存…")
        try {
            save(frozen) { result ->
                // Persisted result belongs to original owner. Never show old account content to new account.
                post {
                    if(generation!=saveGeneration||!busy)return@post
                    controller.acknowledge(frozen,result)
                    busy=false
                    if(!checkOwner())return@post
                    when(result) {
                        ContrastSaveResult.SAVED,ContrastSaveResult.ALREADY_SAVED -> {
                            column.removeAllViews()
                            paragraph("练习已保存",true)
                            action("返回",onExit)
                            updateStatus("已保存")
                            onSaved()
                        }
                        ContrastSaveResult.RETRY -> {
                            column.removeAllViews()
                            paragraph("保存未确认",true)
                            paragraph("已冻结本次练习。重试将使用相同场次与内容。")
                            updateStatus("保存未确认，点击重试")
                        }
                        ContrastSaveResult.CONFLICT -> {
                            column.removeAllViews()
                            paragraph("场次存在冲突",true)
                            paragraph("保留原冻结内容，退出后处理，不覆盖已有历史。")
                            action("返回",onExit)
                            updateStatus("场次冲突，未覆盖")
                            finish.isEnabled=false
                        }
                    }
                }
            }
        } catch(_:Exception) {
            busy=false
            paragraph("保存未确认，可重试原场次")
            updateStatus("保存未确认")
        }
    }

    override fun onWindowVisibilityChanged(visibility:Int) {
        super.onWindowVisibilityChanged(visibility)
        if(visibility!=View.VISIBLE)controller.markTimingUnknown()
    }
    override fun onDetachedFromWindow() {
        controller.markTimingUnknown()
        super.onDetachedFromWindow()
    }
}
