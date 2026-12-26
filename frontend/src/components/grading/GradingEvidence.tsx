import { defineComponent, type PropType } from 'vue'
import type { GradeSuggestion } from '../../features/editor/grading-evidence'
import './grading-evidence.css'
export default defineComponent({
  name:'GradingEvidence',
  props:{ suggestion:{type:Object as PropType<GradeSuggestion>,required:true}, answer:{type:String,default:''}, full:{type:Number,required:true} },
  setup(p){return () => {
    const s=p.suggestion
    const evidence=s.evidence ?? []
    return <section class="ge-card" aria-label="AI评分证据">
      <header><div><b>AI 批改建议</b><small>仅供人工确认 · 不计入最终成绩</small></div><strong>{s.score} / {p.full}</strong></header>
      <div class="ge-meta">{s.model && <span>{s.model}</span>}{s.uncertainty && <span>不确定性：{({low:'低',medium:'中',high:'高'} as Record<string,string>)[s.uncertainty] ?? s.uncertainty}</span>}{s.rubricVersion && <span title={s.rubricVersion}>细则版本 {s.rubricVersion.slice(0,8)}</span>}</div>
      {evidence.length ? <ol class="ge-points">{evidence.map(point => <li key={point.id}>
        <div class="ge-point-title"><b>{point.text}</b><span class={['ge-chip', 'ge-'+point.status]}>{({covered:'命中',partial:'部分命中',missing:'未命中'} as Record<string,string>)[point.status] ?? '待核'} · {point.score}/{point.maxScore}</span></div>
        {point.quote && <blockquote>{point.quote}{p.answer && !p.answer.includes(point.quote) && <small>（当前答案中未找到原文，请核对）</small>}</blockquote>}
        <p>{point.reason}</p></li>)}</ol> : <div class="ge-legacy"><small>暂无有效逐点证据，请重新初评或人工评分。</small>
        {!!s.covered?.length && <p>已覆盖：{s.covered.join('、')}</p>}{!!s.missing?.length && <p>待完善：{s.missing.join('、')}</p>}</div>}
      <h4>综合反馈与订正建议</h4><p>{s.reason || '暂无补充'}</p>
    </section>
  }}
})
