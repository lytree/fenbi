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
  invalid.questions[0].materialGids=['m-missing'];invalid.questions[0].rubric[0].maxCentipoints=invalid.questions[0].fullCentipoints+1
  assert.deepEqual(validateConfiguration(invalid),[{questionGid:'q1',field:'materialGids'},{questionGid:'q1',field:'rubric'}])
  for(const rubric of [undefined,[],p.questions[0].rubric]) for(const refs of [undefined,[],p.questions[0].referenceAnswers]) {
    const c=structuredClone(p);const q=c.questions[0];
    if(rubric===undefined)delete q.rubric;else q.rubric=rubric;
    if(refs===undefined)delete q.referenceAnswers;else q.referenceAnswers=refs;
    assert.equal(schema(c),true,JSON.stringify(schema.errors));
    assert.deepEqual(validateConfiguration(c),[]);
  }
  const partial=structuredClone(p);partial.questions[0].rubric=[{id:"partial",text:"参考要点",maxCentipoints:1}];assert.deepEqual(validateConfiguration(partial),[]);
  const malformed=structuredClone(p);malformed.questions[0].referenceAnswers=[" "];
  assert.deepEqual(validateConfiguration(malformed),[{questionGid:"q1",field:"referenceAnswers"}]);
  const paragraphs=structuredClone(p);paragraphs.materials[0].paragraphs=paragraphs.materials[0].paragraphIds.map(id=>({id,text:"Material body"}));
  assert.equal(schema(paragraphs),true,JSON.stringify(schema.errors));assert.deepEqual(validateConfiguration(paragraphs),[]);
  paragraphs.materials[0].paragraphs[0].id="wrong";assert.deepEqual(validateConfiguration(paragraphs),[{questionGid:null,field:"materials"}]);
  const application=structuredClone(p);application.questions[0].kind='application';application.questions[0].formatHint='通知标题、正文、落款、日期';
  assert.equal(schema(application),true,JSON.stringify(schema.errors));assert.deepEqual(validateConfiguration(application),[]);
  application.questions[0].formatHint=' '.repeat(4);assert.deepEqual(validateConfiguration(application),[{questionGid:'q1',field:'formatHint'}]);
  application.questions[0].formatHint='字'.repeat(501);assert.equal(schema(application),false);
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
