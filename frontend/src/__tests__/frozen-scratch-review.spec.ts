import {describe,it,expect} from 'vitest'
import {frozenScratchReview} from '../shared/domain/frozen-scratch-review'
import type {LearningAnswer,LearningRecord} from '../features/learning/learning-model'
const answer=(extra:Partial<LearningAnswer>={}):LearningAnswer=>({gid:'q1',position:0,hasSnapshot:true,gradingVersion:'web-local-v1',answerState:{text:'A',blanks:[],pairs:{},order:[],scratch:'  2 + 2\n<em>4</em>  '},...extra} as LearningAnswer)
const record=(a=answer(),extra:Partial<LearningRecord>={}):LearningRecord=>({gid:'web-session',clientSessionId:'session',paperGid:'paper',status:'done',submittedAt:2,mode:'exam',scope:'paper',sourceKey:'',gradingVersion:'web-local-v1',answers:[a],...extra} as LearningRecord)
describe('already returned ordinary frozen scratch only',()=>{
 it('returns original plaintext from the exact completed answer, no draft fallback',()=>{
  const a=answer(),r=record(a);expect(frozenScratchReview(r,a)).toBe('  2 + 2\n<em>4</em>  ')
  const json=answer({answerState:JSON.stringify(a.answerState)});expect(frozenScratchReview(record(json),json)).toBe('  2 + 2\n<em>4</em>  ')
  const absent=answer({answerState:{text:'A',blanks:[],pairs:{},order:[]}});expect(frozenScratchReview(record(absent),absent)).toBeNull()
 })
 it('excludes old/incomplete, private/strict, ambiguous identity and malformed answers',()=>{
  const a=answer();for(const extra of [{status:'ongoing'},{submittedAt:0},{scope:'essay'},{scope:'math-timed-v1'},{sourceKey:'private-paper'},{gid:'other'},{submissionId:'other'},{gradingVersion:'server-judge-v1'},{answers:[a,answer({gid:'q2',position:0})]}])expect(frozenScratchReview(record(a,extra),a)).toBeNull()
  for(const bad of [answer({hasSnapshot:false}),answer({privatePageCount:1}),answer({gradingVersion:''}),answer({answerState:{scratch:'x'}}),answer({answerState:'{bad'}),answer({answerState:{text:'',blanks:[],pairs:{},order:[],scratch:['unexpected']}})])expect(frozenScratchReview(record(bad),bad)).toBeNull()
  expect(frozenScratchReview(record(a),answer({gid:'unrelated'}))).toBeNull()
 })
})