import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..','..');
const src=path.join(root,'tools/qa/fenbi-subject-samples.json');
const assets=path.join(root,'app/src/androidTest/assets/fenbi-subject-samples.json');
const raw=fs.readFileSync(src); const f=JSON.parse(raw);
const v=f.samples.map(s=>{const pending=s.type==='subjective';const kind=pending?'subjective':s.responseSpec.kind;const payload=s.structuredAnswer??s.user;return {id:'subject_design_'+s.id,question:{type:s.type,answer:s.reference,score:s.score,responseJson:s.responseSpec},response:{text:typeof payload==='string'?s.user:'',kind,payload,...(kind==='order'?{summary:payload.join(',')}:kind==='match'||kind==='blanks'?{summary:s.user}:{})},policy:{multiPartial:false,fillPartial:false,matchPartial:false,orderPartial:false},expected:{status:pending?'pending_review':'correct',correct:!pending,partial:false,pending:false,pendingReview:pending,earned:pending?0:s.score}}});
assert.equal(f.samples.length,25); assert.equal(new Set(f.samples.map(s=>s.id)).size,25);
const catalog=path.join(root,'tools/contracts/answer-vectors.json'); const original=fs.readFileSync(catalog,'utf8');const parsed=JSON.parse(original);
if(process.argv.includes('--generate')){const last=original.lastIndexOf(']');assert(last>0);const old=parsed.cases.filter(x=>x.id.startsWith('subject_design_'));const start=old.length?original.indexOf(',\n    {"id":"subject_design_'):last;assert(start>0);if(old.length){assert.equal(old.length,25);assert.deepEqual(parsed.cases.slice(-old.length),old)}fs.writeFileSync(catalog,original.slice(0,start).trimEnd()+',\n'+v.map(x=>'    '+JSON.stringify(x)).join(',\n')+'\n  '+original.slice(last));fs.writeFileSync(assets,raw);}
else {assert.deepEqual(JSON.parse(fs.readFileSync(catalog)).cases.filter(x=>x.id.startsWith('subject_design_')),v);assert.equal(Buffer.compare(fs.readFileSync(assets),raw),0);}
console.log('25 design fixture IDs, shared contract vectors and test-only Android asset match');
