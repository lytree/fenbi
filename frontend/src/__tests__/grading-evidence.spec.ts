import { describe, expect, it } from 'vitest'
import { gradeSuggestion, rubricRows } from '../features/editor/grading-evidence'
describe('AI grading evidence compatibility',()=>{
  it('rejects legacy suggestions including old stored Android output',()=>{
    expect(gradeSuggestion({score:3,rubricHits:['a']})).toBeNull()
    expect(gradeSuggestion(JSON.stringify({schemaVersion:1,suggestedScore:0,covered:[],missing:['a']}))).toBeNull()
    expect(gradeSuggestion({score:'3'})).toBeNull()
  })
  it('keeps only valid evidence and stable rubric ids',()=>{
    const p={id:'p1',text:'要点',maxScore:5,score:3,status:'partial',quote:'原文',start:0,end:2,reason:'缺少解释'}
    expect(gradeSuggestion({schemaVersion:2,advisoryOnly:true,suggestedScore:3,fullScore:5,evidence:[p]})?.evidence).toEqual([p])
    expect(gradeSuggestion({schemaVersion:2,advisoryOnly:true,suggestedScore:3,fullScore:5,evidence:[p,{...p,score:6}]})).toBeNull()
    expect(rubricRows({rubric:[{id:'p1',text:'要点',maxScore:5}]})).toEqual([{id:'p1',text:'要点',maxScore:5}])
  })
})