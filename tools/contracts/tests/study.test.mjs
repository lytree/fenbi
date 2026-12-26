import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import Ajv2020 from 'ajv/dist/2020.js'

const load = name => JSON.parse(readFileSync(new URL('../' + name, import.meta.url), 'utf8'))
const vectors = load('study-vectors.json')
const validate = new Ajv2020({strict:true, strictRequired:false, allowUnionTypes:true}).compile(load('study-v1.schema.json'))
for (const v of vectors.sessions) test('study v1: ' + v.id, () => {
  assert.equal(validate(v.payload), v.valid, JSON.stringify(validate.errors))
})
test('study-v1 timeout rule and date boundary', () => {
  for (const v of vectors.rules.timeout) assert.equal(v.durationMs !== null && v.targetMs > 0 && v.durationMs > v.targetMs, v.over)
  for (const v of vectors.rules.day) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:v.zoneId,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(v.finishedAt).map(x=>[x.type,x.value]))
    assert.equal([p.year,p.month,p.day].join('-'), v.day)
  }
})
test('future pace/contrast rule examples', () => {
  for(const v of vectors.rules.pace) { const sum = v.segments.reduce((s,x)=>({...s,[x.module]:(s[x.module]||0)+x.durationMs,activeMs:s.activeMs+x.durationMs}),{activeMs:0});assert.deepEqual(sum,v.expected) }
  for(const v of vectors.rules.contrast) assert.deepEqual({correct:v.answerId===v.selectedId,confusionKey:v.answerId+'→'+v.selectedId,snapshotRev:v.contentRev},v.expected)
})

test('reserved models compile but are not M1 advertised entities', () => {
  const ajv = new Ajv2020({strict:true,strictRequired:false,allowUnionTypes:true,validateFormats:false})
  ajv.addSchema(load('study-v1.schema.json'))
  const check = ajv.compile(load('study-reserved-v1.schema.json'))
  const gid = '497ca83e-e799-48e3-9fca-9367b439f811'
  const entries = [
    {entity:'study_plan',gid,payload:{schemaVersion:1,enabled:true,zoneId:'Asia/Shanghai',effectiveDay:'2026-12-26',weekdayTargets:{exam:20,calc:10,contrast:5,redo:5},weekendTargets:{exam:40,calc:20,contrast:10,redo:10}}},
    {entity:'pace_profile',gid,payload:{schemaVersion:1,name:'示例控时',warningSec:60,sections:[{key:'A',name:'A模块',budgetSec:10}]}},
    {entity:'pace_result',gid,payload:{schemaVersion:1,profileSnapshot:{schemaVersion:1,name:'示例',warningSec:60,sections:[{key:'A',name:'A模块',budgetSec:10}]},questionMap:[{position:0,questionGid:'q1',sectionKey:'A'}],activeMs:1200,navigationMs:0,itemTimes:[{position:0,questionGid:'q1',durationMs:1200}]}},
    {entity:'contrast_session',gid,payload:{schemaVersion:1,finishedAt:1798301100000,source:'workspace',groupGid:gid,contentRev:3,items:[{itemId:gid,wordId:'word-a',mode:'choice',correctId:'word-a',selectedId:'word-b',durationMs:1000,snapshot:{stem:'合成样例'}}]}},
  ]
  for (const entry of entries) {
    assert.equal(check(entry),true,JSON.stringify(check.errors))
    assert.ok(!vectors.capability.entities.includes(entry.entity))
  }
})
test('history summaries never count skipped or ungraded answers as incorrect', () => {
  for(const v of vectors.rules.history) {
    const p = vectors.sessions.find(s=>s.id===v.sessionId).payload
    const answered=p.items.filter(i=>i.input!==null)
    const graded=answered.filter(i=>i.correct!==null)
    const correct=graded.filter(i=>i.correct===true).length
    const durationKnown=p.items.every(i=>i.durationMs!==null)
    assert.deepEqual({items:p.items.length,answered:answered.length,graded:graded.length,correct,accuracy:graded.length?Math.round(correct*100/graded.length):0,durationKnown,gradeAvailable:durationKnown&&p.items.length===graded.length},v.expected)
  }
})
