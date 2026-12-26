import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
const load = name => JSON.parse(readFileSync(new URL('../' + name, import.meta.url), 'utf8'))
const ajv = new Ajv2020({strict:true, strictRequired:false, allowUnionTypes:true})
addFormats(ajv)
const validate = ajv.compile(load('study-plan-v1.schema.json'))
const vectors = load('study-plan-vectors.json')
for (const v of vectors.plans) test('study plan: '+v.id, () => {
  assert.equal(validate(v.payload),v.valid,JSON.stringify(validate.errors))
})
test('M1 capability is a subset of M2 but unfiltered changes remain calc-only', () => {
  assert.equal(vectors.legacyCapability.scope,vectors.capability.scope)
  assert.deepEqual(vectors.changes.unfiltered,vectors.legacyCapability.entities)
  assert.deepEqual(vectors.capability.entityVersions.calc_session,[1])
  assert.deepEqual(vectors.capability.entityVersions.study_plan,[1])
  assert.deepEqual(vectors.changes.filteredPlan,['study_plan'])
})
test('M2 counting fixture retains independently versioned contributions', () => {
  const {targets,contributions,expected} = vectors.counting
  const counts=Object.fromEntries(Object.keys(targets).map(k=>[k,contributions.filter(x=>x.task===k).reduce((a,x)=>a+x.count,0)]))
  const active=Object.keys(targets).filter(k=>targets[k]>0)
  const done=active.filter(k=>counts[k]>=targets[k]).length
  const task=active.filter(k=>counts[k]<targets[k])[0]
  assert.deepEqual({counts,done,active:active.length,recommendation:{task,remaining:targets[task]-counts[task]}},expected)
})
