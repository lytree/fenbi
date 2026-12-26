export type PaceTarget = number|'navigation'|null
export interface PaceCheckpoint {itemTimes:Record<string,number>;navigationMs:number}
export class PaceTimer {
 constructor(state?:PaceCheckpoint)
 transition(target:PaceTarget,now:number):void
 flush(now:number):void
 checkpoint(now:number):PaceCheckpoint
 snapshot(now:number):PaceCheckpoint & {activeMs:number}
}
export function paceSectionTotals(itemTimes:Record<string,number>,questionMap:{position:number;sectionKey:string}[],sections:{key:string}[]):Record<string,number>
export function paceWarning(previousRemainingMs:number,remainingMs:number,budgetSec:number,warningSec:number,seen?:{warning:boolean;zero:boolean}):{alarm:'warning'|'zero'|null;state:{warning:boolean;zero:boolean}}
export function paceOverTarget(durationMs:number|null,budgetSec:number,sectionQuestionCount:number):boolean|null
