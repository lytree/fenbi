import {describe,expect,it} from 'vitest'
import {paperPracticeProgress,suitePracticeProgress} from '../features/learning/catalog-practice-progress'
import type {PaperSetInfo,SetPaperInfo} from '../types'
import type {LearningRecordSummary} from '../features/learning/learning-api'
const paper=(id:number,questionCount:number):SetPaperInfo=>({id,name:String(id),questionCount,missingAnswers:0})
const rec=(answered:number,total:number)=>({answered,total} as LearningRecordSummary)
const set=(id:number,parentId:number,papers:SetPaperInfo[],archived=false):PaperSetInfo=>({id,parentId,title:String(id),source:'',paperCount:papers.length,questionCount:papers.reduce((n,p)=>n+p.questionCount,0),missingAnswers:0,editable:false,archived,papers})
describe('试卷目录真实练习进度',()=>{
  it('仅展示真实记录，完整记录列表中没有记录才可标作零；局部记录用最近作答',()=>{
    expect(paperPracticeProgress(paper(1,30),rec(7,30),false)).toEqual({answered:7,total:30,recent:false})
    expect(paperPracticeProgress(paper(1,30),rec(4,10),true)).toEqual({answered:4,total:10,recent:true})
    expect(paperPracticeProgress(paper(1,30),undefined,false)).toBeUndefined()
    expect(paperPracticeProgress(paper(1,30),undefined,true)).toEqual({answered:0,total:30})
    expect(paperPracticeProgress(paper(1,30),rec(31,30),true)).toBeUndefined()
  })
  it('父套卷包含真实子孙并去除归档; 缺少试卷或不可比范围不造进度',()=>{
    const sets=[set(1,0,[paper(1,30)]),set(2,1,[paper(2,20)]),set(3,1,[paper(3,100)],true)]
    const value=suitePracticeProgress(sets,p=>p.id===1?rec(7,30):undefined,true)
    expect(value.get(1)).toEqual({answered:7,total:50})
    expect(value.get(2)).toEqual({answered:0,total:20})
    expect(value.has(3)).toBe(false)
    expect(suitePracticeProgress(sets,()=>undefined,false).size).toBe(0)
    expect(suitePracticeProgress(sets,p=>p.id===1?rec(4,10):undefined,true).has(1)).toBe(false)
    expect(suitePracticeProgress([{...sets[0],paperCount:2}],()=>undefined,true).has(1)).toBe(false)
  })
})
