import { computed, defineComponent, ref } from 'vue'
import { WorkbenchCatalog, WorkbenchContext, WorkbenchPanel, type CatalogRow } from './WorkbenchParts'
import ImportPane from './ImportPane'
import GradingPane from './GradingPane'
import GradingJobsPanel from './GradingJobsPanel'
import {loadServerSession} from '../server-api'
import RecordsPane from './RecordsPane'
import { jobStatusText, visibleEditorJobs, type EditorJobStatus } from '../editor-jobs'
type TaskKey='import'|'grading'|'records'
const TASKS: {id:TaskKey,name:string,detail:string,type:string,scope:string}[]=[
 {id:'import',name:'导入试卷',detail:'解析文件、校对题目、明确目标卷后提交',type:'内容处理',scope:'试卷 / 文件'},
 {id:'grading',name:'批改工作台',detail:'待评主观题、人工确认评分与修订记录',type:'作答处理',scope:'试卷 / 答卷'},
 {id:'records',name:'作答记录',detail:'只读查看历史作答和逐题回看',type:'学习记录',scope:'答卷 / 题目'},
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
   const counts=computed(()=>Object.fromEntries(filters.map(f=>[f.value,f.value==='all'?jobs.value.length:jobs.value.filter(j=>j.status===f.value).length])))
   const rows=computed<CatalogRow[]>(()=>jobs.value.filter(j=>(filter.value==='all'||j.status===filter.value)&&[j.label,j.scope,j.detail].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())).map(j=>({
     id:j.id,name:j.label,description:j.detail+' · '+new Date(j.updated).toLocaleTimeString(),type:({import:'导入',grading:'批改',check:'检查',publish:'发布',workspace:'背诵工作集'})[j.kind],
     count:j.scope,status:jobStatusText(j.status),state:j.status,action:j.kind==='import'||j.kind==='grading'?'打开工作区':'返回编辑器',open:()=>{if(j.kind==='import'||j.kind==='grading')select(j.kind);else emit('returnEditor')}
   })))
   const activeTask=computed(()=>TASKS.find(t=>t.id===selected.value))
   return ()=> <main class="wb-task-page" hidden={!p.active} aria-label="任务中心">
     <div hidden={!!selected.value} class="wb-task-catalog">
       <header class="wb-v3-task-head"><div><b>任务中心</b><small>当前会话实际操作；重开页面后以服务端批改、导入记录为准，不会自动重放提交。</small></div><div class="wb-head-actions">{TASKS.map(t=><button class={t.id==='import'?'primary':''} onClick={()=>select(t.id)} title={t.detail}>{t.name}</button>)}</div></header>
       {loadServerSession() && <GradingJobsPanel session={loadServerSession()} active={p.active&&!selected.value}/>}
       <WorkbenchCatalog title="任务中心" description="跨内容任务在独立工作区处理；不退出原编辑会话。" rows={rows.value} total={rows.value.length} query={query.value} queryLabel="搜索作业名称 / 处理结果" onQuery={v=>query.value=v} filter={filter.value} onFilter={v=>filter.value=v} filters={filters.map(f=>({...f,label:f.label+' '+counts.value[f.value]}))} emptyText="当前会话尚无匹配作业。请从上方入口开始导入或批改，也可在内容工作台进行检查与发布。"/>
     </div>
     <div class="wb-task-detail" hidden={!selected.value}>
       <WorkbenchContext title={activeTask.value?.name} back="返回任务中心" onBack={()=>selected.value=null} status={activeTask.value?.scope}/>
       <div class="wb-task-workarea">
         {visited.value.has('import')&&<div class="wb-task-pane" hidden={selected.value!=='import'}><WorkbenchPanel title="导入试卷" meta="解析、校对、提交" bodyClass="wb-task-body"><ImportPane onOpened={()=>{selected.value=null;emit('returnEditor')}}/></WorkbenchPanel></div>}
         {visited.value.has('grading')&&<div class="wb-task-pane" hidden={selected.value!=='grading'}><WorkbenchPanel title="人工批改" meta="确认前保留评分草稿" bodyClass="wb-task-body"><GradingPane/></WorkbenchPanel></div>}
         {visited.value.has('records')&&<div class="wb-task-pane" hidden={selected.value!=='records'}><WorkbenchPanel title="作答记录" meta="只读查看" bodyClass="wb-task-body"><RecordsPane standalone/></WorkbenchPanel></div>}
       </div>
       <footer class="wb-list-footer wb-task-footer">任务与编辑草稿分开；切换后可返回当前任务。</footer>
     </div>
   </main>
 }
})
