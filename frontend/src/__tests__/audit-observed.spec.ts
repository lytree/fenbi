import { describe, it, expect } from 'vitest'
import { judgeOne,newResponse } from '../features/exam/exam'
import { blankQuestion } from '../store'
import { gradeSuggestion } from '../features/editor/grading-evidence'
import { scoringBasisLabel, referenceAnswerFallback } from '../shared/domain/spec'
describe('跨端评分审计回归',()=>{
  it('多选少选默认不得分',()=>{
    const q=blankQuestion('multi');q.answer='A,C';q.score=4;
    const r=newResponse(q);r.text='A';
    expect(judgeOne(q,r).earned).toBe(0);
    expect(judgeOne(q,r,{multiPartial:true}).earned).toBe(2);
    expect(judgeOne(q,r,{multiPartial:false}).earned).toBe(0);
  })
  it('只有完整量表的主观题也进入待评',()=>{
    const q=blankQuestion('subjective');q.answer='';q.keywords='';q.score=10;
    q.gradingJson={mode:'rubric',rubric:[{id:'p1',text:'提炼要点',maxScore:10}]};
    const r=newResponse(q);r.text='提炼要点';
    const result=judgeOne(q,r);expect(result.pending).toBe(false);expect(result.pendingReview).toBe(true)
  })
  it('Web V2 解析拒绝与证据合计不一致的建议总分',()=>{
    const p={id:'p1',text:'站点',maxScore:5,score:1,status:'partial',quote:'原文',start:0,end:2,reason:'部分命中'}
    expect(gradeSuggestion({schemaVersion:2,advisoryOnly:true,suggestedScore:99,fullScore:5,evidence:[p]})).toBeNull()
  })
})

it('labels complete rubric-only items correctly even with a numeric editor string score', () => {
  const q = blankQuestion('subjective')
  q.score = '10'
  q.answer = ''
  q.gradingJson = {mode:'rubric',rubric:[{id:'p',text:'要点',maxScore:10}]}
  expect(scoringBasisLabel(q)).toBe('评分量表')
  expect(referenceAnswerFallback(q)).toBe('按评分量表评阅')
  q.score = '9'
  expect(scoringBasisLabel(q)).toBe('人工评阅')
})
