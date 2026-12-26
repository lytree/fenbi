import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import Ajv2020 from 'ajv/dist/2020.js'
import {makeStudySegment,planLearningTransfer,canonicalTransferJson,cloneFullBackupStudyMetadata} from '../study-transfer-plan.mjs'
const ids={
 plan:'00000000-0000-4000-8000-000000000001',
 profile:'00000000-0000-4000-8000-000000000002',
 root:'00000000-0000-4000-8000-000000000003',
 replay:'00000000-0000-4000-8000-000000000004',
 pace:'00000000-0000-4000-8000-000000000005',
 contrast:'00000000-0000-4000-8000-000000000006',
 wordGroup:'00000000-0000-4000-8000-000000000007',
 profileNew:'00000000-0000-4000-8000-000000000008',
 rootNew:'00000000-0000-4000-8000-000000000009',
 planNew:'00000000-0000-4000-8000-000000000010',
 item:'00000000-0000-4000-8000-000000000011',
 replayItem:'00000000-0000-4000-8000-000000000012',
}
const entry=(entity,gid,sourceRev,payload)=>({entity,gid,sourceRev,payload:{schemaVersion:1,...payload}})
const record={entity:'record',gid:'web-synthetic-record',payload:{gid:'web-synthetic-record',rev:1,durationSec:30,status:'done'}}
const targets={exam:10,redo:2,calc:4,contrast:3}
const plan1=entry('study_plan',ids.plan,1,{enabled:true,zoneId:'Asia/Shanghai',effectiveDay:'2026-12-25',weekdayTargets:targets,weekendTargets:targets,futureField:{version:1,value:['a',2]}})
const plan2=entry('study_plan',ids.plan,2,{...plan1.payload,effectiveDay:'2026-12-26'})
const profile1=entry('pace_profile',ids.profile,1,{name:'模块',sections:[{key:'a',name:'题型 A',budgetSec:8}],warningSec:2})
const profile2=entry('pace_profile',ids.profile,2,{...profile1.payload,name:'模块2'})
const item={itemId:ids.item,prompt:'1+1',parameters:{correctValue:2,decimals:0,percentInput:false,tolerance:{kind:'exact'},targets:{pass:2,good:1,excellent:0.5}},input:'1',correct:false,durationMs:5001,targetMs:5000}
const root=entry('calc_session',ids.root,1,{finishedAt:1766750000000,kind:'add',mode:'normal',ruleVersion:'1',items:[item]})
const replay=entry('calc_session',ids.replay,1,{...root.payload,mode:'replay',sourceGid:ids.root,items:[{...item,itemId:ids.replayItem,originItemId:ids.item,input:'2',correct:true,durationMs:3000}]})
const pace=entry('pace_result',ids.pace,1,{recordGid:record.gid,profileSnapshot:{...profile2.payload,profileGid:ids.profile,profileRev:2},questionMap:[{position:0,questionGid:'q1',sectionKey:'a'}],itemTimes:[{position:0,questionGid:'q1',durationMs:3000}],activeMs:3000,navigationMs:0})
const contrast=entry('contrast_session',ids.contrast,1,{finishedAt:1766750000000,source:'workspace',groupGid:ids.wordGroup,contentRev:3,items:[{itemId:ids.item,wordId:'w1',mode:'self-assessment',snapshot:{word:'测试',meaning:'合成'},selfAssessment:'known'}]})
const pack=(items,legacy=[record])=>({format:'qbank-learning-v1',items:legacy,study:makeStudySegment(items)})
const order=[plan1,plan2,profile1,profile2,root,replay,pace,contrast]
const shuffled=[pace,replay,profile2,contrast,plan2,root,profile1,plan1]
const destFrom=plan=>plan.operations.map(o=>({...o.target,payload:o.payload}))
const at=(plan,entity)=>plan.operations.findIndex(o=>o.target.entity===entity)
const schema=JSON.parse(fs.readFileSync(new URL('../study-transfer-v1.schema.json',import.meta.url)))
const validate=new Ajv2020({strict:false}).compile(schema)
test('optional study section schema accepts current entities; rejects tombstone and immutable non-1 revision',()=>{
 const segment=makeStudySegment(order); assert.equal(validate(segment),true)
 assert.equal(validate({schemaVersion:1,items:[{...root,sourceRev:2}]}),false)
 assert.equal(validate({schemaVersion:1,items:[{...root,payload:{schemaVersion:1,deletedAt:1}}]}),false)
 assert.equal(validate({schemaVersion:1,items:[{...root,cursor:20}]}),false)
})
test('unordered transfer follows plan history, parent record, profile history, root, dependent result',()=>{
 const p=planLearningTransfer(pack(shuffled))
 assert.equal(p.conflicts.length,0);assert.equal(p.pending.length,0);assert.equal(p.operations.length,9)
 assert.equal(at(p,'study_plan'),0);assert.equal(at(p,'record'),2);assert.equal(at(p,'pace_profile'),3);assert.equal(at(p,'calc_session'),5)
 const roots=p.operations.findIndex(o=>o.target.gid===ids.root), retries=p.operations.findIndex(o=>o.target.gid===ids.replay)
 assert.ok(roots<retries);assert.ok(at(p,'record')<at(p,'pace_result'))
 assert.deepEqual(p.operations.filter(o=>o.target.entity==='study_plan').map(o=>o.target.sourceRev),[1,2])
 assert.equal(p.rebuildAggregatesFromAcceptedFacts,true)
 assert.deepEqual(p.operations[0].payload.futureField,plan1.payload.futureField)
 assert.deepEqual(p.operations.find(o=>o.target.gid===ids.contrast).payload,contrast.payload)
})
test('repeated import no increment, no aggregate rebuild, no hidden mutable changes',()=>{
 const p=planLearningTransfer(pack(shuffled))
 const second=planLearningTransfer(pack(shuffled),destFrom(p))
 assert.equal(second.operations.length,0);assert.equal(second.duplicates.length,9)
 assert.equal(second.conflicts.length,0);assert.equal(second.pending.length,0);assert.equal(second.rebuildAggregatesFromAcceptedFacts,false)
})
test('known source same gid different payload conflicts and dependent retry remains pending',()=>{
 const d={...root,payload:{...root.payload,finishedAt:root.payload.finishedAt+1}}
 const p=planLearningTransfer(pack([root,replay],[]),[d])
 assert.equal(p.operations.length,0);assert.equal(p.conflicts[0].reason,'DESTINATION_DIFFERENT_PAYLOAD')
 assert.equal(p.pending[0].reason,'DEPENDENCY_BLOCKED');assert.deepEqual(p.pending[0].source.payload,replay.payload)
})
test('same immutable gid duplicated with different source payload conflicts both',()=>{
 const different={...root,payload:{...root.payload,finishedAt:root.payload.finishedAt+1}}
 const p=planLearningTransfer(pack([root,different,replay],[]))
 assert.equal(p.operations.length,0);assert.equal(p.conflicts.length,2);assert.equal(p.pending.length,1)
 const identical=planLearningTransfer(pack([root,root],[]))
 assert.equal(identical.operations.length,1);assert.equal(identical.duplicateEntries.length,1)
})
test('missing parents, missing history and deleted destination preserved as pending or conflict',()=>{
 const p=planLearningTransfer(pack([replay,pace,plan2],[]))
 assert.equal(p.operations.length,0);assert.equal(p.pending.length,3)
 assert.ok(p.pending.every(e=>e.reason==='MISSING_DEPENDENCY'))
 const deleted=planLearningTransfer(pack([root,replay],[]),[{...root,deleted:true}])
 assert.equal(deleted.conflicts[0].reason,'DESTINATION_TOMBSTONE');assert.equal(deleted.pending[0].reason,'DEPENDENCY_BLOCKED')
 assert.equal(deleted.operations.length,0)
})
test('cycles do not create or silently discard frozen attempts',()=>{
 const a={...root,payload:{...root.payload,sourceGid:ids.replay,mode:'replay',items:[{...item,originItemId:ids.replayItem}]}}
 const p=planLearningTransfer(pack([a,replay],[]))
 assert.equal(p.operations.length,0);assert.equal(p.pending.length,2);assert.ok(p.pending.every(x=>x.reason==='CYCLIC_DEPENDENCY'))
 assert.deepEqual(p.pending.map(x=>x.source.gid).sort(),[ids.root,ids.replay].sort())
})
test('direct root origin IDs are required for strict replay; complete historical contrast needs no live group',()=>{
 const invalid={...replay,payload:{...replay.payload,items:[{...replay.payload.items[0],originItemId:ids.wordGroup}]}}
 const p=planLearningTransfer(pack([root,invalid,contrast],[]))
 assert.equal(p.operations.length,2);assert.equal(p.pending[0].reason,'INVALID_FROZEN_ROOT')
 assert.ok(p.operations.some(x=>x.target.entity==='contrast_session'))
})
test('explicit gid and revision remap rewrites only known references and records auditable changes',()=>{
 const d=[{...profile1,gid:ids.profileNew,sourceRev:6}]
 const remaps=[
  {entity:'record',fromGid:record.gid,toGid:'web-copy-record'},
  {entity:'calc_session',fromGid:ids.root,toGid:ids.rootNew},
  {entity:'pace_profile',fromGid:ids.profile,toGid:ids.profileNew,fromRev:1,toRev:7},
  {entity:'pace_profile',fromGid:ids.profile,toGid:ids.profileNew,fromRev:2,toRev:8},
 ]
 const p=planLearningTransfer(pack(shuffled),d,remaps)
 assert.equal(p.conflicts.length,0);assert.equal(p.pending.length,0)
 const recordOp=p.operations.find(o=>o.target.entity==='record')
 assert.equal(recordOp.payload.gid,'web-copy-record')
 const paceOp=p.operations.find(o=>o.target.entity==='pace_result')
 assert.equal(paceOp.payload.recordGid,'web-copy-record')
 assert.deepEqual(paceOp.payload.profileSnapshot,{...pace.payload.profileSnapshot,profileGid:ids.profileNew,profileRev:8})
 assert.deepEqual(paceOp.payload.questionMap,pace.payload.questionMap)
 const retry=p.operations.find(o=>o.target.gid===ids.replay)
 assert.equal(retry.payload.sourceGid,ids.rootNew);assert.deepEqual(retry.payload.items,replay.payload.items)
 assert.ok(p.remapAudit.find(o=>o.target.entity==='pace_result').changes.some(x=>x.path==='profileSnapshot.profileRev'&&x.to===8))
 assert.equal(pack(shuffled).study.items[0].payload.recordGid,record.gid)
 const repeated=planLearningTransfer(pack(shuffled),[...d,...destFrom(p)],remaps)
 assert.equal(repeated.operations.length,0);assert.equal(repeated.pending.length,0)
})
test('remap must be one-to-one and preserve contiguous history',()=>{
 assert.throws(()=>planLearningTransfer(pack([root,replay],[]),[],[
  {entity:'calc_session',fromGid:ids.root,toGid:ids.rootNew},
  {entity:'calc_session',fromGid:ids.replay,toGid:ids.rootNew}]),/many-to-one/)
 const p=planLearningTransfer(pack([profile1,profile2],[]),[],[
  {entity:'pace_profile',fromGid:ids.profile,toGid:ids.profileNew,fromRev:1,toRev:1},
  {entity:'pace_profile',fromGid:ids.profile,toGid:ids.profileNew,fromRev:2,toRev:4},
 ])
 assert.equal(p.operations.length,1);assert.equal(p.pending[0].reason,'INVALID_DEPENDENCY')
 const collision=planLearningTransfer(pack([root,{...root,gid:ids.rootNew}],[]),[],[{entity:'calc_session',fromGid:ids.root,toGid:ids.rootNew}])
 assert.equal(collision.operations.length,0);assert.equal(collision.conflicts.length,2)
})
test('single account plan constraint refuses ambiguous plan selection rather than auto-choosing',()=>{
 const ambiguous=planLearningTransfer(pack([plan1,{...plan1,gid:ids.planNew}],[]))
 assert.equal(ambiguous.operations.length,0);assert.equal(ambiguous.conflicts.length,2)
 const existing=planLearningTransfer(pack([plan1],[]),[{...plan1,gid:ids.planNew}])
 assert.equal(existing.operations.length,0);assert.equal(existing.conflicts[0].reason,'ACCOUNT_PLAN_ID_CONFLICT')
})
test('optional new section remains old format, checks legacy projections, supports legacy-only root/plan',()=>{
 const legacy=[record,{entity:'calc_session',gid:root.gid,payload:root.payload},{entity:'study_plan',gid:plan2.gid,payload:plan2.payload},
  {entity:'note',gid:'q-note',payload:{text:'unchanged legacy adapter'}}]
 const p=planLearningTransfer(pack([root,plan1,plan2],legacy))
 assert.equal(p.operations.length,4);assert.equal(p.legacyOtherCount,1)
 const old=planLearningTransfer({format:'qbank-learning-v1',items:legacy})
 assert.equal(old.operations.length,3);assert.equal(old.pending.length,0)
 assert.throws(()=>planLearningTransfer(pack([root,plan1,plan2],[...legacy.slice(0,1),{entity:'calc_session',gid:root.gid,payload:{...root.payload,finishedAt:1}}])),/legacy projection/)
 assert.throws(()=>planLearningTransfer({format:'qbank-learning-v1',items:[],study:{schemaVersion:99,items:[]}}),/unsupported/)
})
test('personal segment structurally excludes login credentials, lease, outbox, cursor, receipts, PDF and tombstones',()=>{
 for(const key of ['access_token','refreshToken','passwordHash','deviceLease','outbox','studyCursor','seq','serverSeq','idempotencyReceipts','pdfBase64','downloadToken']){
  assert.throws(()=>makeStudySegment([{...root,payload:{...root.payload,future:{[key]:'fixture'}}}]),/nonportable field/)
 }
 assert.throws(()=>makeStudySegment([{...root,payload:{...root.payload,unknown:'data:application/pdf;base64,eA=='}}]),/PDF/)
 assert.throws(()=>makeStudySegment([{...root,payload:{schemaVersion:1,deletedAt:1}}]),/tombstone/)
 const clean=makeStudySegment([{...root,payload:{...root.payload,unknownBusinessField:{tags:['x'],v:10}}}])
 assert.deepEqual(clean.items[0].payload.unknownBusinessField,{tags:['x'],v:10})
})
test('full backup metadata is distinct: revisions, tombstones, historical changes and idempotency receipts retained exactly',()=>{
 const full={format:'qbank-study-backup-metadata-v1',revisions:[{gid:ids.root,rev:2,payload:{schemaVersion:1,deletedAt:100}}],
  tombstones:[{gid:ids.root,deletedAt:100}],changes:[{seq:8,gid:ids.root,rev:2}],idempotencyReceipts:[{key:'receipt-fixture',digest:'frozen'}]}
 const backup=cloneFullBackupStudyMetadata(full)
 assert.deepEqual(backup,full);assert.notEqual(backup,full)
 assert.throws(()=>planLearningTransfer(full),/unsupported/)
 assert.throws(()=>makeStudySegment([full]),/envelope/)
 assert.equal(canonicalTransferJson({b:2,a:{z:1,y:[2,3]}}),canonicalTransferJson({a:{y:[2,3],z:1},b:2}))
 assert.notEqual(canonicalTransferJson({a:[1,2]}),canonicalTransferJson({a:[2,1]}))
})

test('legacy facts outside optional segment still planned; legacy-other indices remain explicit',()=>{
 const p=planLearningTransfer(pack([plan1],[record,{entity:'calc_session',gid:root.gid,payload:root.payload},
  {entity:'record_answer',gid:'q1',payload:{recordGid:record.gid}}]))
 assert.equal(p.operations.length,3)
 assert.ok(p.operations.some(o=>o.target.gid===root.gid))
 assert.deepEqual(p.legacyOther,[{index:2,entity:'record_answer',gid:'q1'}])
})
test('audit uses identities, not entire private snapshot; full backup metadata rejects credentials',()=>{
 const p=planLearningTransfer(pack([root],[]),[],[{entity:'calc_session',fromGid:root.gid,toGid:ids.rootNew}])
 assert.equal(p.remapAudit[0].source.payload,undefined)
 assert.throws(()=>cloneFullBackupStudyMetadata({format:'qbank-study-backup-metadata-v1',revisions:[{token:'secret'}],tombstones:[],changes:[],idempotencyReceipts:[]}),/nonportable/)
})
test('10,000 synthetic independent facts plan and repeat without quadratic lookup',()=>{
 const many=Array.from({length:10000},(_,i)=>entry('calc_session','fedcba98-7654-4321-8000-'+(i+1).toString(16).padStart(12,'0'),1,{...root.payload,finishedAt:root.payload.finishedAt+i}))
 const start=performance.now()
 const first=planLearningTransfer(pack(many,[]))
 const firstMs=Math.round(performance.now()-start)
 const secondStart=performance.now()
 const second=planLearningTransfer(pack(many,[]),destFrom(first))
 const repeatMs=Math.round(performance.now()-secondStart)
 assert.equal(first.operations.length,10000);assert.equal(second.operations.length,0);assert.equal(second.duplicates.length,10000)
 console.log('M7 synthetic 10000 first plan ms='+firstMs+', repeat plan ms='+repeatMs+' (no persistence)')
})
