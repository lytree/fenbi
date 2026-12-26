package com.lytree.qbank.ui.study

import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.widget.*
import androidx.core.content.FileProvider
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.*
import kotlinx.coroutines.*

/** Explicit inspect -> durable protective backup -> confirm -> cancelable isolated pull. */
internal object StudyRecoveryDialog {
    fun open(context:Context,scope:CoroutineScope,onChanged:()->Unit) {
        val owner=StudyStore.currentOwner(context)
        if(!owner.cloud)return
        fun current()=StudyStore.currentOwner(context)==owner
        val db=QBankDb.get(context)
        val box=LinearLayout(context).apply{
            orientation=LinearLayout.VERTICAL
            val p=(16*resources.displayMetrics.density).toInt();setPadding(p,0,p,p)
        }
        val text=TextView(context).apply{text=StudyRestoreGuard.MESSAGE}
        val inspect=Button(context).apply{this.text="核对中心代际与游标";isAllCaps=false}
        val backupButton=Button(context).apply{this.text="生成保护备份";isEnabled=false;isAllCaps=false}
        val share=Button(context).apply{this.text="导出保护备份";isEnabled=false;isAllCaps=false}
        val receipt=Button(context).apply{this.text="只读核对待发回执";isEnabled=false;isAllCaps=false}
        val recover=Button(context).apply{this.text="确认安全重拉";isEnabled=false;isAllCaps=false}
        box.addView(text);listOf(inspect,backupButton,share,receipt,recover).forEach{box.addView(it)}
        val dialog=AlertDialog.Builder(context).setTitle("学习同步恢复核对")
            .setView(ScrollView(context).apply{addView(box)})
            .setNegativeButton("关闭",null).create()
        var pending:Job?=null
        var checked:StudyControlledRecovery.Check?=null
        var backupState:StudyControlledRecovery.Backup?=null
        fun update(){
            val active=current()&&dialog.isShowing&&StudyRestoreGuard.blocked(db,owner)
            inspect.isEnabled=active&&pending?.isActive!=true
            backupButton.isEnabled=active&&pending?.isActive!=true
            share.isEnabled=active&&backupState?.file?.isFile==true&&pending?.isActive!=true
            receipt.isEnabled=active&&checked?.blockers?.isNotEmpty()==true&&pending?.isActive!=true
            recover.isEnabled=active&&checked?.blockers?.isEmpty()==true&&backupState?.center==checked?.center&&backupState!=null&&pending?.isActive!=true
        }
        fun launch(action:suspend ()->Unit){
            if(!current()||pending?.isActive==true)return
            pending=scope.launch {
                try{action()}
                catch(e:CancellationException){throw e}
                catch(e:Exception){if(current()&&dialog.isShowing)text.text="安全恢复未完成，原镜像/待发保留且仍暂停：${e.message.orEmpty().take(160)}"}
                finally{pending=null;update()}
            }
            update()
        }
        inspect.setOnClickListener{
            checked=null;backupState=null
            launch{
                backupState=runCatching{StudyControlledRecovery.previousBackup(context)}.getOrNull()
                val c=StudyControlledRecovery.inspect(context)
                if(!current()||!dialog.isShowing)return@launch
                checked=c
                text.text="本机代际：${c.previous?:"未记录"}\n中心代际：${c.center.generation}\n"+
                    c.local.entries.joinToString("\n"){(entity,local)->"$entity：$local → ${c.center.heads.getValue(entity)}"}+
                    if(c.blockers.isEmpty())"\n没有旧待发或未确认冲突。先生成保护备份，再确认重拉。"
                    else "\n存在待处理：\n"+c.blockers.joinToString("\n")+"\n只读核对回执不会删除或发送任何历史批次。"
                if(backupState!=null)text.append("\n已找到上次保护备份，可导出；如需重拉请重新备份确认。")
            }
        }
        backupButton.setOnClickListener{
            val c=checked
            launch{
                val b=StudyControlledRecovery.backup(context,c)
                if(!current()||!dialog.isShowing)return@launch
                backupState=b
                text.append("\n保护备份已写入并校验。可以导出至你选择的位置。")
            }
        }
        share.setOnClickListener{
            val b=backupState?:return@setOnClickListener
            if(!current())return@setOnClickListener
            val uri=FileProvider.getUriForFile(context,"${context.packageName}.fileprovider",b.file)
            val intent=Intent(Intent.ACTION_SEND).apply{type="application/json";putExtra(Intent.EXTRA_STREAM,uri);addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)}
            context.startActivity(Intent.createChooser(intent,"导出学习保护备份"))
        }
        receipt.setOnClickListener{
            val c=checked?:return@setOnClickListener
            launch{
                val rows=StudyControlledRecovery.receipts(context,c)
                if(!current()||!dialog.isShowing)return@launch
                text.append("\n回执（只读，保留旧批次）：\n"+if(rows.isEmpty())"无已分配的固定批次键；旧待发仍然保留。"
                    else rows.joinToString("\n"){r->"${r.entity} · ${r.key.take(12)} · ${r.status}"})
            }
        }
        recover.setOnClickListener{
            val b=backupState?:return@setOnClickListener
            if(!current()||checked?.blockers?.isNotEmpty()!=false)return@setOnClickListener
            AlertDialog.Builder(context).setTitle("从中心安全重拉学习记录？")
                .setMessage("已生成经校验的本机保护备份。将从零暂存五类学习流；全部验证通过后才切换已确认镜像与学习游标。普通作答、普通同步游标和本机草稿不会被替换。若中途失败或发现旧待发，仍暂停。")
                .setNegativeButton("取消",null).setPositiveButton("确认重拉"){_,_->
                    launch{
                        text.text="正在暂存；关闭本窗口可以取消。"
                        StudyControlledRecovery.recover(context,b,true){message->
                            scope.launch{if(current()&&dialog.isShowing)text.text="正在安全重拉：$message"}
                        }
                        if(current()&&dialog.isShowing){
                            dialog.dismiss()
                            Toast.makeText(context,"学习镜像已安全切换，保护备份保留",Toast.LENGTH_LONG).show()
                            StudySyncCoordinator.request(context);onChanged()
                        }
                    }
                }.show()
        }
        dialog.setOnDismissListener{pending?.cancel();pending=null}
        dialog.show();update()
        inspect.performClick()
    }
}