import {confirmGradingAction} from '../../features/editor/grading-confirmation'
import { computed, defineComponent, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { WorkbenchCatalog, WorkbenchContext, WorkbenchPanel, type CatalogRow } from '../layout/WorkbenchParts'
import { editorIcon, type EditorIconName } from '../editor/EditorActionIcon'
import ImportPane from '../editor/ImportPane'
import GradingPane from '../grading/GradingPane'
import { loadServerSession, serverAiJobs, serverAiJobAction, type AiJob } from '../../shared/api/server-api'
import { retryGradeJob } from '../../features/editor/grading-dispatch'
import RecordsPane from '../records/RecordsPane'
import { jobStatusText, visibleEditorJobs, type EditorJobStatus } from '../../features/editor/editor-jobs'
type TaskKey='import'|'grading'|'records'
const TASKS: {id:TaskKey,name:string,detail:string,type:string,scope:string,icon:EditorIconName}[]=[
 {id:'import',name:'导入试卷',detail:'解析文件、校对题目、明确目标卷后提交',type:'内容处理',scope:'试卷 / 文件',icon:'upload'},
 {id:'grading',name:'批改工作台',detail:'待评主观题、人工确认评分与修订记录',type:'作答处理',scope:'试卷 / 答卷',icon:'pen'},
 {id:'records',name:'作答记录',detail:'只读查看历史作答和逐题回看',type:'学习记录',scope:'答卷 / 题目',icon:'list'},
]
const filters=[{value:'all',label:'全部作业'},{value:'pending',label:'待处理'},{value:'running',label:'执行中'},{value:'failed',label:'失败 / 待核对'},{value:'success',label:'成功'},{value:'cancelled',label:'已取消'}]
export default defineComponent({
 props:{active:Boolean},
 emits:['returnEditor'],
 setup(p,{expose,emit}){
   const query=ref(''), filter=ref('all'), selected=ref<TaskKey|null>(null),visited=ref(new Set<TaskKey>())
   function select(id:TaskKey){selected.value=id;visited.value=new Set([...visited.value,id])}
   expose({select})
   const jobs=computed(()=>visibleEditorJobs())
   const serverJobs=ref<AiJob[]>([]),serverError=ref(''),serverBusy=ref(false),source=ref('all'),focusedJob=ref('')
   let seq=0,timer:ReturnType<typeof setInterval>|undefined
   const aiState=(j:AiJob):EditorJobStatus=>j.items.some(x=>x.state==='running')?'running':j.items.some(x=>x.state==='queued')?'pending':j.items.some(x=>x.state==='failed'||x.state==='interrupted')?'failed':j.items.some(x=>x.state==='cancelled')?'cancelled':'success'
   const finished=(j:AiJob)=>j.items.filter(x=>['success','failed','cancelled','interrupted'].includes(x.state)).length
   const itemLabel:Record<string,string>={queued:'待执行',running:'执行中',success:'已生成',failed:'失败',cancelled:'已取消',interrupted:'已中断'}
   const load=async()=>{
      const s=loadServerSession(),n=++seq
      if(!s||!p.active){if(!s)serverJobs.value=[];return}
      try{const result=await serverAiJobs(s);if(n===seq){serverJobs.value=result;serverError.value=''}}
      catch(e){if(n===seq)serverError.value=e instanceof Error?e.message:'服务端任务暂未读取'}
   }
   const act=async(j:AiJob,action:'cancel'|'retry')=>{
      const s=loadServerSession();if(!s||serverBusy.value)return
      if(action==='cancel'&&!await confirmGradingAction('取消尚未开始的题目？已生成的结果不会撤销。'))return
      if(serverBusy.value||loadServerSession()?.token!==s.token||loadServerSession()?.baseUrl!==s.baseUrl)return
      serverBusy.value=true
      try{if(action==='cancel')await serverAiJobAction(s,j.jobId,'cancel');else await retryGradeJob(s,j);await load()}
      catch(e){serverError.value=e instanceof Error?e.message:'操作结果未确认，请刷新核对'}
      finally{serverBusy.value=false}
   }
   onMounted(()=>{void load();timer=setInterval(()=>void load(),3000)})
   onBeforeUnmount(()=>{seq++;if(timer)clearInterval(timer)})
   watch(()=>p.active,()=>void load())
   const aiJob=computed(()=>serverJobs.value.find(j=>j.jobId===focusedJob.value))
   const localJob=computed(()=>jobs.value.find(j=>j.id===focusedJob.value))
   const combined=computed(()=>[
      ...jobs.value.map(j=>({source:'本机会话',id:j.id,name:j.label,description:j.detail+' · '+new Date(j.updated).toLocaleTimeString(),type:({import:'导入',grading:'批改',check:'检查',publish:'发布',workspace:'背诵'})[j.kind],count:j.scope,state:j.status,updated:j.updated})),
      ...serverJobs.value.map(j=>({source:'服务端',id:j.jobId,name:'AI 批改 · '+new Date(j.created).toLocaleString(),description:'服务端持久任务 · '+j.jobId.slice(0,12),type:'批改',count:finished(j)+' / '+j.items.length+' 题',state:aiState(j),updated:j.items.reduce((n,x)=>Math.max(n,x.updatedAt),j.created)}))
   ].sort((a,b)=>b.updated-a.updated))
   const visible=computed(()=>combined.value.filter(j=>source.value==='all'||j.source===source.value))
   const counts=computed(()=>Object.fromEntries(filters.map(f=>[f.value,f.value==='all'?visible.value.length:visible.value.filter(j=>j.state===f.value).length])))
   const rows=computed<CatalogRow[]>(()=>visible.value.filter(j=>(filter.value==='all'||j.state===filter.value)&&[j.name,j.count,j.description,j.source,j.type].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())).map(j=>({
      id:j.id,name:j.name,description:j.description,type:j.source+' · '+j.type,count:j.count,status:jobStatusText(j.state),state:j.state,action:'详情',open:()=>{focusedJob.value=j.id}
   })))
   const activeTask=computed(()=>TASKS.find(t=>t.id===selected.value))
   return ()=> <main class="wb-task-page" hidden={!p.active} aria-label="任务中心">
     <div hidden={!!selected.value} class="wb-task-catalog">
       <div class="v4-task-split">
         <WorkbenchCatalog title="任务中心" description="服务端作业可持续执行，本机会话作业不自动重放。" nameLabel="任务" rows={rows.value} total={visible.value.length} query={query.value} queryLabel="搜索任务名称 / 范围 / 结果" onQuery={v=>query.value=v} filter={filter.value} onFilter={v=>filter.value=v} filters={filters.map(f=>({...f,label:f.label+' '+counts.value[f.value]}))} v-slots={{
           actions:()=>TASKS.map(t=><button key={t.id} class={['wb-task-shortcut',t.id==='import'?'primary':'']} onClick={()=>select(t.id)} title={t.detail}>{editorIcon(t.icon)}<span>{t.name}</span></button>),
           filters:()=> <select class="wb-task-source" aria-label="任务来源" value={source.value} onChange={e=>source.value=(e.target as HTMLSelectElement).value}><option value="all">全部来源</option><option value="服务端">服务端</option><option value="本机会话">本机会话</option></select>,
           compose:()=>serverError.value?<div class="wb-notice" role="status">{serverError.value} <button onClick={()=>void load()}>重试读取</button></div>:null,
           footerNote:()=> <span title="重开页面后以服务端批改、导入记录为准，不会自动重放提交。">本机会话作业不自动重放；服务端作业可持续执行。</span>,
         }} emptyText="暂无匹配任务。可以从上方导入试卷、进入批改工作台，或在内容工作台检查和发布。"/>
         {(aiJob.value||localJob.value)&&<aside class="v4-task-inspector" aria-label="任务详情">
           <header class="wb-panel-head"><b>任务详情</b><div class="v2-spacer"/><button class="ed-icon-only" title="关闭任务详情" onClick={()=>focusedJob.value=''} aria-label="关闭任务详情">{editorIcon('close')}</button></header>
           {aiJob.value?<div class="v4-task-inspector-body"><span class="wb-status">服务端持久任务</span><h3>AI 批改</h3><p>{jobStatusText(aiState(aiJob.value))} · {finished(aiJob.value)} / {aiJob.value.items.length} 题</p><progress max={aiJob.value.items.length||1} value={finished(aiJob.value)}/><p>AI 建议不等于人工最终成绩。</p>
             {aiJob.value.items.some(x=>x.state==='queued')&&<button disabled={serverBusy.value} onClick={()=>void act(aiJob.value!,'cancel')}>取消未开始题目</button>}
             {aiJob.value.items.some(x=>['failed','interrupted'].includes(x.state))&&<button disabled={serverBusy.value} onClick={()=>void act(aiJob.value!,'retry')}>重试未成功</button>}
             <details><summary>逐题状态</summary><ol>{aiJob.value.items.map(x=><li key={x.id}>{x.questionGid.slice(0,12)} · {itemLabel[x.state]||x.state} {x.errorCode||''} · {x.attempts} 次</li>)}</ol></details>
             <button onClick={()=>select('grading')}>打开人工批改</button>
           </div>:localJob.value?<div class="v4-task-inspector-body"><span class="wb-status muted">仅本次会话</span><h3>{localJob.value.label}</h3><p>{jobStatusText(localJob.value.status)}</p><p>{localJob.value.scope}</p><p>{localJob.value.detail}</p><p>未确认写入先回原工作区核对，不自动重复提交。</p><button onClick={()=>{const j=localJob.value;if(j?.kind==='import'||j?.kind==='grading')select(j.kind);else emit('returnEditor')}}>打开原工作区</button></div>:null}
         </aside>}
       </div>
     </div>
     <div class="wb-task-detail" hidden={!selected.value}>
       <WorkbenchContext title={activeTask.value?.name} back="返回任务中心" onBack={()=>selected.value=null} status={activeTask.value?.scope}/>
       <div class="wb-task-workarea">
         {visited.value.has('import')&&<div class="wb-task-pane" hidden={selected.value!=='import'}><WorkbenchPanel title="文件导入与校对" meta="解析、校对、提交" bodyClass="wb-task-body"><ImportPane onOpened={()=>{selected.value=null;emit('returnEditor')}}/></WorkbenchPanel></div>}
         {visited.value.has('grading')&&<div class="wb-task-pane" hidden={selected.value!=='grading'}><WorkbenchPanel title="人工批改" meta="确认前保留评分草稿" bodyClass="wb-task-body"><GradingPane/></WorkbenchPanel></div>}
         {visited.value.has('records')&&<div class="wb-task-pane" hidden={selected.value!=='records'}><WorkbenchPanel title="历史答卷" meta="只读查看" bodyClass="wb-task-body"><RecordsPane standalone/></WorkbenchPanel></div>}
       </div>
       <footer class="wb-list-footer wb-task-footer">任务与编辑草稿分开；切换后可返回当前任务。</footer>
     </div>
   </main>
 }
})
