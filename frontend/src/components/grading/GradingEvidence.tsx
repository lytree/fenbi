import { defineComponent, type PropType } from 'vue'
import { REPORT_MODE_LABEL, type GradeSuggestion } from '../../features/editor/grading-evidence'
import './grading-evidence.css'
export default defineComponent({
  name:'GradingEvidence',
  props:{ suggestion:{type:Object as PropType<GradeSuggestion>,required:true}, answer:{type:String,default:''}, full:{type:Number,required:true} },
  setup(p){return () => {
    const s=p.suggestion
    const evidence=s.evidence ?? []
    const list = (title: string, rows?: string[]) => rows?.length
      ? <><h4>{title}</h4><ul>{rows.map((r,i)=><li key={i}>{r}</li>)}</ul></> : null
    const referenceText = (raw: unknown) => {
      if (typeof raw === 'string') return /^page:\d+$/.test(raw)?'原稿第 '+raw.slice(5)+' 页':raw
      if (!raw || typeof raw !== 'object') return ''
      const ref = raw as Record<string,unknown>
      return [typeof ref.page === 'number' ? '原稿第 '+ref.page+' 页' : '', ref.quote, ref.reference, ref.reason, ref.comment].filter(x=>typeof x==='string'&&x.trim()).join(' · ')
    }
    if (s.kind === 'holistic') return <section class="ge-card" aria-label="AI整题批改报告">
      <header><div><b>AI 整题批改建议 · {s.reportMode && REPORT_MODE_LABEL[s.reportMode]}</b><small>仅供人工确认 · 不计入最终成绩</small></div><strong>{s.score} / {s.fullScore ?? p.full}</strong></header>
      <div class="ge-meta">{s.model && <span>{s.model}</span>}</div>
      <h4>评分理由</h4><p>{s.reason}</p>
      {s.reportMode !== 'simple' && <>
        <h4>综合评价</h4><p>{s.overallEvaluation}</p>
        {list('得分依据',s.scoringBasis)}{list('扣分原因',s.deductionReasons)}{list('改进建议',s.improvementSuggestions)}
      </>}
      {s.reportMode === 'deep' && <>
        {list('原文或原稿定位',s.evidenceReferences?.map(referenceText).filter(Boolean))}
        <h4>示范答案（AI 生成，非官方答案）</h4><p>{s.sampleAnswer}</p>
      </>}
    </section>
    return <section class="ge-card" aria-label="AI评分证据">
      <header><div><b>AI 批改建议（历史逐点格式）</b><small>仅供人工确认 · 不计入最终成绩</small></div><strong>{s.score} / {p.full}</strong></header>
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
