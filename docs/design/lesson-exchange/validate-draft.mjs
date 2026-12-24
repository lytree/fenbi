// 设计样例验证器，非生产导入器；无文件解压、网络、数据库或账号调用。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { parseQText } from '../../../tools/contracts/qtext.mjs'

const dir=path.dirname(fileURLToPath(import.meta.url))
const require=createRequire(new URL('../../../tools/contracts/package.json',import.meta.url))
const Ajv2020=require('ajv/dist/2020.js').default
const read=name=>JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'))
const check=new Ajv2020({allErrors:true,strict:false}).compile(read('lesson-exchange-v1.schema.json'))
const context=read('question-context.sample.json')
const images=read('fixtures/image-manifest.json')
const bytes=fs.readFileSync(path.join(dir,'fixtures/image.png'))
const sources={single:read('example-single.fblesson.json'),paper:read('example-paper.fblesson.json'),image:images}
const extension={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}

function imageNodes(value,found=[]){
  if(!value||typeof value!=='object')return found
  if(value.type==='image'&&typeof value.src==='string')found.push(value.src)
  for(const v of Object.values(value))imageNodes(v,found)
  return found
}
function hasMime(data,mime){
  if(mime==='image/png') return data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
  if(mime==='image/jpeg')return data[0]===255&&data[1]===216&&data[2]===255
  if(mime==='image/webp')return data.toString('ascii',0,4)==='RIFF'&&data.toString('ascii',8,12)==='WEBP'
  return false
}
function validateDraft(p,mode,assetBytes){
  if(!check(p))return ['SCHEMA_INVALID']
  const errors=new Set(),qs=new Set(),declared=new Map(),refs=new Set()
  let total=Buffer.byteLength(JSON.stringify(p),'utf8')
  if(total>16*1024*1024)errors.add('MANIFEST_SIZE')
  if(mode==='json'&&p.assets.length)errors.add('ASSETS_IN_JSON')
  for(const a of p.assets){
    if(declared.has(a.sha256))errors.add('ASSET_DUPLICATE')
    declared.set(a.sha256,a)
    if(a.path!=='assets/'+a.sha256+'.'+extension[a.mime])errors.add('ASSET_PATH')
    total+=a.byteLength
    const data=assetBytes.get(a.sha256)
    if(!data){errors.add('ASSET_MISSING');continue}
    if(data.length!==a.byteLength)errors.add('ASSET_BYTES')
    if(createHash('sha256').update(data).digest('hex')!==a.sha256)errors.add('ASSET_HASH')
    if(!hasMime(data,a.mime))errors.add('ASSET_MIME')
  }
  if(total>200*1024*1024)errors.add('PACKAGE_SIZE')
  for(const l of p.lessons){
    if(qs.has(l.questionGid))errors.add('QUESTION_DUPLICATE')
    qs.add(l.questionGid)
    if(p.scope.kind==='question'&&p.scope.questionGid!==l.questionGid)errors.add('QUESTION_SCOPE')
    const q=context[l.questionGid]
    if(!q)errors.add('UNKNOWN_QUESTION')
    if(p.scope.kind==='paper'&&q&&q.paperGid!==p.scope.paperGid)errors.add('PAPER_SCOPE')
    if(/^0{64}$/.test(l.contentVersion))errors.add('PLACEHOLDER_FINGERPRINT')
    if(q&&q.contentVersion!==l.contentVersion)errors.add('CONTENT_MISMATCH')
    const ids=new Set()
    let chars=0
    for(const s of l.steps){
      if(ids.has(s.stepId))errors.add('STEP_DUPLICATE')
      ids.add(s.stepId)
      chars+=s.title.length+s.text.length+s.script.length
      if(s.optionKey&&q&&!q.optionKeys.includes(s.optionKey))errors.add('OPTION_REF')
      for(const text of [s.text,s.script])for(const src of imageNodes(parseQText(text))){
        const match=/^asset:sha256:([0-9a-f]{64})$/.exec(src)
        if(!match){errors.add('IMAGE_REF_INVALID');continue}
        refs.add(match[1])
        if(!declared.has(match[1]))errors.add('ASSET_UNKNOWN')
      }
    }
    if(chars>20000)errors.add('SCRIPT_CHARS')
    // 此处估算现有服务端载荷；正式适配必须对转换后的媒体引用再次计算。
    const exportedScript={version:l.scriptVersion,questionId:l.questionGid,contentVersion:l.contentVersion,updatedAt:p.exportedAt,steps:l.steps}
    if(Buffer.byteLength(JSON.stringify(exportedScript),'utf8')>100*1024)errors.add('SCRIPT_BYTES')
  }
  for(const sha of declared.keys())if(!refs.has(sha))errors.add('ASSET_UNUSED')
  return [...errors].sort()
}
const get=(obj,key)=>key.split('.').reduce((v,k)=>v[k],obj)
function modify(obj,change){
  const parts=change.path.split('.'),field=parts.pop()
  let target=obj
  for(const k of parts)target=target[k]
  target[field]=structuredClone('copy' in change?get(obj,change.copy):change.value)
}
let passed=0
for(const v of read('validation-vectors.json')){
  const sample=structuredClone(sources[v.source])
  for(const change of v.changes??[])modify(sample,change)
  const result=validateDraft(sample,v.mode??(v.source==='image'?'zip':'json'),new Map([[images.assets[0].sha256,bytes]]))
  for(const error of v.errors)assert.ok(result.includes(error),v.id+': expected '+error+'; got '+result.join(','))
  if(v.errors.length===0)assert.deepEqual(result,[],v.id)
  ++passed
  console.log('PASS',v.id,result.length?result.join(','):'valid')
}
console.log(`${passed} lecture exchange draft vectors passed. No production import performed.`)
