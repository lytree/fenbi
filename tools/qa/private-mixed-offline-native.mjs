// Real Android ten-question offline/unknown-receipt QA runner (not a production service).
// Start fresh isolated HolisticEvidenceHost source 38636 and target 38637; both with
// FENBI_QA_NATIVE_AUTHORITATIVE=1 and FENBI_QA_MIXED_OFFLINE_SCALE=1 and mixed roles;
// target FENBI_QA_MIXED_SOURCE_KEY=<source-root>/synthetic-public.pem.
// Install explicitly disposable, gate-enabled .bankqa APK + androidTest APK on MuMu1 only.
// Usage: node tools/qa/private-mixed-offline-native.mjs <source-root> <target-root> <adb-exe> <isolated-serial> <bankqa-package>
// No adb clear/install, no global Wi-Fi/airplane toggle, no production DB/API, no real model.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer, request } from 'node:http'
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { basename, dirname, resolve, join } from 'node:path'
import { tmpdir } from 'node:os'

// Isolated transparent proxy: withhold successful first-original PUT response only after completion.
function receiptFaultProxy(upstreamPort){
 const fault={blocked:false,lost:null,firstPutAttempts:0,firstUpstreamPuts:0,receiptBlocks:0,secondUpstreamPuts:0,gradePosts:0,stageError:null}
const proxy=createServer((req,res)=>{
 const path=req.url||'';const first=path.match(/^\/v1\/records\/([A-Za-z0-9_-]+)\/questions\/qa-question\/private-pages\/([A-Za-z0-9_-]+)\?/)
 if(req.method==='PUT'&&first){fault.firstPutAttempts++;if(fault.firstUpstreamPuts>0){req.resume();res.writeHead(503);res.end();return}fault.firstUpstreamPuts++}
 if(req.method==='GET'&&fault.blocked&&fault.lost&&path===`/v1/records/${fault.lost.record}/questions/qa-question/private-pages`){fault.receiptBlocks++;res.writeHead(503,{'cache-control':'no-store'});res.end();return}
 if(req.method==='PUT'&&/^\/v1\/records\/[A-Za-z0-9_-]+\/questions\/qa-question2\/private-pages\//.test(path))fault.secondUpstreamPuts++
 if(req.method==='POST'&&/^\/v1\/grading\/records\/[A-Za-z0-9_-]+\/run$/.test(path))fault.gradePosts++
 const headers={...req.headers,host:'127.0.0.1:'+upstreamPort,connection:'close'}
 const upstream=request({hostname:'127.0.0.1',port:upstreamPort,method:req.method,path,headers},up=>{
   if(req.method==='PUT'&&first){
      up.resume();up.on('end',()=>{if((up.statusCode||0)>=200&&(up.statusCode||0)<300){fault.lost={record:first[1],page:first[2],status:up.statusCode};fault.blocked=true;res.destroy()}else{fault.stageError=new Error(`First real PUT unexpectedly HTTP ${up.statusCode}`);res.writeHead(up.statusCode||502);res.end()}});return
   }
   res.writeHead(up.statusCode||502,up.headers);up.pipe(res)
 })
 upstream.on('error',e=>{fault.stageError=e;if(!res.headersSent){res.writeHead(502);res.end()}else res.destroy()});req.pipe(upstream)
})
 return {proxy,fault}
}
const listen=async(server,port=0)=>{await new Promise((ok,no)=>{server.once('error',no);server.listen(port,'127.0.0.1',ok)});return server.address().port}
const close=async(server)=>{server.closeAllConnections();await new Promise(ok=>server.close(ok))}
// Prove actual loopback HTTP fault plumbing independently; not Android or production-server evidence.
async function proxySelfTest(){
 const raw=Buffer.from('synthetic-original-qa'),path='/v1/records/qa-record/questions/qa-question/private-pages',putPath=path+'/page-1?baseRev=0&order=1&expectedPages=1'
 let firstWrites=0,otherWrites=0,stored=Buffer.alloc(0)
 const upstream=createServer((req,res)=>{
  if(req.method==='PUT'){
   const buffers=[];req.on('data',b=>buffers.push(b));req.on('end',()=>{if(req.url===putPath){stored=Buffer.concat(buffers);firstWrites++}else otherWrites++;res.writeHead(200);res.end('committed')});return
  }
  res.writeHead(200);res.end(stored)
 })
 const upstreamPort=await listen(upstream);const {proxy,fault}=receiptFaultProxy(upstreamPort)
 try{
  const origin='http://127.0.0.1:'+await listen(proxy),direct='http://127.0.0.1:'+upstreamPort
  assert.equal((await fetch(origin+path)).status,200)
  const other='/v1/records/qa-record/questions/qa-question2/private-pages/page-2?baseRev=0&order=1&expectedPages=1'
  assert.equal((await fetch(origin+other,{method:'PUT',body:raw})).status,200);assert.equal(otherWrites,1)
  await assert.rejects(fetch(origin+putPath,{method:'PUT',body:raw}));assert.equal(firstWrites,1);assert.equal(fault.firstPutAttempts,1);assert.equal(fault.firstUpstreamPuts,1)
  assert(fault.blocked&&fault.lost.record==='qa-record');assert.equal((await fetch(origin+path)).status,503);assert.equal(fault.receiptBlocks,1)
  assert.deepEqual(Buffer.from(await(await fetch(direct+path)).arrayBuffer()),raw)
  fault.blocked=false;assert.deepEqual(Buffer.from(await(await fetch(origin+path)).arrayBuffer()),raw)
  assert.equal((await fetch(origin+putPath,{method:'PUT',body:raw})).status,503);assert.equal(firstWrites,1);assert.equal(fault.firstPutAttempts,2);assert.equal(fault.firstUpstreamPuts,1);assert.equal(fault.secondUpstreamPuts,1)
  assert.equal(fault.stageError,null);console.log('PASS loopback proxy actual committed PUT lost, exact GET block/recovery, duplicate upstream PUT rejected; no app tested')
 }finally{await close(proxy);await close(upstream)}
}
if(process.argv.length===3&&process.argv[2]==='--proxy-self-test'){await proxySelfTest()} else {

const [sourceArg,targetArg,adb,serial,pkg]=process.argv.slice(2)
assert.equal(process.argv.length,7);assert(adb&&serial&&pkg)
assert.match(serial,/^(?:127\.0\.0\.1:\d+|emulator-\d+)$/);assert.match(pkg,/^com\.lytree\.qbank(?:\.[a-zA-Z0-9_]+)*\.bankqa$/)
const roots=[sourceArg,targetArg].map(p=>resolve(p));assert.notEqual(roots[0],roots[1])
for(const root of roots){assert.equal(dirname(root).toLowerCase(),resolve(tmpdir()).toLowerCase());assert(basename(root).startsWith('FenbiHolisticHost-'));assert(existsSync(join(root,'synthetic.sqlite')))}
const [sourceRoot,targetRoot]=roots
const fileNames=['fenbi-mixed-offline-first.png','fenbi-mixed-offline-second.png']
const pngs=['synthetic-answer.png','synthetic-answer-2.png'].map(n=>join(sourceRoot,n))
const hash=b=>createHash('sha256').update(b).digest('hex');const hashes=pngs.map(p=>hash(readFileSync(p)));assert.notEqual(hashes[0],hashes[1])
const gids=['qa-question','qa-single','qa-multi','qa-judge','qa-single2','qa-multi2','qa-judge2','qa-single3','qa-multi3','qa-question2']
const answers=['','A','A,C','T','B','B,C','F','A','C','']
const auth=async(port,role)=>{
 const origin=`http://127.0.0.1:${port}`;assert.equal((await(await fetch(origin+'/healthz')).json()).name,'Fenbi isolated holistic QA')
 const login=await fetch(origin+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-holistic',password:'qa-holistic-private-2026!'})});assert.equal(login.status,200)
 const l=await login.json();assert(l.accessToken);assert.equal(l.accountId,`qa-mixed-${role}-account`);return {origin,token:l.accessToken}
}
const source=await auth(38636,'source'),target=await auth(38637,'target')
const api=async(s,path,opts={})=>{const r=await fetch(s.origin+path,{...opts,headers:{Authorization:'Bearer '+s.token,...opts.headers}});assert(r.ok,`${path} HTTP ${r.status}: ${r.ok?'':(await r.text()).slice(0,250)}`);return r}
const json=async(s,p,o)=> (await api(s,p,o)).json()
const records=s=>json(s,'/v1/records').then(x=>x.records)
assert.deepEqual(await records(source),[]);assert.deepEqual(await records(target),[])
const paper=await json(source,'/v1/papers/qa-paper'),targetPaper=await json(target,'/v1/papers/qa-paper')
assert.deepEqual(paper.questions.map(q=>q.gid),gids);assert.equal(paper.contentHash,targetPaper.contentHash);assert.equal(paper.totalScore,56)
const manifestPath=(r,q)=>`/v1/records/${r}/questions/${q}/private-pages`
const detail=(s,g)=>json(s,`/v1/records/${g}?snapshotOnly=true`)
const modelZero=async()=>{for(const s of [source,target])assert.equal((await json(s,'/__qa/evidence')).calls,0)}
const status=async s=>json(s,'/v1/private-mixed-record-transfers/status')
assert.equal((await status(source)).supportsAndroidAuthoritativeSource,true);assert.equal((await status(target)).supportsAndroidAuthoritativeSource,true)

const {proxy,fault}=receiptFaultProxy(38636);await listen(proxy,38635)
function invoke(args,strict=true){return new Promise((ok,no)=>{const p=spawn(adb,['-s',serial,...args],{windowsHide:true});let data='';const timer=setTimeout(()=>{p.kill();no(Error(`adb ${args[0]} timed out`))},args.includes('instrument')?600000:60000);p.stdout.on('data',b=>{data+=b});p.stderr.on('data',b=>{data+=b});p.on('error',error=>{clearTimeout(timer);no(error)});p.on('close',code=>{clearTimeout(timer);strict&&code!==0?no(Error(`adb ${args[0]} exited ${code}: ${data.slice(-1800)}`)):ok(data.trim())})})}
const reverse=()=>invoke(['reverse','--list']);const hasOwnReverse=async()=> /(?:^|\s)tcp:38635\s+tcp:38635(?:\s|$)/m.test(await reverse())
let ownReverse=false,verifiedQaPackage=false,initialReverse=null;const pushed=[]
const paths=fileNames.map(n=>'/sdcard/Download/'+n)
const run=async(stage,method)=>{
 const t=await invoke(['shell','am','instrument','-w','-r','-e','class',`com.lytree.qbank.NativeMixedOfflineInstrumentedTest#${method}`,'-e','mixedOfflineQa',stage,'-e','base','http://127.0.0.1:38635','-e','identifier','qa-holistic','-e','password','qa-holistic-private-2026!','-e','hash1',hashes[0],'-e','hash2',hashes[1],pkg+'.test/androidx.test.runner.AndroidJUnitRunner'])
 console.log(t);assert.match(t,/OK \(1 test\)/);assert(!/INSTRUMENTATION_FAILED|FAILURES!!!/.test(t));if(fault.stageError)throw fault.stageError
}
const map=async()=>{assert(!/tcp:38635\b/.test(await reverse()));await invoke(['reverse','--no-rebind','tcp:38635','tcp:38635']);ownReverse=true;assert(await hasOwnReverse())}
const unmap=async()=>{assert(ownReverse&&await hasOwnReverse());await invoke(['reverse','--remove','tcp:38635']);ownReverse=false;assert(!await hasOwnReverse())}
const stop=()=>invoke(['shell','am','force-stop',pkg])
try{
 assert.equal(await invoke(['get-state']),'device');assert.match(await invoke(['shell','pm','path',pkg]),/^package:/);assert.match(await invoke(['shell','pm','path',pkg+'.test']),/^package:/);verifiedQaPackage=true;initialReverse=await reverse()
 for(let i=0;i<paths.length;i++){
   const current=await invoke(['shell','ls',paths[i]],false);assert(/No such file|not found/i.test(current),`Refusing to overwrite fixture ${paths[i]}`)
   await invoke(['push',pngs[i],paths[i]]);pushed.push(i)
   assert.equal((await invoke(['shell','sha256sum',paths[i]])).split(/\s+/)[0],hashes[i])
   await invoke(['shell','am','broadcast','-a','android.intent.action.MEDIA_SCANNER_SCAN_FILE','-d','file://'+paths[i]])
 }
 await map();await run('stage','prepareUnknownReceiptFromActualOriginal')
 assert(fault.lost&&fault.blocked);assert.equal(fault.firstPutAttempts,1);assert.equal(fault.firstUpstreamPuts,1);assert(fault.receiptBlocks>0)
 await stop();await unmap()
 const gid=fault.lost.record;const recordBefore=await detail(source,gid);assert.equal(recordBefore.status,'ongoing');assert.equal(recordBefore.items.length,10)
 assert(recordBefore.items.every(x=>x.privateSnapshotVersion===2&&x.sourceQuestionRev>0&&/^[a-f0-9]{64}$/.test(x.contentFingerprint)))
 const beforeManifest=await json(source,manifestPath(gid,gids[0]));assert.equal(beforeManifest.pages.length,1);assert.equal(beforeManifest.pages[0].pageId,fault.lost.page);assert.equal(beforeManifest.pages[0].sha256,hashes[0]);assert.equal(beforeManifest.frozenAt,0)
 assert.equal((await records(source)).length,1);assert.equal((await records(target)).length,0);await modelZero()
 await run('offline','afterProcessRestartOfflineAnswersPersistWithoutWritingCenter')
 assert.deepEqual(await detail(source,gid),recordBefore);assert.deepEqual(await json(source,manifestPath(gid,gids[0])),beforeManifest);assert.equal(fault.firstPutAttempts,1);assert.equal(fault.gradePosts,0);assert.equal((await records(target)).length,0);await modelZero()
 await stop();fault.blocked=false;await map();await run('reconnect','reconnectChecksSameReceiptThenAllFrozenAndSigns')
 assert.equal(fault.firstPutAttempts,1);assert.equal(fault.firstUpstreamPuts,1);assert.equal(fault.secondUpstreamPuts,1);assert.equal(fault.gradePosts,1)
 const graded=await detail(source,gid);assert.equal(graded.status,'done');assert.equal(graded.score,12);assert.equal(graded.fullScore,56)
 assert.deepEqual(graded.items.map(x=>[x.questionGid,x.sourceQuestionRev,x.contentFingerprint]),recordBefore.items.map(x=>[x.questionGid,x.sourceQuestionRev,x.contentFingerprint]))
 assert.deepEqual(graded.answers.map(q=>q.userAnswer),answers);assert.equal(graded.answers.filter(q=>q.pendingReview).length,2)
 const snapshots=await Promise.all([gids[0],gids[9]].map(q=>json(source,manifestPath(gid,q))))
 assert(snapshots.every((m,i)=>m.pages.length===1&&m.pages[0].sha256===hashes[i]&&m.frozenAt>0&&m.frozenAnswerRev>0&&m.missingPages.length===0))
 assert.deepEqual(snapshots[0].pages,beforeManifest.pages);assert.equal((await records(source)).length,1)
 const zipPath=join(sourceRoot,'mixed-offline-produced.zip');assert(!existsSync(zipPath));await invoke(['pull',`/sdcard/Android/data/${pkg}/files/mixed-offline-produced.zip`,zipPath]);const bytes=readFileSync(zipPath),zipSha=hash(bytes);assert(bytes.length>0)
 const root='/v1/private-mixed-record-transfers';const preview=()=>json(target,root+'/preview',{method:'POST',headers:{'content-type':'application/zip'},body:bytes})
 const p=await preview();assert.equal(p.packageSha256,zipSha);assert.equal(p.recordGid,gid);assert.equal(p.questionCount,10);assert.equal(p.pageCount,2);assert.equal(p.pendingReviewCount,2);assert.equal(p.score,12);assert.equal(p.fullScore,56);assert.equal(p.alreadyImported,false);assert.equal((await records(target)).length,0)
 // Preview without import is the cancel path; confirm the exact same real Android archive once.
 const confirm=()=>json(target,root+'/import',{method:'POST',headers:{'content-type':'application/zip','X-Private-Package-Sha256':zipSha,'X-Private-Transfer-Commitment':p.commitmentFingerprint,'X-Private-Transfer-Preview':p.previewToken},body:bytes})
 await confirm();assert.equal((await records(target)).length,1)
 const imported=await detail(target,gid)
 const stable=x=>x.answers.map(q=>[q.questionGid,q.userAnswer,q.full,q.earned,q.pendingReview,q.privatePageCount,q.snapshotSourceQuestionRev,q.snapshotFingerprint,q.snapshotContentDigest,q.gradingSource])
 assert.equal(imported.rev,graded.rev);assert.equal(imported.score,graded.score);assert.equal(imported.fullScore,graded.fullScore);assert.deepEqual(stable(imported),stable(graded))
 for(let i=0;i<snapshots.length;i++){const m=await json(target,manifestPath(gid,gids[i===0?0:9]));assert.deepEqual(m.pages,snapshots[i].pages);assert.equal(m.frozenAnswerRev,snapshots[i].frozenAnswerRev)}
 assert.equal((await preview()).alreadyImported,true);assert.equal((await confirm()).alreadyImported,true);assert.equal((await records(target)).length,1);assert.deepEqual(await detail(target,gid),imported);assert.deepEqual(await detail(source,gid),graded);await modelZero()
 const evidence={recordGid:gid,questions:10,score:12,fullScore:56,pendingReview:2,zipPath,zipSha,rawSha:hashes,firstPutAttempts:fault.firstPutAttempts,firstUpstreamPuts:fault.firstUpstreamPuts,receiptBlocks:fault.receiptBlocks,secondUpstreamPuts:fault.secondUpstreamPuts,gradePosts:fault.gradePosts,sourceRecordCount:1,targetRecordCount:1,modelCalls:0}
 writeFileSync(join(sourceRoot,'mixed-offline-evidence.json'),JSON.stringify(evidence,null,2));console.log('PASS '+JSON.stringify(evidence))
}finally{
 // A failed stage must not prevent unrelated cleanup attempts: do not clear or uninstall app data.
 const cleanupErrors=[];const clean=async f=>{try{await f()}catch(e){cleanupErrors.push(e)}}
 if(verifiedQaPackage)await clean(stop)
 if(ownReverse)await clean(async()=>{if(await hasOwnReverse())await unmap();else assert(!/tcp:38635\b/.test(await reverse()),'Unexpected reverse mapping: left untouched')})
 for(const i of pushed)await clean(async()=>{const observed=(await invoke(['shell','sha256sum',paths[i]],false)).split(/\s+/)[0];if(observed===hashes[i])await invoke(['shell','rm',paths[i]])})
 if(initialReverse!==null)await clean(async()=>assert.deepEqual((await reverse()).split(/\r?\n/).sort(),initialReverse.split(/\r?\n/).sort(),'Device reverse mappings changed'))
 await clean(()=>close(proxy));if(cleanupErrors.length)throw new AggregateError(cleanupErrors,'QA cleanup incomplete; inspect isolated fixture before retry')
}

}
