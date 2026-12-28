// Synthetic-only native-shape v4 producer against two real isolated holistic Kestrel instances.
// Start only fresh mixed-role 38631 and 38632 QA instances with FENBI_QA_NATIVE_AUTHORITATIVE=1.
// Does not use or inspect a real Android database, invoke models, or import for the user.
// This exercises the native v34 wire format against production HTTP contracts, not actual Android
// mixed-paper question entry (currently limited to pure subjective) or actual MuMu UI.
// Usage: node tools/qa/private-mixed-native-source.mjs <source-temp-root> <target-temp-root>
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { basename, resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
const roots=process.argv.slice(2).map(p=>resolve(p))
assert.equal(roots.length,2);assert.notEqual(roots[0],roots[1])
for(const root of roots){
  assert.equal(resolve(root,'..').toLowerCase(),resolve(tmpdir()).toLowerCase())
  assert(basename(root).startsWith('FenbiHolisticHost-'));assert(existsSync(join(root,'synthetic.sqlite')))
}
const origins=['http://127.0.0.1:38631','http://127.0.0.1:38632']
const [source,target]=await Promise.all(origins.map(async origin=>{
  const health=await (await fetch(origin+'/healthz')).json()
  assert.equal(health.name,'Fenbi isolated holistic QA')
  const loginResponse=await fetch(origin+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({identifier:'qa-holistic',password:'qa-holistic-private-2026!'})})
  assert.equal(loginResponse.status,200)
  const login=await loginResponse.json()
  assert(login.accessToken)
  return { ...login, token:login.accessToken, baseUrl:origin, identifier:'qa-holistic' }
}))
const api=async(session,path,opts={})=>{
  const response=await fetch(session.baseUrl+path,{...opts,headers:{Authorization:'Bearer '+session.token,...opts.headers}})
  if(!response.ok)throw Error(path+' HTTP '+response.status+': '+(await response.text()).slice(0,400))
  return response
}
const json=async(s,p,opts={})=>(await api(s,p,opts)).json()
const body=value=>({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)})
const status=async s=>json(s,'/v1/private-mixed-record-transfers/status')
assert.equal((await status(source)).supportsAndroidAuthoritativeSource,true)
assert.equal((await status(target)).supportsAndroidAuthoritativeSource,true)
assert.equal((await json(source,'/v1/records')).records.length,0)
assert.equal((await json(target,'/v1/records')).records.length,0)
const paper=await json(source,'/v1/papers/qa-paper')
const targetPaper=await json(target,'/v1/papers/qa-paper')
assert.equal(paper.contentHash,targetPaper.contentHash)
const qs=paper.questions
assert.deepEqual(qs.map(q=>q.type),['subjective','single','multi','truefalse'])
const r=randomUUID(), startedAt=Date.now()-20_000, clientSessionId='android-private-'+randomUUID()
const settingsJson=JSON.stringify({timingEnabled:false,durationMin:0,sessionMode:'practice',order:'paper'})
const selectionJson=JSON.stringify({privatePaper:true,questionGids:qs.map(q=>q.gid),privateSnapshotVersion:2})
const record={clientSessionId,sessionMode:'practice',sourceType:'paper',sourceKey:'private-paper',preset:'paper_practice',
  gradingStatus:'not_required',paperKindSnapshot:paper.sourceKind||'',profileSnapshot:paper.profile||'',settingsJson,selectionJson,
  contentFingerprint:paper.gid+':private-paper:'+qs.map(q=>q.gid).join(','),lastPosition:0,lastSavedAt:startedAt,
  gradingVersion:'',gradingSource:'',gradedAt:0,paperGid:paper.gid,paperName:paper.name,name:'合成 Android v34 交换验证',
  mode:'practice',status:'ongoing',scope:'paper',startedAt,submittedAt:0,durationSec:0,score:0,fullScore:paper.totalScore,
  correctRate:0,marked:[]}
const push=async(items)=>{
  const results=(await json(source,'/v1/sync/push',body({items}))).results
  assert.equal(results.length,items.length)
  for(const result of results)assert.equal(result.status,'applied',JSON.stringify(result))
  return results
}
await push([{entity:'record',gid:r,op:'upsert',baseRev:0,payload:record}])
for(const q of qs){
  const fingerprint=createHash('sha256').update(JSON.stringify(q),'utf8').digest('hex')
  const item={recordGid:r,questionGid:q.gid,position:q.position,sourcePaperGid:paper.gid,sourcePaperNameSnapshot:paper.name,
    sourceSubjectSnapshot:q.subject,sourceProfileSnapshot:paper.profile,sourcePaperKindSnapshot:paper.sourceKind,sourceScopeKey:'private-paper',
    privateSnapshotVersion:2,sourceQuestionRev:q.rev,contentFingerprint:fingerprint,questionSnapshot:q}
  const result=(await push([{entity:'record_item',gid:r+':'+q.gid,op:'upsert',baseRev:0,payload:item}]))[0].value
  assert.equal(result.privateSnapshotVersion,2);assert.equal(result.sourceQuestionRev,q.rev)
}
const original=readFileSync(join(roots[0],'synthetic-answer.png'))
const rawSha=createHash('sha256').update(original).digest('hex')
const path='/v1/records/'+r+'/questions/'+qs[0].gid+'/private-pages'
const receipt=await json(source,path+'/native-page-1?baseRev=0&order=1&expectedPages=1',{
  method:'PUT',headers:{'content-type':'image/png'},body:original})
assert.equal(receipt.pages[0].sha256,rawSha)
const submittedAt=Date.now(),durationSec=Math.floor((submittedAt-startedAt)/1000)
const answers=['','A','A,C','T']
await push([{entity:'record',gid:r,op:'upsert',baseRev:1,payload:{...record,status:'done',submittedAt,durationSec,gradingStatus:'pending_review'}},
  ...qs.map((q,i)=>({entity:'record_answer',gid:q.gid,op:'upsert',baseRev:0,payload:{recordGid:r,questionGid:q.gid,
    position:i,userAnswer:answers[i],answerStateJson:JSON.stringify({version:1,questionId:i+1,
      kind:q.type==='subjective'?'text':q.type==='truefalse'?'judge':q.type,payload:answers[i],summary:answers[i],updatedAt:submittedAt,clientVersion:1}),
    full:q.score,earned:0,pending:false,pendingReview:i===0,reviewStatus:i===0?'pending_review':'',gradingSource:'local',gradingVersion:'local'}}))])
// Explicit ordinary server objective grading; no model request.
await api(source,'/v1/grading/records/'+r+'/run',{method:'POST'})
const detail=await json(source,'/v1/records/'+r+'?snapshotOnly=true')
assert.equal(detail.score,6);assert.equal(detail.fullScore,26)
assert.deepEqual(detail.items.map(i=>i.privateSnapshotVersion),[2,2,2,2])
assert.equal((await json(source,'/__qa/evidence')).calls,0)
const archive=await api(source,'/v1/private-mixed-record-transfers/export/'+r,body({
  targetCenterId:'qa-mixed-target',targetAccountId:'qa-mixed-target-account'
}))
const bytes=Buffer.from(await archive.arrayBuffer())
const packageSha=createHash('sha256').update(bytes).digest('hex')
assert.equal(archive.headers.get('X-Private-Package-Sha256'),packageSha)
const archivePath=join(roots[0],'native-mixed-v4.zip')
writeFileSync(archivePath,bytes)
const sourceSessionPath=join(roots[0],'qa-session.json'),targetSessionPath=join(roots[1],'qa-session.json')
writeFileSync(sourceSessionPath,JSON.stringify(source));writeFileSync(targetSessionPath,JSON.stringify(target))
const manifest=await json(source,path)
assert.equal(manifest.pages[0].sha256,rawSha);assert(manifest.frozenAt>0);assert.equal(manifest.missingPages.length,0)
assert.equal((await json(target,'/v1/records')).records.length,0)
const result={recordGid:r,archivePath,sourceSessionPath,targetSessionPath,sourceCenter:'qa-mixed-source',sourceAccount:'qa-mixed-source-account',
  targetCenter:'qa-mixed-target',targetAccount:'qa-mixed-target-account',score:detail.score,fullScore:detail.fullScore,packageSha,rawSha}
writeFileSync(join(roots[0],'native-mixed-v4-evidence.json'),JSON.stringify(result,null,2))
console.log(JSON.stringify(result))