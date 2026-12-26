package com.lytree.qbank.ui.exam

import android.app.AlertDialog
import android.content.Context
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import com.lytree.qbank.engine.*

/** Validate section ranges *after* the selected questions have been frozen in actual displayed order. */
internal object PaceSetupDialog {
    fun show(context:Context,questionGids:List<String>,templates:List<PaceExamTemplate>,budget:Int?,done:(PaceExamConfig?)->Unit) {
        val names=(templates.map { it.name }+"本次自定义").toTypedArray()
        AlertDialog.Builder(context).setTitle("模块控时 · ${questionGids.size} 题")
            .setItems(names){_,index->configure(context,questionGids,templates.getOrNull(index),budget,done)}
            .setNegativeButton("普通考试"){_,_->done(null)}.setOnCancelListener{done(null)}.show()
    }

    private fun configure(context:Context,gids:List<String>,template:PaceExamTemplate?,budget:Int?,done:(PaceExamConfig?)->Unit) {
        val form=LinearLayout(context).apply{orientation=LinearLayout.VERTICAL;val p=(16*resources.displayMetrics.density).toInt();setPadding(p,p,p,p)}
        val help=TextView(context).apply{text="按本次实际题序依次分配题量。模块合计必须覆盖 ${gids.size} 题，配时不能超过整卷时限。"}
        form.addView(help)
        val fields=template?.sections?.mapIndexed{i,s->
            TextView(context).also{it.text="${s.name} · ${s.budgetSec} 秒";form.addView(it)}
            EditText(context).apply{inputType=2;hint="题量";setText(if(i<template.sections.lastIndex)(gids.size/template.sections.size).toString() else (gids.size-gids.size/template.sections.size*i).toString());form.addView(this)}
        }
        val custom=if(template==null)EditText(context).apply{
            hint="每行：模块名称,题数,预算秒数"
            setText("全卷,${gids.size},${budget?:gids.size*60}")
            minLines=3;form.addView(this)
        }else null
        val warning=if(template==null)EditText(context).apply{inputType=2;hint="提醒阈值（秒）";setText("60");form.addView(this)}else null
        val dialog=AlertDialog.Builder(context).setTitle("确认模块题号范围")
            .setView(android.widget.ScrollView(context).apply{addView(form)})
            .setPositiveButton("开始控时",null).setNegativeButton("普通考试"){_,_->done(null)}
            .setOnCancelListener{done(null)}.show()
        dialog.getButton(android.content.DialogInterface.BUTTON_POSITIVE).setOnClickListener {
            val config=runCatching {
                val parts=if(template!=null)template.sections.zip(fields!!.map{it.text.toString().toInt()})
                else custom!!.text.toString().lines().filter{it.isNotBlank()}.mapIndexed{i,line->
                    val v=line.split(',','，').map{it.trim()};require(v.size==3)
                    PaceExamSection("module-${i+1}",v[0],v[2].toInt()) to v[1].toInt()
                }
                require(parts.all{it.second>0} && parts.sumOf{it.second}==gids.size)
                val selected=template?:PaceExamTemplate("本次自定义",warning!!.text.toString().toInt(),parts.map{it.first})
                var pos=0
                val map=parts.flatMap{(section,count)->List(count){PaceExamQuestion(pos,gids[pos++],section.key)}}
                PaceExamConfig(selected,map,budget)
            }.getOrNull()
            if(config==null){help.text="模块题数或预算无效，请核对各范围、总题量及整卷时限。";return@setOnClickListener}
            dialog.dismiss();done(config)
        }
    }
}
