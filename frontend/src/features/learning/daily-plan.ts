/** M2 的业务状态由同源服务持久保存。未确认的请求仅保留在本页内存。 */
export interface Targets { exam:number; redo:number; calc:number; contrast:number; [key:string]:number }
export interface Plan {
  schemaVersion:number; enabled:boolean; zoneId:string; examName:string; examDate:string;
  effectiveDay:string; weekdayTargets:Targets; weekendTargets:Targets; [key:string]:unknown
}
export interface PlanVersion {gid:string;rev:number;payload:Plan}
export interface Recommendation {
  task:'exam'|'redo'|'calc'|'contrast'; remaining:number; gids:string[]; paperGid?:string; minutes:number; noWrong:boolean; quantity?:number;
  groupGid?:string;source?:'legacy'|'workspace';contentRev?:number;contentHash?:string;contrastMode?:'self-assessment'
}
export interface PlanDay {
  zoneId:string; plan?:PlanVersion|null; latestPlan?:PlanVersion|null; futurePlan?:PlanVersion|null;
  day:string; done:number; active:number; counts:Targets; targets?:Targets|null; recommendation:Recommendation;
  complete:boolean; planRev:number
}
export type FuturePolicy='preserve'|'replace'
export interface PlanCapabilities {studyFeatures?:{scope?:string;schemaVersions?:number[];entities?:string[];entityFilter?:boolean;entityVersions?:Record<string,number[]>;calcReplay?:boolean;contrastStudy?:boolean}}
export function supportsDailyPlan(value:PlanCapabilities|null):boolean{
  const feature=value?.studyFeatures
  return feature?.scope==='study-v1' && feature.entityFilter===true
    && Array.isArray(feature.schemaVersions) && feature.schemaVersions.includes(1)
    && Array.isArray(feature.entities) && feature.entities.includes('study_plan')
    && Array.isArray(feature.entityVersions?.study_plan) && feature.entityVersions.study_plan.includes(1)
}
export function clonePlan<T>(value:T):T{return JSON.parse(JSON.stringify(value)) as T}
/** 日历运算使用日期键的 UTC 零点，不按浏览器所在时区或固定业务时段计算。 */
export function nextPlanDay(day:string):string{
  const date=new Date(day+'T00:00:00Z')
  date.setUTCDate(date.getUTCDate()+1)
  return date.toISOString().slice(0,10)
}
export function validPlanDay(day:string):boolean{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return false
  const date=new Date(day+'T00:00:00Z')
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===day
}
export function validPlan(plan:Plan):boolean{
  if(!validPlanDay(plan.effectiveDay)|| (plan.examDate!==''&&!validPlanDay(plan.examDate)))return false
  try{new Intl.DateTimeFormat('zh-CN',{timeZone:plan.zoneId}).format()}catch{return false}
  return !!plan.zoneId && [plan.weekdayTargets,plan.weekendTargets].every(row=>
    ['exam','redo','calc','contrast'].every(key=>Number.isInteger(row[key])&&row[key]>=0&&row[key]<=9999))
}
export function defaultPlan(day:string,zoneId:string):Plan{
  const defaults={exam:10,redo:2,calc:0,contrast:0}
  return {enabled:true,schemaVersion:1,zoneId,examName:'',examDate:'',effectiveDay:day,weekdayTargets:{...defaults},weekendTargets:{...defaults}}
}
export function planDraftBody(gid:string,baseRev:number,plan:Plan,policy?:FuturePolicy):string{
  const payload=clonePlan(plan)
  delete payload.futurePolicy
  delete payload.zoneChanges // 由服务端管理时区历史
  delete payload.clockZoneId // 实际历史时区基准也只由服务端生成
  if(policy)payload.futurePolicy=policy
  return JSON.stringify({items:[{entity:'study_plan',op:'upsert',baseRev,gid,payload}]})
}
