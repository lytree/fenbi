/** Deterministic monotonic pace accumulator. Wall-clock timestamps never enter duration math. */
function integer(n){return Number.isSafeInteger(n)&&n>=0}
function validTarget(t){return t===null||t==='navigation'||Number.isSafeInteger(t)&&t>=0}
export class PaceTimer {
  constructor(state={itemTimes:{},navigationMs:0}){
    if(!integer(state.navigationMs)||Object.entries(state.itemTimes).some(([key,value])=>!/^\d+$/.test(key)||!integer(value)))throw new Error('invalid checkpoint')
    this.itemTimes={...state.itemTimes};this.navigationMs=state.navigationMs;this.activeTarget=null;this.since=null
  }
  transition(target,now){
    if(!validTarget(target)||!Number.isFinite(now)||now<0)throw new Error('invalid transition')
    this.flush(now)
    this.activeTarget=target;this.since=target===null?null:Math.floor(now)
  }
  flush(now){
    if(!Number.isFinite(now)||now<0||this.since!==null&&now<this.since)throw new Error('monotonic origin changed; restore from checkpoint')
    if(this.activeTarget===null||this.since===null)return
    // Quantize the shared monotonic timestamps, not each segment separately. Adjacent intervals conserve milliseconds.
    const elapsed=Math.floor(now)-this.since
    if(this.activeTarget==='navigation')this.navigationMs+=elapsed
    else this.itemTimes[this.activeTarget]=(this.itemTimes[this.activeTarget]||0)+elapsed
    this.since+=elapsed
  }
  checkpoint(now){
    this.flush(now)
    return {itemTimes:{...this.itemTimes},navigationMs:this.navigationMs}
  }
  snapshot(now){
    const data=this.checkpoint(now)
    return {...data,activeMs:data.navigationMs+Object.values(data.itemTimes).reduce((sum,n)=>sum+n,0)}
  }
}
export function paceSectionTotals(itemTimes,questionMap,sections){
  const totals=Object.fromEntries(sections.map(s=>[s.key,0]))
  const seen=new Set()
  for(const q of questionMap){
    if(!Number.isSafeInteger(q.position)||q.position<0||seen.has(q.position)||!Object.hasOwn(totals,q.sectionKey))throw new Error('invalid question map')
    seen.add(q.position)
    const value=itemTimes[q.position]
    if(value!==undefined){if(!integer(value))throw new Error('invalid duration');totals[q.sectionKey]+=value}
  }
  if(Object.keys(itemTimes).some(p=>!seen.has(Number(p))))throw new Error('unknown position')
  return totals
}
export function paceWarning(previousRemainingMs,remainingMs,budgetSec,warningSec,seen={warning:false,zero:false}){
  if(![previousRemainingMs,remainingMs,budgetSec,warningSec].every(Number.isFinite)||budgetSec<=0||warningSec<0)throw new Error('invalid warning')
  if(!seen.zero&&previousRemainingMs>0&&remainingMs<=0)return {alarm:'zero',state:{warning:true,zero:true}}
  if(!seen.warning&&!seen.zero&&warningSec>0&&warningSec<budgetSec&&previousRemainingMs>warningSec*1000&&remainingMs<=warningSec*1000&&remainingMs>0)return {alarm:'warning',state:{...seen,warning:true}}
  return {alarm:null,state:{...seen}}
}
export function paceOverTarget(durationMs,budgetSec,sectionQuestionCount){
  if(durationMs===null||!integer(durationMs)||!Number.isSafeInteger(budgetSec)||budgetSec<=0||!Number.isSafeInteger(sectionQuestionCount)||sectionQuestionCount<=0)return null
  return BigInt(durationMs)*BigInt(sectionQuestionCount)>BigInt(budgetSec)*1000n
}
