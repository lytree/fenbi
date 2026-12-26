import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {PaceTimer,paceSectionTotals,paceWarning,paceOverTarget} from '../pace-timer.mjs'
const v=JSON.parse(readFileSync(new URL('../study-pace-vectors.json',import.meta.url),'utf8'))
test('M4 monotonic timer conserves exact item + navigation, excluding background',()=>{
 const s=v.scenario, t=new PaceTimer()
 for(const step of s.steps)t.transition(step.target,step.at)
 assert.deepEqual(t.snapshot(14000),s.expected)
 assert.deepEqual(paceSectionTotals(t.checkpoint(14000).itemTimes,s.map,s.sections),s.sectionTotals)
 const restored=new PaceTimer(t.checkpoint(14000))
 assert.deepEqual(restored.snapshot(42),s.expected)
 restored.transition(0,42); restored.transition(null,642)
 assert.equal(restored.snapshot(100000).activeMs,4600)
})
test('M4 warnings are once per threshold; directly skipping two reports zero',()=>{
 for(const x of v.warning)assert.equal(paceWarning(x.previous,x.remaining,x.budgetSec,x.warningSec).alarm,x.expected)
 const first=paceWarning(15000,9000,20,10)
 assert.equal(paceWarning(15000,8000,20,10,first.state).alarm,null)
 const second=paceWarning(9000,-50,20,10,first.state)
 assert.equal(second.alarm,'zero')
 assert.equal(paceWarning(1000,-50,20,10,second.state).alarm,null)
})
test('M4 exact rational item threshold',()=>{for(const x of v.threshold)assert.equal(paceOverTarget(x.durationMs,x.budgetSec,x.count),x.expected)})
test('M4 persisted checkpoint rejects monotonic reversal and invalid position map',()=>{
 const t=new PaceTimer();t.transition(0,1000)
 assert.throws(()=>t.checkpoint(999));assert.throws(()=>paceSectionTotals({0:1},[{position:1,sectionKey:'A'}],[{key:'A'}]))
})


test('M4 submillisecond transitions conserve quantized total',()=>{const t=new PaceTimer();t.transition(0,0);t.transition(1,0.6);t.transition(0,1.2);t.transition(1,1.8);t.transition(null,2.4);assert.equal(t.snapshot(10).activeMs,2)})
