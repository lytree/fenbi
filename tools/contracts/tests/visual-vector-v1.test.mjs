import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Ajv2020 from 'ajv/dist/2020.js'
const read=name=>JSON.parse(readFileSync(new URL('../'+name,import.meta.url),'utf8'))
const check=new Ajv2020({allErrors:true,strict:true}).compile(read('visual-vector-v1.schema.json'))
const fixture=()=>structuredClone(read('visual-vector-vectors.json').scene)
test('manual scene schema and forbidden executable/assets fields',()=>{
  assert.equal(check(fixture()),true)
  for(const mut of [
    s=>s.script='alert(1)',s=>s.elements[0].href='https://outside.test/asset.svg',
    s=>s.assetHashes=['abc'],s=>s.steps[0].operation='eval',
    s=>s.elements[0].points[0].x=2,s=>delete s.elements[0].center.y,
    s=>s.groups[0].allowedOperations=['translate','translate'],s=>s.questionRev=0,
  ]){const s=fixture();mut(s);assert.equal(check(s),false,JSON.stringify(check.errors))}
})
