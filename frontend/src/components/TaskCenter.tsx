
import { computed, defineComponent, ref } from 'vue'
import { WorkbenchCatalog, WorkbenchContext, WorkbenchPanel, type CatalogRow } from './WorkbenchParts'
import ImportPane from './ImportPane'
import GradingPane from './GradingPane'
import RecordsPane from './RecordsPane'
type TaskKey='import'|'grading'|'records'
const TASKS: {id:TaskKey,name:string,detail:string,type:string,scope:string}[]=[
 {id:'import',name:'导入试卷',detail:'解析文件、校对题目、明确目标卷后提交',type:'内容处理',scope:'试卷 / 文件'},
 {id:'grading',name:'批改工作台',detail:'待评主观题、人工确认评分与修订记录',type:'作答处理',scope:'试卷 / 答卷'},
 {id:'records',name:'作答记录',detail:'只读查看历史作答和逐题回看',type:'学习记录',scope:'答卷 / 题目'},
]
export default defineComponent({
 props:{active:Boolean},
 setup(p,{expose}){
   const query=ref(''), selected=ref<TaskKey|null>(null),visited=ref(new Set<TaskKey>())
   function select(id:TaskKey){selected.value=id;visited.value=new Set([...visited.value,id])}
   expose({select})
   const rows=computed<CatalogRow[]>(()=>TASKS.filter(t=>(t.name+t.detail+t.type).includes(query.value.trim())).map(t=>({
     id:t.id,name:t.name,description:t.detail,type:t.type,count:t.scope,status:'可用',action:'打开',open:()=>select(t.id)
   })))
   const activeTask=computed(()=>TASKS.find(t=>t.id===selected.value))
   return ()=> <main class="wb-task-page" hidden={!p.active} aria-label="任务中心">
     <div hidden={!!selected.value} class="wb-task-catalog">
       <WorkbenchCatalog title="任务中心" description="跨内容任务在独立工作区处理；不退出原编辑会话。" rows={rows.value} query={query.value} queryLabel="搜索任务" onQuery={v=>query.value=v} filters={[{value:'all',label:'全部任务'}]} />
     </div>
     <div class="wb-task-detail" hidden={!selected.value}>
       <WorkbenchContext title={activeTask.value?.name} back="返回任务中心" onBack={()=>selected.value=null} status={activeTask.value?.scope}/>
       <div class="wb-task-workarea">
         {visited.value.has('import')&&<div class="wb-task-pane" hidden={selected.value!=='import'}><WorkbenchPanel title="导入试卷" meta="解析、校对、提交" bodyClass="wb-task-body"><ImportPane/></WorkbenchPanel></div>}
         {visited.value.has('grading')&&<div class="wb-task-pane" hidden={selected.value!=='grading'}><WorkbenchPanel title="人工批改" meta="确认前保留评分草稿" bodyClass="wb-task-body"><GradingPane/></WorkbenchPanel></div>}
         {visited.value.has('records')&&<div class="wb-task-pane" hidden={selected.value!=='records'}><WorkbenchPanel title="作答记录" meta="只读查看" bodyClass="wb-task-body"><RecordsPane standalone/></WorkbenchPanel></div>}
       </div>
       <footer class="wb-list-footer wb-task-footer">任务与编辑草稿分开；切换后可返回当前任务。</footer>
     </div>
   </main>
 }
})
