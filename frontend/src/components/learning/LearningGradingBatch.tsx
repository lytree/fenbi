import {confirmGradingAction} from '../../features/editor/grading-confirmation'
import {computed,defineComponent,ref,type PropType} from 'vue'
import type {LearningRecord} from '../../features/learning/learning-model'
import {gradeSuggestion,REPORT_MODE_LABEL} from '../../features/editor/grading-evidence'
import {gradeDispatchConfirmation,validReportScore,type GradeModeChoice} from '../../features/editor/grading-dispatch'
import {loadServerSession,serverPreviewAiJob,serverCreateAiJob,learnerConfirmGrade} from '../../shared/api/server-api'
import GradingJobsPanel from '../grading/GradingJobsPanel'

/** 批改范围固定为当前已交卷的正式记录。仅在报告页挂载。 */
export default defineComponent({
  name:'LearningGradingBatch',
  props:{record:{type:Object as PropType<LearningRecord>,required:true},onRefresh:{type:Function as PropType<()=>Promise<void>>,required:true}},
  setup(p){
    const session=loadServerSession(),busy=ref(false),error=ref(''),notice=ref(''),jobsRefresh=ref(0),includeMaterial=ref(true),mode=ref<GradeModeChoice>('')
    const pending=computed(()=>p.record.answers.filter(a=>a.type==='subjective'&&a.pendingReview&&a.reviewStatus!=='confirmed'))
    const toGrade=computed(()=>pending.value.filter(a=>!gradeSuggestion(a.aiSuggestion)))
    const toConfirm=computed(()=>pending.value.flatMap(a=>{
      const s=gradeSuggestion(a.aiSuggestion)
      return s&&validReportScore(s.score,a.full)?[{answer:a,score:s.score,comment:s.reason??''}]:[]
    }))
    const active=()=>{const a=loadServerSession(); return !!session&&a?.token===session.token&&a.baseUrl===session.baseUrl&&a.accountId===session.accountId}
    const grade=async()=>{
      if(!session||busy.value||!active()||!toGrade.value.length)return
      const record=p.record.gid,items=toGrade.value.map(a=>({recordGid:record,questionGid:a.gid,baseRev:a.rev}))
      if(items.length>200){error.value='本次最多预览 200 道题，请缩小批改范围。';return}
      const selected=mode.value,options={includeMaterial:includeMaterial.value,...(selected?{reportMode:selected}:{})}
      busy.value=true;error.value='';notice.value=''
      try{
        const preview=await serverPreviewAiJob(session,items,options)
        const prompt=gradeDispatchConfirmation(preview,items,options.includeMaterial,selected,true)
        if(!active()||p.record.gid!==record||JSON.stringify(toGrade.value.map(a=>({recordGid:record,questionGid:a.gid,baseRev:a.rev})))!==JSON.stringify(items))throw new Error('答卷或账号已更新，请重新预览。')
        if(!await confirmGradingAction(prompt,'批量外发授权','授权本次'))return
        if(!active()||p.record.gid!==record||JSON.stringify(toGrade.value.map(a=>({recordGid:record,questionGid:a.gid,baseRev:a.rev})))!==JSON.stringify(items))throw Error('确认期间批量范围变化，请重新预览')
        const job=await serverCreateAiJob(session,items,{...options,previewToken:preview.previewToken})
        jobsRefresh.value++;notice.value='已入队 '+job.total+' 道，跳过 '+job.skipped+' 道。'
      }catch(e){error.value=e instanceof Error?e.message:'批量初评失败'}
      finally{busy.value=false}
    }
    const confirm=async()=>{
      if(!session||busy.value||!active()||!toConfirm.value.length)return
      const r=p.record.gid,scope=toConfirm.value.slice(),skipped=pending.value.length-scope.length
      if(!await confirmGradingAction('确认 '+scope.length+' 道 AI 建议为正式成绩？\n'+scope.map(x=>'第 '+x.answer.no+' 题 '+x.score+'/'+x.answer.full).join('\n')+'\n跳过 '+skipped+' 道无有效建议的待评题；已经确认的题不重复提交。'))return
      busy.value=true;notice.value='';error.value=''
      let ok=0; const failures:string[]=[]
      try{
        for(const x of scope){
          if(!active()||p.record.gid!==r){failures.push('答卷或账号已变化，停止确认剩余题目');break}
          try{await learnerConfirmGrade(session,r,x.answer.gid,{score:x.score,comment:x.comment,baseRev:x.answer.rev});ok++}
          catch(e){failures.push('第 '+x.answer.no+' 题：'+(e instanceof Error?e.message:'确认失败'))}
        }
        await p.onRefresh()
        notice.value='已确认 '+ok+' 道，跳过 '+skipped+' 道；失败 '+failures.length+' 项。'
        if(failures.length)error.value=failures.join('；')
      }finally{busy.value=false}
    }
    return ()=>(session&&p.record.status==='done'&&pending.value.length>0) ? <section class="ge-confirm-panel" aria-label="整卷主观题批改">
      <b>整卷主观题批改</b>
      <p>待人工复核 {pending.value.length} 道；无有效建议 {toGrade.value.length} 道；可确认建议 {toConfirm.value.length} 道。</p>
      <div class="ge-actions">
        <label>报告模式<select aria-label="整卷报告模式" value={mode.value} disabled={busy.value} onChange={e=>mode.value=(e.target as HTMLSelectElement).value as GradeModeChoice}><option value="">按逐题配置</option>{Object.entries(REPORT_MODE_LABEL).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
        <label><input type="checkbox" checked={includeMaterial.value} disabled={busy.value} onChange={e=>includeMaterial.value=(e.target as HTMLInputElement).checked}/>发送关联材料</label>
        <button disabled={busy.value||!toGrade.value.length} onClick={()=>void grade()}>批改全部主观题</button>
        <button class="primary" disabled={busy.value||!toConfirm.value.length} onClick={()=>void confirm()}>批量确认有效建议</button>
      </div>
      {notice.value&&<p role="status">{notice.value}</p>}{error.value&&<p role="alert" class="ge-error">{error.value}</p>}
      <GradingJobsPanel session={session} refreshKey={jobsRefresh.value} onChanged={()=>{if(!busy.value)void p.onRefresh()}}/>
    </section>:null
  }
})
