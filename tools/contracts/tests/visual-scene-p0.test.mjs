import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Ajv2020 from 'ajv/dist/2020.js'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const api=require('../../experiments/visual-review-p0/assets/visual-review-p0/scene.js')
const sample=require('../../experiments/visual-review-p0/assets/visual-review-p0/fixture.js')
const schema=JSON.parse(readFileSync(new URL('../visual-scene-p0.schema.json',import.meta.url),'utf8'))
const schemaCheck=new Ajv2020({allErrors:true,strict:true}).compile(schema)
const clone=()=>JSON.parse(JSON.stringify(sample))
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`)
const distance=(a,b)=>Math.sqrt(a.reduce((n,x,i)=>n+(x-b[i])**2,0))
const key=p=>p.map(v=>Math.round(v*1000)).join(',')
test('fixture passes syntax and semantic validation and exact question version',()=>{
 assert.equal(schemaCheck(sample),true)
 assert.deepEqual(api.validateScene(sample),{ok:true,code:'OK'})
 assert.equal(api.matchesQuestion(sample,{gid:'synthetic-cube',rev:1}),true)
 assert.equal(api.matchesQuestion(sample,{gid:'synthetic-cube',rev:2}),false)
 assert.equal(api.matchesQuestion(sample,{gid:'other',rev:1}),false)
})
test('unfolded centroids match net grid; closed cube has six centres, 12 shared edges and 8 vertices',()=>{
 const open=api.foldScene(sample,0)
 for(const f of open)assert.deepEqual(f.center,sample.faces.find(x=>x.id===f.id).id==='F1'?[0,0,0]:
   [sample.faces.find(x=>x.id===f.id).x,sample.faces.find(x=>x.id===f.id).y,0])
 const full=api.foldScene(sample,1)
 const vertices=new Set(),edges=new Map()
 for(const f of full)f.vertices.forEach((p,i)=>{
  vertices.add(key(p))
  const e=[key(p),key(f.vertices[(i+1)%4])].sort().join('|')
  edges.set(e,(edges.get(e)||0)+1)
 })
 assert.equal(vertices.size,8);assert.equal(edges.size,12)
 assert.ok([...edges.values()].every(v=>v===2))
 assert.equal(new Set(full.map(f=>key(f.center))).size,6)
 assert.equal(new Set(full.map(f=>key(f.normal))).size,6)
 assert.equal(key(full.find(f=>f.id==='F6').center),'0,0,1000')
})
test('hinges remain coincident through 101 fold states; square and direction marks remain rigid',()=>{
 const before=JSON.stringify(sample)
 const initial=api.foldScene(sample,0)
 for(let step=0;step<=100;step++){
    const faces=api.foldScene(sample,step/100)
    for(const face of faces){
      const original=initial.find(f=>f.id===face.id)
      for(let i=0;i<4;i++)near(distance(face.vertices[i],face.vertices[(i+1)%4]),1)
      for(let i=0;i<face.arrow.length;i++)near(distance(face.arrow[i],face.arrow[(i+1)%7]),distance(original.arrow[i],original.arrow[(i+1)%7]))
      const f=sample.faces.find(f=>f.id===face.id)
      if(f.parent!==null){
        const parent=faces.find(candidate=>candidate.id===f.parent)
        assert.equal(face.vertices.filter(p=>parent.vertices.some(q=>distance(p,q)<1e-7)).length,2)
      }
    }
 }
 assert.equal(JSON.stringify(sample),before)
})
test('arrow headings are preserved: each quarter turn uses proper local rotation; opposing arrows not mirrored',()=>{
 const unfolded=api.foldScene(sample,0), folded=api.foldScene(sample,1)
 const heading=f=>f.arrow[4].map((v,i)=>v-f.center[i])
 // F1 arrow is +Y. F2 arrow turned quarter left is -X.
 assert.equal(key(heading(unfolded[0])),'0,340,0')
 assert.equal(key(heading(unfolded[1])),'-340,0,0')
 // Folding F2 around +Y maps its -X heading to -Z; no reflection.
 assert.equal(key(heading(folded[1])),'0,0,-340')
 // Full F6 arrow points -Y after two quarter folds.
 assert.equal(key(heading(folded[5])),'0,-340,0')
})
test('schema and semantic validators reject executable and external references, malformed and degenerate geometry',()=>{
 const invalid=[
  s=>s.extra='<script>',s=>s.schemaVersion=2,s=>s.assetHashes=['https://invalid.local/a'],
  s=>s.questionRev=0,s=>s.sceneRev=1.5,s=>s.sceneId='../../escaped',s=>s.faces[1].id='F1',
  s=>s.faces[1].x=0,s=>s.faces[1].parent='missing',
  s=>s.faces[4].arrowQuarterTurn=4,s=>s.faces[2].parent='F6',
  s=>{s.faces[5].x=1;s.faces[5].y=1},
 ]
 for(const mutate of invalid){
  const s=clone();mutate(s);assert.equal(api.validateScene(s).ok,false);assert.throws(()=>api.foldScene(s,.5))
 }
 const bad=clone();bad.faces=[
  {id:'A',x:0,y:0,parent:null,arrowQuarterTurn:0},
  {id:'B',x:1,y:0,parent:'A',arrowQuarterTurn:0},
  {id:'C',x:2,y:0,parent:'B',arrowQuarterTurn:0},
  {id:'D',x:3,y:0,parent:'C',arrowQuarterTurn:0},
  {id:'E',x:4,y:0,parent:'D',arrowQuarterTurn:0},
  {id:'F',x:5,y:0,parent:'E',arrowQuarterTurn:0},
 ]
 assert.equal(schemaCheck(bad),true);assert.equal(api.validateScene(bad).code,'NOT_CLOSED_CUBE')
 assert.throws(()=>api.foldScene(sample,-.01));assert.throws(()=>api.foldScene(sample,Infinity))
})
test('review policy is closed by default and cannot open editable answer, partial exam or unknown modes',()=>{
 const cases=[
  [null,false],[{},false],[{context:'practice',answerConfirmed:true},false],
  [{context:'practice',answerConfirmed:true,answerEditable:true},false],
  [{context:'practice',answerConfirmed:false,answerEditable:false},false],
  [{context:'practice',answerConfirmed:true,answerEditable:false},true],
  [{context:'specialty',answerConfirmed:true,answerEditable:false},true],
  [{context:'exam',answerConfirmed:true,attemptSubmitted:false,answerEditable:false},false],
  [{context:'exam',attemptSubmitted:true,answerEditable:true},false],
  [{context:'exam',attemptSubmitted:true,answerEditable:false},true],
  [{context:'unknown',answerConfirmed:true,attemptSubmitted:true,answerEditable:false},false],
 ]
 cases.forEach(([state,want])=>assert.equal(api.canReviewVisual(state),want))
})
test('crop and transform use original normalized coordinates; flips happen before rotation; outside crop clipped',()=>{
 const crop=[.25,.25,.75,.75],before=crop.slice()
 const p=api.transformPoint([.25,.25],crop,1,true,false)
 assert.deepEqual(p,[1,1]);assert.deepEqual(api.transformPoint([0,0],crop,0,false,false),null)
 assert.deepEqual(crop,before)
 assert.throws(()=>api.transformPoint([.5,.5],[.6,.2,.3,.9],0,false,false))
 assert.throws(()=>api.transformPoint([.5,.5],crop,4,false,false))
})
