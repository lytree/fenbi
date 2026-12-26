import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {replayStats,replayState,replayRoots} from '../calc-replay.mjs'
const v=JSON.parse(readFileSync(new URL('../study-replay-vectors.json',import.meta.url),'utf8'))
for(const x of v.cases) test('M3 replay '+x.id,()=>assert.deepEqual(replayStats(x.items),x.expected))
test('M3 latest result preserves no-target and unknown-duration semantics',()=>{for(const x of v.reviewStates) assert.equal(replayState(x),x.expected)})
test('M3 replay roots are unique; skipped replay does not replace, deletion falls back',()=>{
 const root={gid:'a',payload:{finishedAt:1000,items:[{itemId:'i',input:'1',correct:false,durationMs:5001,targetMs:5000}]}}
 const retry={gid:'b',payload:{finishedAt:2000,sourceGid:'a',items:[{itemId:'j',originItemId:'i',input:'2',correct:true,durationMs:5000,targetMs:5000}]}}
 const skipped={gid:'c',payload:{finishedAt:3000,sourceGid:'a',items:[{itemId:'k',originItemId:'i',input:null,correct:null,durationMs:6000,targetMs:5000}]}}
 assert.equal(replayRoots([root,retry,skipped]).length,1)
 assert.equal(replayRoots([root,retry,skipped])[0].state,'met')
 assert.equal(replayRoots([root,{gid:'b',payload:{deletedAt:3000}},skipped])[0].state,'pending')
 assert.equal(replayRoots([{gid:'a',payload:{deletedAt:4000}},retry,skipped]).length,0)
})
