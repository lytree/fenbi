import type {PaperSetInfo, SetPaperInfo} from '../../types'
import type {LearningRecordSummary} from './learning-api'
import {setTree} from '../editor/suite-tree'

export interface PracticeProgress {answered:number; total:number; recent?:boolean}

/** Record counts are actual attempt counts, not a proficiency level or cumulative question history. */
export function paperPracticeProgress(paper:SetPaperInfo,record:LearningRecordSummary|undefined,recordsComplete:boolean):PracticeProgress|undefined {
  if(record&&Number.isSafeInteger(record.total)&&record.total>0&&Number.isSafeInteger(record.answered)&&record.answered>=0&&record.answered<=record.total){
    return {answered:record.answered,total:record.total,recent:record.total!==paper.questionCount}
  }
  if(!record&&recordsComplete&&Number.isSafeInteger(paper.questionCount)&&paper.questionCount>0){
    return {answered:0,total:paper.questionCount}
  }
}

/** Full descendant summary only if every direct paper and its comparable whole-paper count is known. */
export function suitePracticeProgress(sets:PaperSetInfo[],recordOf:(paper:SetPaperInfo)=>LearningRecordSummary|undefined,recordsComplete:boolean){
  const result=new Map<number,PracticeProgress>()
  const visit=(node:ReturnType<typeof setTree>[number]):PracticeProgress|undefined=>{
    const children=node.children.map(visit)
    const papers=node.set.papers??[]
    if(!recordsComplete||children.some(v=>!v)||papers.length!==node.set.paperCount)return
    let answered=0,total=0
    for(const p of papers){
      if(p.questionCount===0){if(recordOf(p))return;continue}
      const value=paperPracticeProgress(p,recordOf(p),recordsComplete)
      if(!value||value.recent)return
      answered+=value.answered;total+=value.total
    }
    for(const child of children){answered+=child!.answered;total+=child!.total}
    const progress={answered,total}
    if(total>0)result.set(node.set.id,progress)
    return progress
  }
  setTree(sets,false).forEach(visit)
  return result
}
