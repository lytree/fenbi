import {replayRoots, replayStats, replayState, overTarget, graded} from '@fenbi/contracts/calc-replay'
import type {CalcQuestion,CalculationKindId} from '../exam/calc'
import {kindTitle} from '../exam/calc'
import {assertStudyPayload,isDeleted,studyUuid,validStudyGid,type CalcSessionPayload,type StudyItem} from './study-contract'
import type {StudyRow} from './study-db'
import {studyOwner,unverifiedStudyOwner} from './study-space'
import type {ServerSession} from '../../shared/api/server-api'
import {readLegacyStore} from './legacy-migration'

export {replayStats,replayState,overTarget,graded}
export type ReplayRoot = ReturnType<typeof replayRoots<StudyItem>>[number]
export interface ReplayBatch {rootGid:string;kind:CalculationKindId;ruleVersion:string;items:StudyItem[]}
export function reviewedRoots(rows:StudyRow[]) {
  return replayRoots<StudyItem>(rows.filter(r=>!r.pendingDelete&&!isDeleted(r.payload)))
}
export function createReplayBatches(rows:StudyRow[],selected:ReadonlySet<string>):ReplayBatch[]{
  const roots=reviewedRoots(rows), byGid=new Map<string,ReplayBatch>()
  for(const root of roots){
    if(!selected.has(root.rootKey))continue
    const original=rows.find(r=>r.gid===root.rootGid)?.payload
    if(!original||isDeleted(original)||original.ruleVersion!=='calc-v1')continue // 未知判题规则只回看
    let group=byGid.get(root.rootGid)
    if(!group){
      group={rootGid:root.rootGid,kind:original.kind as CalculationKindId,ruleVersion:original.ruleVersion,items:[]};byGid.set(root.rootGid,group)
    }
    group.items.push(JSON.parse(JSON.stringify(root.rootItem)) as StudyItem)
  }
  return [...byGid.values()]
}
export function replayQuestion(root:StudyItem,kind:CalculationKindId,id=studyUuid()):CalcQuestion{
  const p=root.parameters
  return {id,kind,display:root.prompt,title:p.title||kindTitle(kind),correctValue:p.correctValue,decimals:p.decimals,
    percentInput:p.percentInput,tolerance:JSON.parse(JSON.stringify(p.tolerance)),targets:p.targets?JSON.parse(JSON.stringify(p.targets)):undefined}
}
export function replayResult(original:StudyItem,newItemId:string,input:string,correct:boolean,durationMs:number):StudyItem{
  // 只替换本次事实，未知参数字段也原样保留；不可重算原题 targetMs。
  return {...JSON.parse(JSON.stringify(original)),itemId:newItemId,originItemId:original.itemId,
    input:input.trim()?input:null,correct:input.trim()?correct:null,durationMs:Math.max(0,Math.round(durationMs))}
}
export function durationLabel(durationMs:number|null):string{return durationMs===null?'未知':(durationMs/1000).toFixed(3).replace(/\.?0+$/,'')+' 秒'}
export function targetLabel(targetMs:number|null):string{return targetMs===null||targetMs<=0?'未设限':durationLabel(targetMs)}

export interface LegacyCalcPreview {
  claimable:{entity:'calc_session';gid:string;payload:CalcSessionPayload}[];
  onlyReview:unknown[]; invalid:number; foreign:number; deleted:number; existing:number; conflict:number;
}
function canonical(raw:unknown):string{
  if(Array.isArray(raw))return '['+raw.map(canonical).join(',')+']'
  if(raw&&typeof raw==='object')return '{'+Object.keys(raw).sort().map(k=>JSON.stringify(k)+':'+canonical((raw as Record<string,unknown>)[k])).join(',')+'}'
  return JSON.stringify(raw)
}
/** 必须由用户明确打开旧数据预览才调用。读取旧库，绝不在浏览器写入业务记录或映射。 */
export async function previewLegacyCalc(session:ServerSession,existing:StudyRow[]):Promise<LegacyCalcPreview>{
  const result:LegacyCalcPreview={claimable:[],onlyReview:[],invalid:0,foreign:0,deleted:0,existing:0,conflict:0}
  // M0 前旧结构没有 tolerance 等冻结判题参数，永远仅供回看，不制造题面/参数。
  try{
    const old=JSON.parse(localStorage.getItem('fenbi.calc.history.v1')||'[]')
    if(Array.isArray(old))for(const row of old){
      if(row&&Number.isFinite(row.answered)&&typeof row.title==='string')result.onlyReview.push(row)
      else result.invalid++
    }else result.invalid++
  }catch{result.invalid++}
  const owner=studyOwner(session),unverified=unverifiedStudyOwner(session)
  const found=await readLegacyStore<StudyRow>('qbank-offline','studySessions')
  const current=new Map(existing.map(r=>[r.gid.toLowerCase(),r.payload]))
  const candidates=new Map<string,CalcSessionPayload>()
  for(const raw of found){
    if(raw.owner!==owner&&(!unverified||raw.owner!==unverified)){result.foreign++;continue}
    try{
      if(!validStudyGid(raw.gid))throw Error('gid')
      const p=assertStudyPayload(raw.payload)
      if(raw.pendingDelete||isDeleted(p)){result.deleted++;continue}
      const gid=raw.gid.toLowerCase(),present=current.get(gid)||candidates.get(gid)
      if(present){
        if(canonical(present)===canonical(p))result.existing++
        else result.conflict++
        continue
      }
      candidates.set(gid,p)
    }catch{result.invalid++}
  }
  // 先根场次，再重练场次。缺少/已删根时不改指，不编造父记录。
  for(const [gid,payload] of candidates)if(!payload.sourceGid) result.claimable.push({entity:'calc_session',gid,payload})
  for(const [gid,payload] of candidates)if(payload.sourceGid){
    const root=candidates.get(payload.sourceGid.toLowerCase())||current.get(payload.sourceGid.toLowerCase())
    if(!root||isDeleted(root)||root.sourceGid){result.invalid++;continue}
    result.claimable.push({entity:'calc_session',gid,payload})
  }
  return result
}
