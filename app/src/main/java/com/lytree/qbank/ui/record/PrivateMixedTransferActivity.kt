package com.lytree.qbank.ui.record

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.View
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.R
import com.lytree.qbank.data.ai.PrivateMixedTransferClient
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.databinding.ActivityPrivateMixedTransferBinding
import com.lytree.qbank.ui.widget.FbDialog
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Versioned v3/v4 whole-record workflow, no background sending and no local plaintext cache. */
class PrivateMixedTransferActivity:AppCompatActivity(){
    companion object {
        private const val RECORD="record_gid"
        private const val MIXED="mixed_transfer"
        fun enabled(context:Context,mixed:Boolean=true)=context.resources.getBoolean(if(mixed)R.bool.private_mixed_transfer_native_enabled else R.bool.private_subjective_transfer_native_enabled)
        suspend fun available(context:Context,source:Boolean,mixed:Boolean=true):Boolean {
            if(!enabled(context,mixed))return false
            val session=CloudSync.load(context)?:return false
            return runCatching{val c=PrivateMixedTransferClient(context,mixed).status(session)
                c!=null&&(!source||c.nativeSource)}.getOrDefault(false)
        }
        fun intent(context:Context,record:String?=null,mixed:Boolean=true)=Intent(context,PrivateMixedTransferActivity::class.java).apply{
            putExtra(MIXED,mixed)
            if(record!=null)putExtra(RECORD,record)
        }
    }
    private lateinit var b:ActivityPrivateMixedTransferBinding
    private lateinit var client:PrivateMixedTransferClient
    private var session:CloudSync.Session?=null
    private var gid:String?=null
    private var mixed=true
    private val kind get()=if(mixed)"混合卷" else "纯主观卷"
    private val archiveName get()=if(mixed)"fenbi-private-mixed-record-transfer-v4" else "fenbi-private-record-transfer-v3"
    private var capability:PrivateMixedTransferClient.Capability?=null
    private var source:PrivateMixedTransferClient.Source?=null
    private var prepared:PrivateMixedTransferClient.Prepared?=null
    private var outgoing:ByteArray?=null
    private var busy=false
    private val picker=registerForActivityResult(ActivityResultContracts.OpenDocument()){uri->
        if(uri!=null){
            val s=session;val cap=capability
            prepared=null
            if(s!=null&&cap!=null)run("正在核验签名和目标依赖…"){
                val read=Intent.FLAG_GRANT_READ_URI_PERMISSION;val persisted=runCatching{contentResolver.takePersistableUriPermission(uri,read);true}.getOrDefault(false)
                val bytes=try{withContext(Dispatchers.IO){contentResolver.openInputStream(uri)?.use{PrivateMixedTransferClient.bounded(it,cap.limit)}?:error("无法读取所选文件")}}finally{if(persisted)runCatching{contentResolver.releasePersistableUriPermission(uri,read)}}
                require(active());prepared=client.preview(s,cap,bytes)
                val p=prepared!!.result
                if(p.already)"精确相同记录已在目标中心，无需再导入" else "预检成功；尚未导入，请核对完整承诺"
            }
        }
    }
    private val saver=registerForActivityResult(ActivityResultContracts.StartActivityForResult()){result->
        val bytes=outgoing
        val data=result.data
        val uri=data?.data
        if(result.resultCode==RESULT_OK&&uri!=null&&bytes!=null&&active())run("正在保存已核对的签名包…"){
            val write=Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            val persisted=if((data?.flags?:0) and write!=0)runCatching{contentResolver.takePersistableUriPermission(uri,write);true}.getOrDefault(false) else false
            try{
                withContext(Dispatchers.IO){
                    require(active()){ "账号已变化" }
                    contentResolver.openOutputStream(uri,"w")?.use{it.write(bytes);it.flush()}?:error("无法保存")
                }
                require(active());outgoing=null;"签名包已保存。仅在可信中心交换，文件未加密"
            }finally{
                if(persisted)runCatching{contentResolver.releasePersistableUriPermission(uri,write)}
            }
        }else render()
    }
    override fun onCreate(savedInstanceState:Bundle?){
        super.onCreate(savedInstanceState)
        mixed=intent.getBooleanExtra(MIXED,true)
        if(!enabled(this,mixed)){finish();return}
        b=ActivityPrivateMixedTransferBinding.inflate(layoutInflater);setContentView(b.root)
        client=PrivateMixedTransferClient(this,mixed);session=CloudSync.load(this)
        gid=intent.getStringExtra(RECORD)
        b.titleBar.setTitle(kind+(if(gid==null)"签名导入" else "签名导出"));b.export.text="导出完整"+kind+" ZIP";b.pick.text="选择完整"+kind+" ZIP";b.titleBar.showBack(true)
        b.refresh.setOnClickListener{refresh()}
        b.pick.setOnClickListener{if(active()&&!busy){prepared=null;render();picker.launch(arrayOf("application/zip","application/x-zip-compressed","application/octet-stream"))}}
        b.cancel.setOnClickListener{prepared=null;b.status.text="已取消，未导入";render()}
        b.commit.setOnClickListener{confirmImport()}
        b.grade.setOnClickListener{confirmGrade()}
        b.export.setOnClickListener{confirmExport()}
        b.saveDownload.setOnClickListener{confirmDownloads()}
        b.discardExport.setOnClickListener{outgoing=null;b.status.text="已取消保存，内存签名包已放弃";render()}
        refresh()
    }
    override fun onResume(){super.onResume();if(::b.isInitialized)render()}
    private fun active()=session!=null&&CloudSync.load(this)==session&&!session?.accountId.isNullOrBlank()
    private fun clear(){capability=null;source=null;prepared=null;outgoing=null}
    private fun run(label:String,action:suspend()->String){
        if(busy||!active())return
        busy=true;b.status.text=label;render()
        lifecycleScope.launch{
            try{val message=action();if(active())b.status.text=message}
            catch(e:CancellationException){throw e}
            catch(e:Exception){prepared=null;if(!active())outgoing=null;b.status.text=(e.message?:"中心操作未确认")+"；请重新核对，不自动重发"}
            finally{busy=false;render()}
        }
    }
    private fun refresh(){
        if(!active()){clear();render();return}
        run("正在读取中心能力…"){
            clear()
            val s=session?:error("请登录中心")
            capability=client.status(s)?:error("中心尚未开放"+kind+"签名交换")
            if(gid!=null){
                require(capability!!.nativeSource){"中心尚未开放Android权威记录签出"}
                source=client.source(s,gid!!)
            }
            "中心能力已核对；本机单包上限16MiB，整包只在内存中保留"
        }
    }
    private fun render(){
        if(!::b.isInitialized)return
        if(!active()){clear();b.status.text="原账号未确认，签名操作已关闭"}
        val c=capability;val r=source;val p=prepared?.result
        b.exportPanel.visibility=if(c!=null&&c.nativeSource&&gid!=null)View.VISIBLE else View.GONE
        b.importPanel.visibility=if(c!=null&&gid==null)View.VISIBLE else View.GONE
        b.description.text=when{
            !active()->"请使用原登录账号重新进入。"
            p!=null->p.description()+"\n"+(if(p.already)"相同记录已存在" else "导入前核对源、目标账号和摘要；不覆盖，不授信，不重新评分")
            r!=null->"整卷记录："+r.gid+"\n共 "+r.questionCount+" 题，成绩 "+r.score+"/"+r.full+"\n"+(r.problem?:"目标须已存在完全相同的试卷，管理员配置可信源与明确账号映射。导出文件未加密。")
            gid==null->(if(mixed)"仅支持普通不限时混合纸质答卷。必须有主观完整原稿、客观题无原稿、权威历史与正式成绩。" else "仅支持普通不限时纯主观纸质答卷，必须有完整原稿及权威历史。")+ "签名包未加密；目标必须已有完全相同的试卷。"
            else->"未取得权威记录。请重新核对中心。"
        }
        b.refresh.isEnabled=active()&&!busy
        b.pick.isEnabled=!busy&&c!=null&&active();b.cancel.isEnabled=!busy&&p!=null
        b.commit.visibility=if(p!=null&&!p.already)View.VISIBLE else View.GONE
        b.commit.isEnabled=!busy&&p!=null&&!p.already&&p.expiry>System.currentTimeMillis()&&active()
        b.grade.visibility=if(r?.gradeRequired==true)View.VISIBLE else View.GONE
        b.grade.isEnabled=!busy&&active()&&r?.gradeRequired==true
        b.export.isEnabled=!busy&&active()&&r!=null&&r.problem==null&&outgoing==null
        b.saveDownload.visibility=if(outgoing!=null&&android.os.Build.VERSION.SDK_INT>=29)View.VISIBLE else View.GONE
        b.discardExport.visibility=if(outgoing!=null)View.VISIBLE else View.GONE
        b.saveDownload.isEnabled=!busy&&active()&&outgoing!=null;b.discardExport.isEnabled=!busy&&active()
    }
    private fun confirmGrade(){
        val r=source?:return;val s=session?:return;val c=capability?:return
        if(!r.gradeRequired||busy)return
        FbDialog.confirm(this,"仅按冻结题面执行当前整卷中心确定性正式判分，不调用AI；已确认人工分保持不变，未确认主观题待评。记录 "+r.gid+"，当前成绩 "+r.score+"/"+r.full,title="中心正式判分",okText="确认正式判分",onOk={
            if(source==r&&active())run("中心正式判分…"){client.grade(s,r,c);source=client.source(s,r.gid);"中心判分已确认，请核对成绩"}
        })
    }
    private fun confirmExport(){
        val r=source?:return;val s=session?:return;val c=capability?:return
        val center=b.targetCenter.text.toString().trim();val account=b.targetAccount.text.toString().trim()
        if(r.problem!=null||busy)return
        if(!PrivateMixedTransferClient.identity(center)||!PrivateMixedTransferClient.identity(account)){b.status.text="请输入明确的目标中心和账号ID";return}
        FbDialog.confirm(this,"导出整卷 "+r.gid+"，"+r.questionCount+"题，成绩 "+r.score+"/"+r.full+"\n目标 "+center+" / "+account+"\n文件包含完整冻结原稿及成绩，未加密；仅在可信中心交换，不重新评分。",title="导出完整"+kind,okText="确认签出",onOk={
            if(active()&&source==r)run("正在核验整包SHA256…"){outgoing=client.export(s,r,c,center,account);require(active())
                saver.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).apply{type="application/zip";addCategory(Intent.CATEGORY_OPENABLE);putExtra(Intent.EXTRA_TITLE,archiveName+".zip");addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)});"SHA256已由中心回执核验；请选择系统保存位置"}
        })
    }
    private fun confirmDownloads(){
        val bytes=outgoing?:return
        if(busy||!active()||android.os.Build.VERSION.SDK_INT<29)return
        FbDialog.confirm(this,"系统文件提供者可能未授予写权限。将已核验的同一签名包保存至本机下载目录/Fenbi；文件未加密，仅在可信中心交换。不需要额外存储权限。",title="保存已核验签名包",okText="确认保存到下载",onOk={
            if(outgoing===bytes&&active())run("正在保存已核验签名包…"){
                val name=archiveName+"-"+System.currentTimeMillis()+".zip"
                withContext(Dispatchers.IO){
                    require(active())
                    val resolver=contentResolver
                    val values=android.content.ContentValues().apply{
                        put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME,name)
                        put(android.provider.MediaStore.MediaColumns.MIME_TYPE,"application/zip")
                        put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH,android.os.Environment.DIRECTORY_DOWNLOADS+"/Fenbi")
                        put(android.provider.MediaStore.MediaColumns.IS_PENDING,1)
                    }
                    val uri=resolver.insert(android.provider.MediaStore.Downloads.getContentUri(android.provider.MediaStore.VOLUME_EXTERNAL_PRIMARY),values)
                        ?:error("系统下载目录无法创建文件")
                    try{
                        require(active())
                        resolver.openOutputStream(uri,"w")?.use{it.write(bytes);it.flush()}?:error("系统下载目录无法写入文件")
                        require(active())
                        val done=android.content.ContentValues().apply{put(android.provider.MediaStore.MediaColumns.IS_PENDING,0)}
                        require(resolver.update(uri,done,null,null)==1){"无法完成下载文件"}
                    }catch(e:Exception){runCatching{resolver.delete(uri,null,null)};throw e}
                }
                require(active());outgoing=null
                "签名包已保存到下载/Fenbi："+name
            }
        })
    }
    private fun confirmImport(){
        val p=prepared?:return
        if(p.result.already||!active()||busy)return
        FbDialog.confirm(this,p.result.description()+"\n确认后仅导入一份完整历史记录；不覆盖、不导入题库或重新评分。",title="导入完整"+kind,okText="确认导入完整记录",onOk={
            if(prepared===p&&active())run("等待目标中心确认…"){prepared=null
                val result=client.import(p);setResult(RESULT_OK)
                "整份记录已确认："+result.record+"，"+result.score+"/"+result.full+"。可通过正常中心同步查看"
            }
        })
    }
    override fun onDestroy(){clear();super.onDestroy()}
}