import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import Ajv2020 from 'ajv/dist/2020.js'
import { contrastSemanticError, contrastCompleted, summarizeContrast } from '../contrast-review.mjs'
const load=n=>JSON.parse(readFileSync(new URL('../'+n,import.meta.url),'utf8'))
const validate=new Ajv2020({strict:true,strictRequired:false,allowUnionTypes:true}).compile(load('study-contrast-v1.schema.json'))
const v=load('study-contrast-vectors.json')
for(const x of v.cases){
  test('M5 wire shape and semantic: '+x.id,()=>{
    const shape=validate({entity:x.entity,gid:x.gid,payload:x.payload})
    assert.equal(shape,x.shapeValid,JSON.stringify(validate.errors))
    if(shape)assert.equal(contrastSemanticError(x.payload),x.valid?null:x.error)
  })
}
const portable=g=>{const {key,objectiveAccuracy,directions,...rest}=g;return {...rest,directions:directions.map(({latest,...d})=>d)}}
test('M5 directions stay separate; active assessment counts, skip/reveal does not',()=>{
  const {spaceKey,sessions,expectedV3,expectedV4,deletedSession}=v.scenario
  const rows=sessions.map(s=>({...s,spaceKey}))
  assert.equal(contrastCompleted(rows[0].payload),4)
  const stats=summarizeContrast([...rows,rows[0]])
  assert.deepEqual(portable(stats[0]),expectedV3)
  assert.deepEqual(portable(stats[1]),expectedV4)
  assert.equal(stats[0].objectiveAccuracy,1/3)
  assert.ok(stats[0].directions[0].latest.snapshot.options.some(o=>o.wordId==='word-b'))
  assert.ok(rows[1].payload.items.every(i=>!JSON.stringify(i).includes('word-b')))
  assert.deepEqual(summarizeContrast([...rows,{...deletedSession,spaceKey}]).map(portable),[expectedV4])
  assert.equal(summarizeContrast([...rows,{...rows[0],spaceKey:'other-space'}]).length,3)
})
