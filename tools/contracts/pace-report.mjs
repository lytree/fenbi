import { paceOverTarget } from './pace-timer.mjs'

const integer=(x)=>Number.isSafeInteger(x)&&x>=0
const duration=(x)=>x===null||integer(x)
const text=(x)=>typeof x==='string'&&x.trim().length>0&&x.length<=160
const checkedAdd=(a,b)=>{const v=a+b;if(!integer(v))throw Error('pace duration overflow');return v}
const finiteRev=(r)=>integer(r)?r:0

// A current parent rating is never derived from questionGid alone. A duplicate exact
// position+gid uses the highest parent revision; conflicting ties are explicitly missing.
function gradeFor(answer) {
  if (!answer || typeof answer.answered!=='boolean') return {answered:null,grade:'missing'}
  if (!answer.answered) return {answered:false,grade:'unanswered'}
  if (answer.pending===true||answer.pendingReview===true) return {answered:true,grade:'pending'}
  if (answer.partial===true) return {answered:true,grade:'partial'}
  if (typeof answer.correct==='boolean') return {answered:true,grade:answer.correct?'correct':'wrong'}
  return {answered:true,grade:'missing'}
}
function latestFor(matches) {
  if (!matches.length) return gradeFor(null)
  const rev=Math.max(...matches.map(a=>finiteRev(a.rev)))
  const states=matches.filter(a=>finiteRev(a.rev)===rev).map(gradeFor)
  return states.every(s=>s.answered===states[0].answered&&s.grade===states[0].grade)?states[0]:gradeFor(null)
}

/**
 * Build a report from immutable timing + the latest parent rating. Missing/foreign/deleted
 * parent or tombstone result yields no report. All category arrays are zero-based positions;
 * row.number is one-based display. Never rejudge old content or synthesize missing time.
 * actualMs/remainingMs stay null if a module contains any unknown duration. knownMs is
 * informational only. correctRate is correct / answered-and-graded (partial counts in denominator).
 */
export function buildPaceReport(result,parent) {
  if(!result||'deletedAt'in result||!parent||parent.deleted||result.recordGid!==parent.recordGid) return null
  if(!text(result.recordGid)||result.schemaVersion!==1||!duration(result.activeMs)||!duration(result.navigationMs)||
    !Array.isArray(parent.answers)) throw Error('invalid pace report envelope')
  const profile=result.profileSnapshot
  if(!profile||profile.schemaVersion!==1||!Array.isArray(profile.sections)||!profile.sections.length||profile.sections.length>1000||
      !Array.isArray(result.questionMap)||!result.questionMap.length||result.questionMap.length>1000||
      !Array.isArray(result.itemTimes)||result.itemTimes.length!==result.questionMap.length)
    throw Error('invalid frozen pace map')
  const sections=new Map()
  for(const s of profile.sections) {
    if(!text(s.key)||!text(s.name)||!integer(s.budgetSec)||s.budgetSec<1||s.budgetSec>2147483647||sections.has(s.key))
      throw Error('invalid frozen section')
    sections.set(s.key,{section:s,questions:[]})
  }
  const map=new Map()
  for(const q of result.questionMap) {
    if(!integer(q.position)||q.position>=result.questionMap.length||map.has(q.position)||
      !text(q.questionGid)||!sections.has(q.sectionKey)) throw Error('invalid question map')
    map.set(q.position,q)
    sections.get(q.sectionKey).questions.push(q)
  }
  const times=new Map()
  for(const t of result.itemTimes) {
    if(!map.has(t.position)||times.has(t.position)||map.get(t.position).questionGid!==t.questionGid||
       !duration(t.durationMs)) throw Error('invalid frozen item time')
    times.set(t.position,t.durationMs)
  }
  let knownWhole=result.navigationMs??0
  let wholeKnown=result.navigationMs!==null
  for(const d of times.values()) {
    if(d===null)wholeKnown=false;else knownWhole=checkedAdd(knownWhole,d)
  }
  if(wholeKnown ? result.activeMs!==knownWhole : result.activeMs!==null&&result.activeMs<knownWhole)
    throw Error('pace duration mismatch')
  const latestAnswers=new Map()
  for(const a of parent.answers) {
    if(!a||!map.has(a.position)||map.get(a.position).questionGid!==a.questionGid) continue
    const list=latestAnswers.get(a.position)||[];list.push(a);latestAnswers.set(a.position,list)
  }
  const reportSections=[]
  for(const {section:s,questions} of sections.values()) {
    if(!questions.length)throw Error('empty frozen section')
    questions.sort((a,b)=>a.position-b.position)
    const budgetMs=s.budgetSec*1000
    const rows=questions.map(q=>{
      const durationMs=times.get(q.position)
      const grade=latestFor(latestAnswers.get(q.position)||[])
      return {
        position:q.position,number:q.position+1,questionGid:q.questionGid,sectionKey:s.key,
        durationMs,overTime:paceOverTarget(durationMs,s.budgetSec,questions.length),...grade
      }
    })
    const pos=(f)=>rows.filter(f).map(r=>r.position)
    const knownMs=rows.reduce((sum,r)=>checkedAdd(sum,r.durationMs??0),0)
    const actualMs=rows.some(r=>r.durationMs===null)?null:knownMs
    const gradedCount=rows.filter(r=>['correct','wrong','partial'].includes(r.grade)).length
    const correctCount=rows.filter(r=>r.grade==='correct').length
    reportSections.push({key:s.key,name:s.name,budgetMs,actualMs,knownMs,remainingMs:actualMs===null?null:budgetMs-actualMs,
      questionCount:rows.length,answeredCount:rows.filter(r=>r.answered===true).length,gradedCount,
      correctRate:gradedCount?correctCount/gradedCount:null,
      correctNormal:pos(r=>r.grade==='correct'&&r.overTime===false),
      correctOvertime:pos(r=>r.grade==='correct'&&r.overTime===true),
      wrongNormal:pos(r=>r.grade==='wrong'&&r.overTime===false),
      wrongOvertime:pos(r=>r.grade==='wrong'&&r.overTime===true),
      unanswered:pos(r=>r.grade==='unanswered'),pending:pos(r=>r.grade==='pending'),
      partial:pos(r=>r.grade==='partial'),missingAnswer:pos(r=>r.grade==='missing'),
      unknownTime:pos(r=>r.durationMs===null),overtime:pos(r=>r.overTime===true),rows})
  }
  return {recordGid:result.recordGid,activeMs:result.activeMs,navigationMs:result.navigationMs,sections:reportSections}
}
