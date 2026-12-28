import {confirmGradingAction} from '../../features/editor/grading-confirmation'
import { computed, defineComponent, ref, type PropType } from 'vue'
import type { LearningAnswer } from '../../features/learning/learning-model'
import { gradeSuggestion, REPORT_MODE_LABEL } from '../../features/editor/grading-evidence'
import { gradeDispatchConfirmation, validReportScore, type GradeModeChoice } from '../../features/editor/grading-dispatch'
import { loadServerSession, learnerSuggestGrade, learnerConfirmGrade, serverPreviewGrade } from '../../shared/api/server-api'
import GradingEvidence from '../grading/GradingEvidence'
import PrivateAnswerPagesPanel from '../grading/PrivateAnswerPagesPanel'
export default defineComponent({
  name:'LearningGrading',
  props:{ answer:{type:Object as PropType<LearningAnswer>,required:true}, recordGid:{type:String,required:true}, onRefresh:{type:Function as PropType<()=>Promise<void>>,required:true}, onRetry:{type:Function as PropType<()=>void>,required:true} },
  setup(p){
    const busy=ref(false), error=ref(''), includeMaterial=ref(true), reviewing=ref(false), score=ref(''), comment=ref('')
    const reportMode=ref<GradeModeChoice>('')
    const frozenPages=ref(0)
    const hasAnswer=computed(()=>!!p.answer.userAnswer.trim()||(p.answer.privatePageCount??0)>0||frozenPages.value>0)
    const suggestion=computed(()=>gradeSuggestion(p.answer.aiSuggestion))
    const session=computed(()=>loadServerSession())
    const draftRev=ref(0)
    const currentSession=()=>{const cur=loadServerSession();return cur&&session.value?.accountId===cur.accountId&&session.value?.baseUrl===cur.baseUrl&&session.value?.token===cur.token}
    const openReview=(useAi:boolean)=>{
      const s=useAi?suggestion.value:null
      score.value=s?.score===undefined?'':String(s.score)
      comment.value=s?.reason??''; draftRev.value=p.answer.rev; reviewing.value=true; error.value=''
    }
    const suggest=async()=>{
      const auth=session.value
      if(!auth || busy.value || !p.answer.pendingReview || !hasAnswer.value) return
      const r=p.recordGid,q=p.answer.gid,rev=p.answer.rev
      const selected=reportMode.value
      const options={includeMaterial:!!p.answer.material&&includeMaterial.value,...(selected?{reportMode:selected}:{})}
      busy.value=true;error.value=''
      try{
        const preview=await serverPreviewGrade(auth,r,q,rev,options,true)
        const prompt=gradeDispatchConfirmation(preview,[{recordGid:r,questionGid:q,baseRev:rev}],options.includeMaterial,selected,false)
        if(p.recordGid!==r||p.answer.gid!==q||p.answer.rev!==rev||!p.answer.pendingReview||!currentSession()) throw new Error('作答或账号已变化，请重新预览。')
        if (!await confirmGradingAction(prompt,'AI 外发授权','授权本次')) return
        if(p.recordGid!==r||p.answer.gid!==q||p.answer.rev!==rev||!p.answer.pendingReview||!currentSession()) throw new Error('确认期间记录或账号变化，请重新预览')
        await learnerSuggestGrade(auth,r,q,rev,{...options,previewToken:preview.previewToken})
        await p.onRefresh()
      }
      catch(e){error.value=e instanceof Error?e.message:'AI 初评失败，可重试或直接人工评分'}
      finally{busy.value=false}
    }
    const confirm=async()=>{
      const auth=session.value;if(!auth||busy.value||!reviewing.value)return
      const r=p.recordGid,q=p.answer.gid,rev=draftRev.value,value=Number(score.value),manualComment=comment.value
      if(rev!==p.answer.rev||!currentSession()){error.value='成绩或账号已更新，请取得新版本后核对';return}
      if(!score.value.trim()||!validReportScore(value,p.answer.full)){error.value='输入有效分数，零分也要明确填写 0';return}
      busy.value=true;error.value=''
      try{
        if(!await confirmGradingAction('确认采用人工核对分 '+value+' / '+p.answer.full+'？该成绩将写入记录。','确认最终成绩','确认成绩'))return
        if(p.recordGid!==r||p.answer.gid!==q||p.answer.rev!==rev||!currentSession()||session.value?.token!==auth.token)throw Error('确认期间记录或账号变化，请重新核对')
        await learnerConfirmGrade(auth,r,q,{score:value,comment:manualComment,baseRev:rev});reviewing.value=false;await p.onRefresh()
      }catch(e){error.value=e instanceof Error?e.message:'确认失败，请刷新后核对'}finally{busy.value=false}
    }
    return ()=> <div class="ge-learning">
      {p.answer.type==="subjective"&&session.value&&<PrivateAnswerPagesPanel recordGid={p.recordGid} questionGid={p.answer.gid} answerRev={p.answer.rev} onManifest={m=>frozenPages.value=m?.frozenAt?m.pages.length:0}/>}
      {suggestion.value && <GradingEvidence suggestion={suggestion.value} answer={p.answer.userAnswer} full={p.answer.full}/>}
      {p.answer.pendingReview && session.value && <div class="ge-actions">
        {p.answer.material && <label><input type="checkbox" checked={includeMaterial.value} disabled={busy.value} onChange={e=>includeMaterial.value=(e.target as HTMLInputElement).checked}/>发送共享材料</label>}
        <label>本次报告模式<select aria-label="单题报告模式" disabled={busy.value} value={reportMode.value} onChange={e=>reportMode.value=(e.target as HTMLSelectElement).value as GradeModeChoice}>
          <option value="">按配置</option>{Object.entries(REPORT_MODE_LABEL).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select></label>
        <small>参考答案、评分细则均可选；AI 按整题提供建议。</small>
        <button disabled={busy.value || reviewing.value || !!suggestion.value || !hasAnswer.value} onClick={()=>void suggest()}>{busy.value?'处理中…':suggestion.value?'已生成 AI 建议':'批改本题'}</button>
        {suggestion.value && validReportScore(suggestion.value.score,p.answer.full) && <button disabled={busy.value} onClick={()=>openReview(true)}>采用到评分草稿</button>}
        <button disabled={busy.value} onClick={()=>openReview(false)}>人工评分</button>
      </div>}
      {reviewing.value && <section class="ge-confirm-panel"><b>人工核对 · 最终成绩</b>
        <label>整题得分<input aria-label="整题得分" type="number" min="0" max={p.answer.full} step="any" value={score.value} onInput={e=>score.value=(e.target as HTMLInputElement).value}/> / {p.answer.full}</label>
        <label>评语<textarea rows={3} maxlength={4000} value={comment.value} onInput={e=>comment.value=(e.target as HTMLTextAreaElement).value}/></label>
        <div class="ge-actions"><button disabled={busy.value} onClick={()=>reviewing.value=false}>取消</button><button class="primary" disabled={busy.value} onClick={()=>void confirm()}>确认最终成绩</button></div></section>}
      {error.value && <p role="alert" class="ge-error">{error.value}</p>}
      {(suggestion.value || p.answer.reviewStatus==='confirmed') && <button onClick={p.onRetry}>本题订正重练（新记录）</button>}
    </div>
  }
})
