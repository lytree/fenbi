import {defineComponent, onMounted, onBeforeUnmount, ref, watch, type PropType} from 'vue'
import { serverAiJobs, serverAiJobAction, type AiJob, type ServerSession } from '../../shared/api/server-api'
import { retryGradeJob } from '../../features/editor/grading-dispatch'
import './grading-evidence.css'
const labels:Record<string,string>={queued:'待执行',running:'执行中',success:'已生成',failed:'失败',cancelled:'已取消',interrupted:'已中断'}
export default defineComponent({
  name:'GradingJobsPanel',
  props:{session:{type:Object as PropType<ServerSession|null>,default:null},active:{type:Boolean,default:true},refreshKey:{type:Number,default:0},onChanged:{type:Function as PropType<()=>void>,default:()=>{}}},
  setup(p) {
    const jobs=ref<AiJob[]>([]), error=ref(''), busy=ref(false)
    let timer:ReturnType<typeof setInterval>|undefined
    let fingerprint=''
    let seq=0
    const load=async()=>{
      if(!p.session || !p.active)return
      const s=++seq
      try{
        const result=await serverAiJobs(p.session)
        if(s!==seq)return
        const next=JSON.stringify(result.map(j=>[j.jobId,j.items.map(x=>[x.id,x.state])]))
        const changed=fingerprint!==''&&next!==fingerprint
        jobs.value=result;fingerprint=next;error.value=''
        if(changed)p.onChanged()
      }catch(e){if(s===seq)error.value=e instanceof Error?e.message:'读取持久任务失败'}
    }
    const action=async(job:AiJob,kind:'cancel'|'retry')=>{
      const auth=p.session
      if(!auth||busy.value)return
      busy.value=true;error.value=''
      try{
        if(kind==='cancel'){await serverAiJobAction(auth,job.jobId,'cancel');await load();return}
        const skipped=await retryGradeJob(auth,job);await load()
        if(skipped)error.value='部分旧任务缺少版本或报告档位，需逐题重新预览。'
      }
      catch(e){error.value=e instanceof Error?e.message:'任务操作失败'}
      finally{busy.value=false}
    }
    onMounted(()=>{void load();timer=setInterval(()=>void load(),3000)})
    onBeforeUnmount(()=>{if(timer!==undefined)clearInterval(timer);seq++})
    watch(()=>[p.refreshKey,p.active,p.session],()=>void load())
    return ()=> <details class="ge-job-list" open={jobs.value.some(j=>j.items.some(x=>x.state==='queued'||x.state==='running'))}>
      <summary>服务器 AI 批改任务（{jobs.value.length}）</summary>
      <small>离开页面后继续执行；取消仅停止未开始的题目，已生成的结果不会撤销。</small>
      {error.value&&<p role="alert">{error.value}</p>}
      {!jobs.value.length&&!error.value&&<p>暂无批量任务。</p>}
      {jobs.value.map(j=><article class="ge-confirm-panel" key={j.jobId}>
        <header><b>{new Date(j.created).toLocaleString()} · {j.items.length} 道题</b></header>
        <p>{Object.entries(labels).map(([k,v])=>v+' '+j.items.filter(x=>x.state===k).length).join(' · ')}</p>
        <progress max={j.items.length} value={j.items.filter(x=>['success','failed','cancelled','interrupted'].includes(x.state)).length}/>
        <div class="ge-actions">
          {j.items.some(x=>x.state==='queued')&&<button disabled={busy.value} onClick={()=>void action(j,'cancel')}>取消未开始题目</button>}
          {j.items.some(x=>['failed','interrupted'].includes(x.state))&&<button disabled={busy.value} onClick={()=>void action(j,'retry')}>重试未成功</button>}
          <details><summary>逐题状态</summary><ol>{j.items.map(x=><li key={x.id}>{x.questionGid.slice(0,12)} · {labels[x.state]??x.state} {x.errorCode||''}（{x.attempts} 次）</li>)}</ol></details>
        </div>
      </article>)}
    </details>
  }
})
