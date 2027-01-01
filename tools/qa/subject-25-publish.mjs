import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..')
const samples=JSON.parse(fs.readFileSync(path.join(root,'tools/qa/fenbi-subject-samples.json'),'utf8')).samples
const qa=path.resolve(process.argv[2]||'')
const base=new URL(process.argv[3]||'http://invalid')
assert.equal(path.dirname(qa).toLowerCase(),path.resolve(tmpdir()).toLowerCase())
assert(path.basename(qa).startsWith('FenbiSubject25QA-'))
assert(fs.existsSync(path.join(qa,'data','web-desktop.sqlite')))
assert(!fs.existsSync(path.join(qa,'publication.json')),'refuse replay')
assert(base.protocol==='http:'&&base.hostname==='127.0.0.1'&&Number(base.port)>=10000&&base.port!=='8787'&&base.pathname==='/'&&!base.search&&!base.hash)
const api=base.origin
const health=await(await fetch(api+'/healthz')).json();assert(health.ok)
const login=await fetch(api+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-subject',password:'subject-only-QA-2027!'})})
assert(login.ok);const auth=await login.json();assert.equal(auth.accountId,'qa-subject-owner');assert(auth.accessToken)
async function call(method,route,body){
 const res=await fetch(api+route,{method,headers:{Authorization:'Bearer '+auth.accessToken,'content-type':'application/json','x-qbank-device':'subject-25-evidence'},...(body===undefined?{}:{body:JSON.stringify(body)})})
 const text=await res.text();assert(res.ok,route+' '+res.status+' '+text.slice(0,700));return JSON.parse(text)
}
const profiles=['SHENLUN','CHINESE','MATH','ENGLISH']
const reports=[]
for(const profile of profiles){
 const paperGid='subject-qa-'+profile.toLowerCase(),url='/v1/editor/papers/'+paperGid
 const before=await call('GET',url);assert.equal(before.profile,profile);assert.equal(before.questions.length,0);assert(!before.published)
 const qs=samples.filter(s=>s.profile===profile)
 function make(s){
   const gradingSpec={...s.gradingSpec};
   if(s.reviewEvidence){const start=s.material.indexOf(s.reviewEvidence.quote);assert(start>=0);gradingSpec.materialEvidence={version:1,state:'linked',materialSha256:createHash('sha256').update(s.material,'utf8').digest('hex'),start,end:start+s.reviewEvidence.quote.length,quote:s.reviewEvidence.quote}}
   return {gid:'subject-'+s.id,stem:s.stem,material:s.material,type:s.type,answer:s.reference,analysis:'合成参考：'+s.reference,subject:s.label,score:s.score,options:s.options||[],responseSpec:s.responseSpec,gradingSpec}
 }
 const loaded=await call('POST',url+'/questions',qs.map(make))
 assert.equal(loaded.questions.length,qs.length)
 const completeness=await call('GET',url+'/completeness')
 assert.equal(completeness.total,qs.length);assert.equal(completeness.errors,0,JSON.stringify(completeness.items.filter(i=>i.issues.some(x=>x.severity==='error'))))
 const after=await call('PUT',url+'/config',{baseRev:loaded.rev,payload:{published:true,allowDownload:true}})
 assert(after.published&&after.allowDownload)
 const version=await call('POST',url+'/versions')
 const saved=await call('GET',url+'/versions/'+version.version.id)
 assert.equal(saved.questions.length,qs.length)
 const client=await call('GET','/v1/client/papers/'+paperGid)
 assert(client.published&&client.allowDownload&&client.contentHash)
 assert.equal(client.questions.length,qs.length)
 let essayPublished=null
 if(profile==='SHENLUN'){
  const config=await call('GET',url+'/essay/configuration');
  const paragraphs=qs[0].material.split('\n').map((text,i)=>({id:'p'+(i+1),text}))
  const spec={gid:paperGid,revision:config.paperContentRev,durationMinutes:30,materials:[{gid:'m1',revision:1,title:'社区夜校',paragraphIds:paragraphs.map(p=>p.id),paragraphs}],questions:qs.map(s=>({gid:'subject-'+s.id,revision:client.questions.find(q=>q.gid==='subject-'+s.id).rev,kind:s.responseSpec.taskKind,materialGids:['m1'],minWords:0,maxWords:s.responseSpec.maxChars,fullCentipoints:s.score*100,referenceAnswers:[s.reference],...(s.id==='B02'?{formatHint:'通知标题、正文、落款、日期'}:{})}))}
  const draft=await call('PUT',url+'/essay/configuration',{schemaVersion:1,baseRev:config.paperRev,baseDraftRev:config.draftRev,configuration:spec})
  const current=await call('GET',url+'/essay/configuration')
  assert(current.readyToPublish,JSON.stringify(current.issues))
  essayPublished=await call('POST',url+'/essay/publish',{schemaVersion:1,baseRev:current.paperRev,baseDraftRev:current.draftRev})
 }
 const verified=qs.map(s=>{
  const q=client.questions.find(x=>x.gid==='subject-'+s.id),snap=saved.questions.find(x=>x.gid==='subject-'+s.id)
  assert(q&&snap&&q.stem===s.stem&&q.type===s.type&&q.answer===s.reference&&q.score===s.score)
  const spec=typeof q.responseJson==='string'?JSON.parse(q.responseJson):q.responseSpec??q.responseJson
  assert.deepEqual(spec,s.responseSpec)
  assert(snap.stem===q.stem&&snap.answer===q.answer)
  return {id:s.id,questionGid:q.gid,type:q.type,storedRev:q.rev,score:q.score,client:true,snapshot:true}
 })
 reports.push({profile,paperGid,contentHash:client.contentHash,completeness:{total:completeness.total,errors:completeness.errors,warnings:completeness.warnings},versionId:version.version.id,essayPublished,verified})
}
assert.equal(reports.flatMap(r=>r.verified).length,25)
fs.writeFileSync(path.join(qa,'publication.json'),JSON.stringify({origin:api,accountId:auth.accountId,reports},null,2))
console.log('PUBLISHED_25_DESIGN_SAMPLES')
