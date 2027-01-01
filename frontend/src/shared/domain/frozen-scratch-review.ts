import type {LearningAnswer,LearningRecord} from '../../features/learning/learning-model'

/** Only the already-loaded ordinary Web submitted response; never query a draft or synthesize scratch. */
export function frozenScratchReview(record:LearningRecord|null,answer:LearningAnswer):string|null{
 if(!record||!['done','submitted'].includes(record.status)||record.submittedAt<=0||!['exam','practice'].includes(record.mode)||record.scope!=='paper'||record.sourceKey||!record.clientSessionId||!record.paperGid)return null
 if(record.gid!==`web-${record.clientSessionId.replace(/[^A-Za-z0-9_-]/g,'-')}`||record.submissionId&&record.submissionId!==record.clientSessionId||record.gradingVersion!=='web-local-v1')return null
 if(!answer.gid||!Number.isSafeInteger(answer.position)||answer.position<0)return null
 const matches=record.answers.filter(row=>row.gid===answer.gid||row.position===answer.position)
 if(matches.length!==1)return null
 const a=matches[0]
 if(a.gid!==answer.gid||a.position!==answer.position||!a.hasSnapshot||a.gradingVersion!=='web-local-v1'||(a.privatePageCount??0)>0)return null
 let state=a.answerState
 try{if(typeof state==='string')state=JSON.parse(state)}catch{return null}
 if(!state||typeof state!=='object'||Array.isArray(state))return null
 const s=state as Record<string,unknown>,strings=(v:unknown)=>Array.isArray(v)&&v.every(x=>typeof x==='string')
 if(typeof s.text!=='string'||!strings(s.blanks)||!strings(s.order)||!s.pairs||typeof s.pairs!=='object'||Array.isArray(s.pairs)||Object.values(s.pairs).some(v=>typeof v!=='string'))return null
 return typeof s.scratch==='string'&&s.scratch.trim()&&s.scratch.length<=100_000?s.scratch:null
}