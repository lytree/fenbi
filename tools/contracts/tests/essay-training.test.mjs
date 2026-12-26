import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import Ajv2020 from 'ajv/dist/2020.js'
import {countWords,canReceive,canUseStudyTools,canGrade,defaultGradeMaterials,validateConfiguration} from '../essay-training.mjs'
const load=name=>JSON.parse(readFileSync(new URL('../'+name,import.meta.url),'utf8').replace(/^\uFEFF/,''))
const vectors=load('essay-training-vectors.json')
const schema=new Ajv2020({strict:true,strictRequired:false}).compile(load('essay-training-v1.schema.json'))
test('manual essay config P0 schema + link closure',()=>{
  const p=vectors.configuration
  assert.equal(schema(p),true,JSON.stringify(schema.errors))
  assert.deepEqual(validateConfiguration(p),[])
  const invalid=structuredClone(p)
  invalid.questions[0].materialGids=['m-missing'];invalid.questions[0].rubric[0].maxCentipoints=1
  assert.deepEqual(validateConfiguration(invalid),[{questionGid:'q1',field:'materialGids'},{questionGid:'q1',field:'rubric'}])
  const missing=structuredClone(p);delete missing.questions[0].kind
  assert.equal(schema(missing),false)
})
test('essay Unicode code points and strict cutoff / review gate',()=>{
  for(const v of vectors.wordCounts) assert.equal(countWords(v.text),v.expected)
  for(const v of vectors.receipt) assert.equal(canReceive(v.mode,v.submitted,v.now,v.deadline),v.expected)
  for(const v of vectors.tools) assert.equal(canUseStudyTools(v.mode,v.submitted),v.expected)
  for(const v of vectors.grade) assert.equal(canGrade(v.submitted,v.text,v.frozenPageCount),v.expected)
  for(const v of vectors.materialDefaults) assert.deepEqual(defaultGradeMaterials(vectors.configuration,vectors.configuration.questions.find(q=>q.gid===v.qid)),v.expected)
})
