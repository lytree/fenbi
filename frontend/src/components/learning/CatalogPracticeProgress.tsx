import type {PracticeProgress} from '../../features/learning/catalog-practice-progress'
/** Five short arcs encode a continuous ratio; no inferred mastery levels. */
export const CatalogPracticeProgress=({progress,label}:{progress:PracticeProgress;label:string})=>{
  if(progress.total<=0)return null
  const fraction=Math.min(1,Math.max(0,progress.answered/progress.total))
  return <span class="ll-catalog-progress" data-answered={progress.answered} data-total={progress.total}>
    <svg viewBox="0 0 78 16" aria-hidden="true" focusable="false" class="ll-catalog-progress-arcs">
      {Array.from({length:5},(_,i)=>{
        const filled=Math.min(1,Math.max(0,fraction*5-i))
        const cx=7+i*16
        return <g key={i} transform={`rotate(90 ${cx} 8)`}>
          <circle class="ll-catalog-track" cx={cx} cy="8" r="5.5" pathLength="100" stroke-dasharray="83 100"/>
          {filled>0&&<circle class="ll-catalog-fill" cx={cx} cy="8" r="5.5" pathLength="100" stroke-dasharray={`${filled*83} 100`}/>}
        </g>
      })}
    </svg>
    <span>{label} {progress.answered}/{progress.total}</span>
  </span>
}
