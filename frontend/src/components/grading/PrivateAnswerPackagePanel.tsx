import './grading-evidence.css'
import {defineComponent,h,onMounted,onBeforeUnmount,ref,shallowRef,watch} from 'vue'
import {loadServerSession} from '../../shared/api/server-api'
import {privatePackageStatus,previewPrivatePackage,restorePrivatePackage,exportPrivatePackage,samePrivatePackageSession,type PrivatePackageStatus,type PreparedPrivatePackage} from '../../features/learning/private-answer-package'
import {confirmGradingAction} from '../../features/editor/grading-confirmation'
/** Narrow per-answer, opt-in ZIP exchange. Never routes through ordinary learning backup or public media. */
export default defineComponent({name:'PrivateAnswerPackagePanel',props:{recordGid:{type:String,required:true},questionGid:{type:String,required:true},hasFrozenPages:Boolean,onRestored:Function},setup(p){
 const fileControl=ref<HTMLInputElement|null>(null);const cap=ref<PrivatePackageStatus|null>(null),selected=shallowRef<File|null>(null),prepared=shallowRef<PreparedPrivatePackage|null>(null),busy=ref(false),error=ref(''),status=ref('');let generation=0,alive=true
 const current=(id:number,r:string,q:string)=>alive&&id===generation&&p.recordGid===r&&p.questionGid===q
 const clear=()=>{generation++;if(fileControl.value)fileControl.value.value='' ;selected.value=null;prepared.value=null;error.value=status.value='';busy.value=false;cap.value=null}
 const probe=async()=>{const s=loadServerSession(),id=generation;if(!s)return;try{const value=await privatePackageStatus(s);if(alive&&id===generation)cap.value=value}catch{/* Old hosts and disabled feature: omit entry. */}}
 onMounted(()=>void probe());onBeforeUnmount(()=>{alive=false;clear()});watch(()=>[p.recordGid,p.questionGid],()=>{clear();void probe()})
 const operation=async(op:'preview'|'restore'|'export')=>{
  const s=loadServerSession(),c=cap.value,id=generation,r=p.recordGid,q=p.questionGid;if(!s||!c||busy.value)return;busy.value=true;error.value=status.value=''
  try{
   if(op==='preview'){if(!selected.value)return;prepared.value=null;const value=await previewPrivatePackage(s,r,q,selected.value,c);if(current(id,r,q))prepared.value=value;return}
   if(op==='restore'){
    const value=prepared.value;if(!value||value.preview.restorablePages<1||selected.value!==value.file)return
    const ok=await confirmGradingAction(`仅恢复 ${value.preview.restorablePages} 页缺失的已冻结原稿。现有 ${value.preview.existingPages} 页不覆盖，作答与成绩不会修改。\nSHA256：${value.sha}`,'确认恢复私有原稿','确认恢复')
    if(!ok||!current(id,r,q)||!samePrivatePackageSession(s)||prepared.value!==value)return
    prepared.value=null // Unknown result must use a new preview, never auto replay.
    const result=await restorePrivatePackage(value,r,q);if(!current(id,r,q))return
    status.value=`恢复回执已确认：${result.restorablePages} 页；请重新核对原稿清单。`;selected.value=null;if(fileControl.value)fileControl.value.value='';p.onRestored?.();return
   }
   if(!p.hasFrozenPages)return
   if(!await confirmGradingAction('导出的 ZIP 含私有答卷原图，不是普通题库备份。仅保存至你信任的本地位置；文件未加密。','导出专用原稿包','导出 ZIP')||!current(id,r,q)||!samePrivatePackageSession(s))return
   const blob=await exportPrivatePackage(s,r,q,c);if(!current(id,r,q))return
   const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='fenbi-private-answer-pages-v1.zip';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);status.value='已校验 SHA256 并开始下载'
  }catch(e){if(current(id,r,q))error.value=e instanceof Error?e.message:'原稿包操作未确认，请重新预检'}finally{if(current(id,r,q))busy.value=false}
 }
 const choose=(e:Event)=>{const input=e.target as HTMLInputElement;selected.value=input.files?.[0]??null;prepared.value=null;status.value=error.value=''}
 return()=>{const c=cap.value;if(!c)return null;const v=prepared.value;const button=(text:string,onClick:()=>void,disabled=false,extra='ghost sm')=>h('button',{type:'button',class:extra,disabled,onClick},text)
 return h('details',{class:'ge-private-package'},[h('summary','专用原稿包 · 离线恢复'),h('p','仅限同一账户、本题已有独立冻结承诺的 ZIP。预检不会写入数据，恢复不覆盖非空原稿、不创建记录、不更新分数。'),
 h('div',{class:'ge-actions'},[button('导出原稿 ZIP',()=>void operation('export'),busy.value||!p.hasFrozenPages),h('label',{class:'ge-file-label'},['选择专用 ZIP',h('input',{ref:fileControl,type:'file',accept:'.zip,application/zip','aria-label':'选择专用原稿 ZIP',disabled:busy.value,onChange:choose})]),button('预检',()=>void operation('preview'),busy.value||!selected.value),button('取消选择',()=>{selected.value=null;prepared.value=null;if(fileControl.value)fileControl.value.value='';error.value=status.value=''},busy.value||!selected.value)]),
 selected.value?h('p',{class:'ge-file-name'},selected.value.name):null,v?h('div',{class:'ge-package-result'},[h('b','SHA256 已核对'),h('code',{class:'ge-fingerprint'},v.sha),h('p',`包含 ${v.preview.pageCount} 页；可恢复 ${v.preview.restorablePages} 页；已存在 ${v.preview.existingPages} 页；预计 ${v.preview.expectedPages} 页`),button('恢复缺失页',()=>void operation('restore'),busy.value||!v.preview.restorablePages,'primary sm')]):null,
 busy.value?h('p',{role:'status'},'正在校验或处理原稿包…'):null,status.value?h('p',{role:'status'},status.value):null,error.value?h('p',{role:'alert',class:'ge-error'},error.value):null])}
}})