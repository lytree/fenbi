export interface PaceReportPayload {
  schemaVersion:1; recordGid:string; activeMs:number|null; navigationMs:number|null
  profileSnapshot:{schemaVersion:1;sections:readonly {key:string;name:string;budgetSec:number}[]}
  questionMap:readonly {position:number;questionGid:string;sectionKey:string}[]
  itemTimes:readonly {position:number;questionGid:string;durationMs:number|null}[]
}
export interface PaceLatestAnswer {
  position:number;questionGid:string;answered:boolean|null;
  correct?:boolean|null;partial?:boolean;pending?:boolean;pendingReview?:boolean;rev?:number|null
}
export interface PaceReportParent {recordGid:string;deleted?:boolean;answers:readonly PaceLatestAnswer[]}
export type PaceGrade='correct'|'wrong'|'partial'|'pending'|'unanswered'|'missing'
export interface PaceReportRow {
  position:number;number:number;questionGid:string;sectionKey:string;
  durationMs:number|null;overTime:boolean|null;answered:boolean|null;grade:PaceGrade
}
export interface PaceReportSection {
  key:string;name:string;budgetMs:number;actualMs:number|null;knownMs:number;remainingMs:number|null
  questionCount:number;answeredCount:number;gradedCount:number;correctRate:number|null
  correctNormal:number[];correctOvertime:number[];wrongNormal:number[];wrongOvertime:number[]
  unanswered:number[];pending:number[];partial:number[];missingAnswer:number[]
  unknownTime:number[];overtime:number[];rows:PaceReportRow[]
}
export interface PaceExamReport {recordGid:string;activeMs:number|null;navigationMs:number|null;sections:PaceReportSection[]}
export function buildPaceReport(result:PaceReportPayload|{schemaVersion:1;deletedAt:number}|null|undefined,
  parent:PaceReportParent|null|undefined):PaceExamReport|null
