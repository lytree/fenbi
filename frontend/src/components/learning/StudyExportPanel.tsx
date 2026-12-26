import './study-export-panel.scss'
import {defineComponent,ref,onMounted,onBeforeUnmount,computed,watch,type PropType} from 'vue'
import {loadServerSession} from '../../shared/api/server-api'
import {activeStudyRequest,studyOwner} from '../../features/learning/study-space'
import {StudyExportClient,makeStudyExportRequest,makeStudyFoldRequest,type StudyExportRef,type StudyFoldRef,type StudyPaperTemplate,type StudyExportJob,type StudyExportPreflight,type StudyExportRequest} from '../../features/learning/study-export-client'

const labels:Record<string,string>={queued:'排队中',rendering:'排版中',ready:'已生成',failed:'生成失败',cancelled:'已取消',expired:'已过期'}
const errors:Record<string,string>={REFERENCE_UNAVAILABLE:'记录不可用或无权限',SNAPSHOT_UNAVAILABLE:'缺少历史快照',REVISION_CHANGED:'历史版本已变化',MEDIA_UNAVAILABLE:'历史媒体缺失或不一致',RENDER_PROJECTION_INVALID:'题型暂不支持安全排版'}

export default defineComponent({
 name:'StudyExportPanel',
 props:{enabled:Boolean,refs:{type:Array as PropType<StudyExportRef[]>,default:()=>[]},foldRefs:{type:Array as PropType<StudyFoldRef[]>},resumeJobId:String},
 emits:['job','close'],
 setup(props,{emit}){
  const session=loadServerSession(),owner=session?studyOwner(session):''
  const client=session?.accountId?new StudyExportClient(session):null
  const template=ref<StudyPaperTemplate>('redo-paper'),pre=ref<StudyExportPreflight>(),fixed=ref<StudyExportRequest>(),job=ref<StudyExportJob>()
  const busy=ref(false),note=ref(''),page=ref(1),preview=ref(''),previewError=ref(false),pendingRequest=ref(false)
  let disposed=false,timer:number|undefined,previewGeneration=0,readGeneration=0
  const active=()=>!disposed&&!!session&&activeStudyRequest(session,owner)
  const pending=()=>job.value?.status==='queued'||job.value?.status==='rendering'
  const selectable=computed(()=>!job.value&&!pendingRequest.value)
  function clearPreview(){previewGeneration++;if(preview.value)URL.revokeObjectURL(preview.value);preview.value=''}
  function errorsText(e:unknown){return e instanceof Error?e.message:String(e)}
  async function showPage(next:number){
    if(!client||!job.value||job.value.status!=='ready')return
    clearPreview();const generation=previewGeneration
    page.value=next;previewError.value=false
    try{const blob=await client.artifact(job.value.jobId,next);if(active()&&generation===previewGeneration)preview.value=URL.createObjectURL(blob)}
    catch(e){if(active()&&generation===previewGeneration){note.value=errorsText(e);previewError.value=true}}
  }
  async function read(id:string){
    if(!client||!active())return
    try{
      const generation=++readGeneration
      const next=await client.read(id)
      if(!active()||generation!==readGeneration)return
      const changed=job.value?.status!==next.status;job.value=next
      if(next.status==='ready'&&changed)await showPage(1)
      if(pending())schedule(id)
    }catch(e){if(active())note.value=errorsText(e)}
  }
  function schedule(id:string){if(timer)clearTimeout(timer);timer=window.setTimeout(()=>void read(id),1250)}
  async function check(){
    if(!client||!active()||busy.value)return
    busy.value=true;note.value='';pre.value=undefined
    try{
      const value=props.foldRefs!==undefined?makeStudyFoldRequest(props.foldRefs):makeStudyExportRequest(template.value,props.refs)
      const result=await client.preflight(value)
      if(active()){fixed.value=value;pre.value=result}
    }catch(e){if(active())note.value=errorsText(e)}
    finally{busy.value=false}
  }
  async function create(){
    if(!client||!active()||busy.value||!fixed.value||!pre.value?.ready)return
    busy.value=true;note.value=''
    pendingRequest.value=true
    try{
      const result=await client.create(fixed.value)
      if(!active())return
      job.value=result;emit('job',result.jobId)
      if(result.status==='ready')await showPage(1)
      else if(pending())schedule(result.jobId)
    }catch(e){if(active()){note.value=errorsText(e)+(client.pending?'；请求尚未确认，请重试原请求':'');if(!client.pending){pre.value=undefined;fixed.value=undefined}}}
    finally{busy.value=false;pendingRequest.value=client.pending}
  }
  async function cancel(){
    if(!client||!job.value||busy.value||!active())return
    busy.value=true;readGeneration++
    try{job.value=await client.cancel(job.value.jobId);if(timer)clearTimeout(timer)}
    catch(e){if(active())note.value=errorsText(e)}
    finally{busy.value=false}
  }
  async function download(){
    if(!client||!job.value||job.value.status!=='ready'||!active()||busy.value)return
    busy.value=true
    try{
      const blob=await client.artifact(job.value.jobId)
      if(!active())return
      const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download='qbank-study-'+job.value.template+'.pdf';link.click()
      const url=link.href;setTimeout(()=>URL.revokeObjectURL(url),60000)
    }catch(e){if(active())note.value=errorsText(e)}
    finally{busy.value=false}
  }
  function reset(){
    if(pending()||pendingRequest.value)return
    if(timer)clearTimeout(timer);clearPreview();job.value=undefined;pre.value=undefined;fixed.value=undefined;note.value='';emit('job',null)
  }
  function beforeUnload(event:BeforeUnloadEvent){if(pendingRequest.value){event.preventDefault();event.returnValue=''}}
  function close(){if(pendingRequest.value){note.value='作业创建尚未确认，请先重试原请求再关闭';return}emit('close')}
  watch(()=>[props.refs,props.foldRefs],()=>{if(!job.value&&!pendingRequest.value){pre.value=undefined;fixed.value=undefined}},{deep:true})
  onMounted(()=>{window.addEventListener('beforeunload',beforeUnload);if(props.enabled&&props.resumeJobId)void read(props.resumeJobId)})
  onBeforeUnmount(()=>{disposed=true;readGeneration++;window.removeEventListener('beforeunload',beforeUnload);clearPreview();if(timer)clearTimeout(timer)})
  return ()=>{
    if(!props.enabled)return null
    if(!client||!active())return <section aria-label="学习导出"><p>学习账号未确认，请重新进入。</p></section>
    const j=job.value
    return <section class="study-export-panel" aria-label="学习导出">
      <header><h2>学习导出</h2><button aria-label="关闭" onClick={close}>关闭</button></header>
      {!j?<div>
        <p>已选择 {fixed.value?.refs.length??(props.foldRefs??props.refs).length} {props.foldRefs!==undefined?' 个当前版本词条。折页按选择顺序排版，不导出个人笔记，也不以新版本替代旧快照。':' 个历史题次。默认不含个人笔记，不自动替换缺失快照。'}</p>
        {(props.foldRefs===undefined&&(fixed.value?.template==='redo-paper'||fixed.value?.template==='review-book'?fixed.value.refs:props.refs).some(r=>r.useCurrentIfMissing))?<p role="alert">已明确选用当前版本替代部分缺失历史快照。</p>:null}
        {props.foldRefs!==undefined?<p>模板：A4 对折记忆纸</p>:<label>模板 <select disabled={!selectable.value||busy.value} value={template.value} onChange={e=>{template.value=(e.target as HTMLSelectElement).value as StudyPaperTemplate;pre.value=undefined;fixed.value=undefined}}>
          <option value="redo-paper">错题重做卷（隐藏答案）</option><option value="review-book">错题复盘册（含解析）</option>
        </select></label>}
        <button disabled={busy.value||pendingRequest.value||!!pre.value?.ready} onClick={()=>void check()}>预检选材</button>
        {pre.value?<div><p>{pre.value.ready?'预检通过 · '+pre.value.itemCount+' 题':'预检未通过，整份不生成'}</p>
          {pre.value.issues.map(x=><p key={x.index+':'+x.code}>{x.index>=0?'第 '+(x.index+1)+' 项：':''}{errors[x.code]||x.code}</p>)}
          {pre.value.ready?<button class="primary" disabled={busy.value} onClick={()=>void create()}>{pendingRequest.value?'重试原请求':'生成 PDF'}</button>:null}</div>:null}
      </div>:<div>
        <div class="study-export-toolbar"><p role="status">{labels[j.status]||j.status}{j.errorCode?' · '+j.errorCode:''}</p>
        <button disabled={busy.value} onClick={()=>void read(j.jobId)}>刷新状态</button>
        {pending()?<button disabled={busy.value} onClick={()=>void cancel()}>取消作业</button>:null}</div>
        {j.status==='ready'?<div>
          <div class="study-export-toolbar"><button disabled={page.value<=1||busy.value} onClick={()=>void showPage(page.value-1)}>上一页</button> {page.value}/{j.pageCount??0} <button disabled={page.value>=(j.pageCount??0)||busy.value} onClick={()=>void showPage(page.value+1)}>下一页</button></div>
          {preview.value?<img src={preview.value} alt={'第 '+page.value+' 页预览'} style="display:block;width:100%;max-width:760px;margin:auto"/>:previewError.value?<button onClick={()=>void showPage(page.value)}>重试预览</button>:<p>加载预览…</p>}
          <button class="primary" disabled={busy.value} onClick={()=>void download()}>下载 PDF</button>
        </div>:null}
        {!pending()?<button disabled={busy.value} onClick={reset}>重新选择/生成</button>:null}
      </div>}
      {note.value?<p role="alert">{note.value}</p>:null}
    </section>
  }
 }
})
