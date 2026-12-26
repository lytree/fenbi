import {reactive,shallowReactive} from 'vue'
import type {CalcQuestion,CalculationKindId,Evaluation,SessionSize,CustomSpec,KeyboardMode} from '../exam/calc'
import type {ReplayBatch} from './calc-replay-web'
import type {CalcSessionPayload} from './study-contract'
import {registerRecoveryPending} from './study-recovery'

export type CalcAnswer={display:string;userAnswer:string;correctAnswer:string;isCorrect:boolean;durationMs:number}
export type CalcResult={correct:number;wrong:number;time:number;evaluation:Evaluation}
export type FrozenCalcWrite=Readonly<{owner:string;gid:string;baseRev:number;key:string;body:string;payload:unknown}>
export type CalcPendingRun={
  owner:string;gid:string;payload:CalcSessionPayload;wire:FrozenCalcWrite;enqueue:boolean;
  questions:CalcQuestion[];answers:CalcAnswer[];result:CalcResult;
  kind:CalculationKindId|null;size:SessionSize;customCount:number;customSpec:CustomSpec;customTitle:string;keyboardMode:KeyboardMode;
  activeReplay?:ReplayBatch;replayQueue:ReplayBatch[];replayTotal:number;
  saving:boolean;error:string;confirmed:boolean
}
export type CalcPendingDeletion={wire:FrozenCalcWrite;saving:boolean;error:string}

const runs=shallowReactive(new Map<string,CalcPendingRun>())
const deletions=shallowReactive(new Map<string,CalcPendingDeletion>())
const deletionKey=(owner:string,gid:string)=>JSON.stringify([owner,gid])
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T

// Fixed UTF-8 JSON and idempotency key are captured exactly once. No storage of
// this body in localStorage, sessionStorage, IndexedDB or ordinary Web state.
export function freezeCalcWrite(owner:string,gid:string,payload:unknown,baseRev=0):FrozenCalcWrite{
  const frozen=copy(payload)
  return Object.freeze({owner,gid,baseRev,key:'calc:'+gid+':'+baseRev,payload:frozen,
    body:JSON.stringify({items:[{entity:'calc_session',gid,op:'upsert',baseRev,payload:frozen}]})})
}
export function pendingCalcRun(owner:string):CalcPendingRun|undefined{return runs.get(owner)}
export function keepCalcRun(value:CalcPendingRun):CalcPendingRun{
  const run=reactive(copy(value)) as CalcPendingRun
  // The body string is authoritative; UI fields are copies, not mutable wire payload.
  run.wire=value.wire
  runs.set(value.owner,run);armUnload();return run
}
export function dropCalcRun(owner:string,expected:CalcPendingRun){
  if(runs.get(owner)===expected)runs.delete(owner)
}
export function pendingCalcDeletions(owner:string):CalcPendingDeletion[]{
  return [...deletions.values()].filter(x=>x.wire.owner===owner)
}
export function keepCalcDeletion(owner:string,gid:string,baseRev:number,now=Date.now()):CalcPendingDeletion{
  const key=deletionKey(owner,gid),existing=deletions.get(key)
  if(existing)return existing
  const item=reactive({wire:freezeCalcWrite(owner,gid,{schemaVersion:1,deletedAt:now},baseRev),saving:false,error:''}) as CalcPendingDeletion
  deletions.set(key,item);armUnload();return item
}
export function dropCalcDeletion(item:CalcPendingDeletion){
  const key=deletionKey(item.wire.owner,item.wire.gid)
  if(deletions.get(key)===item)deletions.delete(key)
}
export function pendingCalcCount(owner:string):number{
  const run=runs.get(owner)
  return (run&&!run.confirmed?1:0)+pendingCalcDeletions(owner).length
}
// Owner-scoped recovery guard is registered once, never left as a stale component closure.
registerRecoveryPending(pendingCalcCount)
let armed=false
function armUnload(){
  if(armed||typeof window==='undefined')return
  armed=true
  window.addEventListener('beforeunload',event=>{
    if([...runs.values()].some(r=>!r.confirmed||r.replayQueue.length>0)||deletions.size>0){
      event.preventDefault();event.returnValue=''
    }
  })
}
