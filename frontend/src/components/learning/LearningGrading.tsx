import { computed, defineComponent, ref, type PropType } from 'vue'
import type { LearningAnswer } from '../../features/learning/learning-model'
import { gradeSuggestion, rubricRows } from '../../features/editor/grading-evidence'
import { loadServerSession, learnerSuggestGrade, learnerConfirmGrade } from '../../shared/api/server-api'
import GradingEvidence from '../grading/GradingEvidence'
export default defineComponent({
  name:'LearningGrading',
  props:{ answer:{type:Object as PropType<LearningAnswer>,required:true}, recordGid:{type:String,required:true}, onRefresh:{type:Function as PropType<()=>Promise<void>>,required:true}, onRetry:{type:Function as PropType<()=>void>,required:true} },
  setup(p){
    const busy=ref(false), error=ref(''), includeMaterial=ref(false), reviewing=ref(false), score=ref(''), comment=ref(''), marks=ref<Record<string,string>>({})
    const suggestion=computed(()=>gradeSuggestion(p.answer.aiSuggestion))
    const rubric=computed(()=>rubricRows(p.answer.gradingJson))
    const session=computed(()=>loadServerSession())
    const draftRev=ref(0)
    const openReview=(useAi:boolean)=>{
      const s=useAi?suggestion.value:null
      score.value=s?.score===undefined?'':String(s.score)
      marks.value=Object.fromEntries(rubric.value.map(r=>[r.id,s?.dimensionScores?.[r.id]===undefined?'':String(s.dimensionScores[r.id])]))
      comment.value=s?.reason??''; draftRev.value=p.answer.rev; reviewing.value=true; error.value=''
    }
    const suggest=async()=>{
      if(!session.value || busy.value || !p.answer.pendingReview) return
      if (!window.confirm('将本题题干、作答和评分依据'+(includeMaterial.value?'及材料':'')+'发送至已配置 AI？结果仅为建议。')) return
      busy.value=true;error.value=''
      try{await learnerSuggestGrade(session.value,p.recordGid,p.answer.gid,p.answer.rev,includeMaterial.value);await p.onRefresh()}
      catch(e){error.value=e instanceof Error?e.message:'AI 初评失败，可重试或直接人工评分'}
      finally{busy.value=false}
    }
    const confirm=async()=>{
      if(!session.value || busy.value || !reviewing.value)return
      if(draftRev.value!==p.answer.rev){error.value='成绩已更新，请取消并重新核对';return}
      const rows=rubric.value.map(r=>({id:r.id,label:r.text,full:r.maxScore,score:Number(marks.value[r.id])}))
      const value=rows.length?rows.reduce((n,r)=>n+r.score,0):Number(score.value)
      if(!Number.isFinite(value)||value<0||value>p.answer.full+1e-8||
        (rows.length?rows.some(r=>!marks.value[r.id]?.trim()||!Number.isFinite(r.score)||r.score<0||r.score>r.full):!score.value.trim())){
        error.value='请完整填写有效得分';return
      }
      if(!window.confirm('确认采用人工核对分 '+value+' / '+p.answer.full+'？该成绩将写入记录。'))return
      busy.value=true;error.value=''
      try{await learnerConfirmGrade(session.value,p.recordGid,p.answer.gid,{score:value,comment:comment.value,baseRev:draftRev.value,...(rows.length?{rubricScoresJson:JSON.stringify(rows)}:{})});reviewing.value=false;await p.onRefresh()}
      catch(e){error.value=e instanceof Error?e.message:'确认失败，请刷新后核对'}finally{busy.value=false}
    }
    return ()=> <div class="ge-learning">
      {suggestion.value && <GradingEvidence suggestion={suggestion.value} answer={p.answer.userAnswer} full={p.answer.full}/>}
      {p.answer.pendingReview && p.answer.userAnswer.trim() && session.value && <div class="ge-actions">
        {p.answer.material && <label><input type="checkbox" checked={includeMaterial.value} disabled={busy.value} onChange={e=>includeMaterial.value=(e.target as HTMLInputElement).checked}/>发送共享材料</label>}
        {!rubric.value.length && <small>需在编辑端配置完整评分细则后才可 AI 初评。</small>}
        <button disabled={busy.value || reviewing.value || !rubric.value.length} onClick={()=>void suggest()}>{busy.value?'处理中…':suggestion.value?'重新生成 AI 建议':'AI 初评'}</button>
        {suggestion.value && <button disabled={busy.value} onClick={()=>openReview(true)}>采用到评分草稿</button>}
        <button disabled={busy.value} onClick={()=>openReview(false)}>人工评分</button>
      </div>}
      {reviewing.value && <section class="ge-confirm-panel"><b>人工核对 · 最终成绩</b>
        {rubric.value.length ? rubric.value.map(r=><label key={r.id}>{r.text}<input aria-label={r.text} type="number" min="0" max={r.maxScore} step="any" value={marks.value[r.id]} onInput={e=>marks.value[r.id]=(e.target as HTMLInputElement).value}/> / {r.maxScore}</label>) : <label>得分<input type="number" min="0" max={p.answer.full} step="any" value={score.value} onInput={e=>score.value=(e.target as HTMLInputElement).value}/> / {p.answer.full}</label>}
        <label>评语<textarea rows={3} maxlength={4000} value={comment.value} onInput={e=>comment.value=(e.target as HTMLTextAreaElement).value}/></label>
        <div class="ge-actions"><button disabled={busy.value} onClick={()=>reviewing.value=false}>取消</button><button class="primary" disabled={busy.value} onClick={()=>void confirm()}>确认最终成绩</button></div></section>}
      {error.value && <p role="alert" class="ge-error">{error.value}</p>}
      {(suggestion.value || p.answer.reviewStatus==='confirmed') && <button onClick={p.onRetry}>本题订正重练（新记录）</button>}
    </div>
  }
})
