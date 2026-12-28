import GradingJobList from './GradingJobList'
import {confirmGradingAction} from '../../features/editor/grading-confirmation'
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
        if(kind==='cancel'){if(!await confirmGradingAction('取消尚未开始的批改题目？已生成的建议不会撤回。','取消批改任务','确认取消')||p.session?.token!==auth.token||p.session?.baseUrl!==auth.baseUrl)return;await serverAiJobAction(auth,job.jobId,'cancel');await load();return}
        const skipped=await retryGradeJob(auth,job);await load()
        if(skipped)error.value='部分旧任务缺少版本或报告档位，需逐题重新预览。'
      }
      catch(e){error.value=e instanceof Error?e.message:'任务操作失败'}
      finally{busy.value=false}
    }
    onMounted(()=>{void load();timer=setInterval(()=>void load(),3000)})
    onBeforeUnmount(()=>{if(timer!==undefined)clearInterval(timer);seq++})
    watch(()=>[p.refreshKey,p.active,p.session],()=>void load())
    return ()=> <GradingJobList jobs={jobs.value} error={error.value} busy={busy.value} onCancel={j=>void action(j,'cancel')} onRetry={j=>void action(j,'retry')}/>
  }
})