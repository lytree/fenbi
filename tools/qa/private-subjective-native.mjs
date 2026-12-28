// Isolated real Android v3 source producer, system ZIP export/import and exact replay.
// Usage: node tools/qa/private-subjective-native.mjs <adb> <serial> <source-root> <target-root>
// Requires fresh signed QA host roles on 38638/38639, FENBI_QA_PURE_TRANSFER=1,
// FENBI_QA_NATIVE_AUTHORITATIVE=1, a dedicated bankqa APK and its test APK.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
const [adb,serial,...args]=process.argv.slice(2)
assert.equal(serial,'127.0.0.1:16416')
assert.equal(args.length,2)
const [srcRoot,dstRoot]=args.map(p=>resolve(p));assert.notEqual(srcRoot,dstRoot)
for(const root of [srcRoot,dstRoot]){
 assert.equal(dirname(root).toLowerCase(),resolve(tmpdir()).toLowerCase())
 assert(basename(root).startsWith('FenbiHolisticHost-')&&existsSync(join(root,'synthetic.sqlite')))
}
const pkg='com.lytree.qbank.bankqa',root='/v1/private-record-transfers'
const hash=b=>createHash('sha256').update(b).digest('hex')
const png=join(srcRoot,'synthetic-answer.png'),rawSha=hash(readFileSync(png))
const devicePng='/sdcard/Download/fenbi-native-mixed-page.png'
const auth=async(port,role)=>{
 const origin='http://127.0.0.1:'+port
 assert.equal((await(await fetch(origin+'/healthz')).json()).name,'Fenbi isolated holistic QA')
 const login=await fetch(origin+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-holistic',password:'qa-holistic-private-2026!'})})
 assert.equal(login.status,200)
 const l=await login.json();assert.equal(l.accountId,'qa-mixed-'+role+'-account');assert(l.accessToken)
 return {origin,account:l.accountId,token:l.accessToken}
}
const src=await auth(38638,'source'),dst=await auth(38639,'target')
const json=async(s,path)=>{const r=await fetch(s.origin+path,{headers:{Authorization:'Bearer '+s.token}});assert.equal(r.status,200,path);return r.json()}
const records=s=>json(s,'/v1/records').then(x=>x.records)
const detail=(s,g)=>json(s,'/v1/records/'+g+'?snapshotOnly=true')
const manifest=(s,g)=>json(s,'/v1/records/'+g+'/questions/qa-question/private-pages')
for(const s of [src,dst]){
 assert.deepEqual(await records(s),[])
 const cap=await json(s,root+'/status');assert.equal(cap.schemaVersion,3);assert(cap.enabled&&cap.supportsAndroidAuthoritativeSource&&cap.ordinaryUntimedSubjectiveOnly)
 assert.equal((await json(s,'/v1/private-mixed-record-transfers/status')).enabled,false)
 const paper=await json(s,'/v1/papers/qa-paper');assert.deepEqual(paper.questions.map(q=>q.type),['subjective']);assert.equal(paper.totalScore,20)
}
const invoke=(a,strict=true)=>new Promise((ok,no)=>{
 const p=spawn(adb,['-s',serial,...a],{windowsHide:true});let data=''
 const timer=setTimeout(()=>{p.kill();no(Error('adb timeout '+a[0]))},a.includes('instrument')?240000:60000)
 p.stdout.on('data',b=>data+=b);p.stderr.on('data',b=>data+=b)
 p.on('error',e=>{clearTimeout(timer);no(e)});p.on('close',c=>{clearTimeout(timer);if(strict&&c!==0)no(Error(a[0]+' failed '+data.slice(-1200)));else ok(data.trim())})
})
const run=async(clazz,method,extra)=>{
 const out=await invoke(['shell','am','instrument','-w','-r','-e','class','com.lytree.qbank.'+clazz+'#'+method,'-e','subjectiveTransferQa','true',...extra,pkg+'.test/androidx.test.runner.AndroidJUnitRunner'])
 writeFileSync(join(srcRoot,method+'.log'),out)
 console.log(out);assert.match(out,/OK \(1 test\)/);assert(!/INSTRUMENTATION_FAILED|FAILURES!!!/.test(out))
 return out
}
const stop=()=>invoke(['shell','am','force-stop',pkg])
const reverse=()=>invoke(['reverse','--list'])
let initial=null,pushed=false,zipDevice=null,zipSha=null,exportStarted=false
const mapped=[]
try{
 assert.equal(await invoke(['get-state']),'device')
 assert.match(await invoke(['shell','pm','path',pkg]),/^package:/)
 assert.match(await invoke(['shell','pm','path',pkg+'.test']),/^package:/)
 initial=await reverse()
 for(const port of [38638,38639]){
   assert(!initial.includes('tcp:'+port))
   await invoke(['reverse','--no-rebind','tcp:'+port,'tcp:'+port]);mapped.push(port)
 }
 assert.match(await invoke(['shell','ls',devicePng],false),/No such file|not found/i)
 await invoke(['push',png,devicePng]);pushed=true
 assert.equal((await invoke(['shell','sha256sum',devicePng])).split(/\s+/)[0],rawSha)
 await invoke(['shell','am','broadcast','-a','android.intent.action.MEDIA_SCANNER_SCAN_FILE','-d','file://'+devicePng])
 const made=await run('NativeMixedPracticeInstrumentedTest','actualSubjectiveDownloadOriginalSubmitV3',['-e','base',src.origin,'-e','identifier','qa-holistic','-e','password','qa-holistic-private-2026!'])
 const produced=await records(src);assert.equal(produced.length,1)
 const gid=produced[0].gid;assert.match(gid,/^[a-f0-9-]{36}$/)
 const before=await detail(src,gid),frozen=await manifest(src,gid)
 assert.equal(before.status,'done');assert.equal(before.answers.length,1);assert.equal(before.fullScore,20)
 assert.equal(frozen.pages.length,1);assert.equal(frozen.pages[0].sha256,rawSha);assert(frozen.frozenAnswerRev>0&&frozen.frozenAt>0)
 assert.equal((await records(src)).length,1);assert.equal((await records(dst)).length,0)
 const sessionArgs=(s,role)=>['-e',role+'Base',s.origin,'-e',role+'Identifier','qa-holistic','-e',role+'Token',s.token,'-e',role+'Account',s.account]
 const common=[...sessionArgs(src,'source'),...sessionArgs(dst,'target'),'-e','recordGid',gid]
 assert.equal((await invoke(["shell","find","/sdcard/Download","-maxdepth","2","-type","f","-name","fenbi-private-record-transfer-v3*.zip"])).trim(),"","Refusing to overwrite an existing v3 file")
 await stop()
 exportStarted=true
 const migrated=await run('NativeMixedTransferInstrumentedTest','signedSubjectiveV3NativeExportAndImport',common)
 const candidates=(await invoke(["shell","find","/sdcard/Download","-maxdepth","2","-type","f","-name","fenbi-private-record-transfer-v3*.zip"])).split(/\r?\n/).filter(p=>/\/fenbi-private-record-transfer-v3(?:-[0-9]+)?\.zip$/.test(p))
 const valid=[]
 for(const path of candidates){const n=Number(await invoke(["shell","stat","-c","%s",path]));if(n>0)valid.push(path)}
 assert.equal(valid.length,1,"Expected exactly one nonempty actual v3 output")
 const name=basename(valid[0])
 for(const folder of ['/sdcard/Download/','/sdcard/Download/Fenbi/']){
   const path=folder+name, result=await invoke(['shell','sha256sum',path],false)
   if(/^[a-f0-9]{64}\s/.test(result)){zipDevice=path;zipSha=result.split(/\s+/)[0];break}
 }
 assert(zipDevice&&zipSha)
 const zipPath=join(srcRoot,'native-subjective-v3.zip')
 await invoke(['pull',zipDevice,zipPath]);const bytes=readFileSync(zipPath);assert.equal(hash(bytes),zipSha)
 const imported=await detail(dst,gid),m=await manifest(dst,gid)
 const stable=x=>x.answers.map(q=>[q.questionGid,q.userAnswer,q.full,q.earned,q.pendingReview,q.privatePageCount,q.snapshotSourceQuestionRev,q.snapshotFingerprint,q.gradingSource])
 assert.equal(imported.rev,before.rev);assert.equal(imported.score,before.score);assert.deepEqual(stable(imported),stable(before))
 assert.deepEqual(m.pages,frozen.pages);assert.equal(m.frozenAnswerRev,frozen.frozenAnswerRev)
 await stop()
 await run('NativeMixedTransferInstrumentedTest','reopenExactSubjectivePackageReadOnly',[...common,'-e','savedName',name])
 assert.deepEqual(await detail(dst,gid),imported);assert.deepEqual(await detail(src,gid),before)
 assert.equal((await records(src)).length,1);assert.equal((await records(dst)).length,1)
 for(const s of [src,dst])assert.equal((await json(s,'/__qa/evidence')).calls,0)
 const evidence={gid,score:imported.score,full:imported.fullScore,pending:imported.answers.filter(q=>q.pendingReview).length,zipBytes:bytes.length,zipSha,rawSha,frozenAnswerRev:frozen.frozenAnswerRev,sourceRecords:1,targetRecords:1,modelCalls:0}
 writeFileSync(join(srcRoot,'native-subjective-evidence.json'),JSON.stringify(evidence,null,2));console.log('NATIVE_SUBJECTIVE_PASS '+JSON.stringify(evidence))
}finally{
 const errors=[];const clean=async f=>{try{await f()}catch(e){errors.push(e)}}
 await clean(stop)
 for(const port of mapped)await clean(async()=>{if((await reverse()).includes('tcp:'+port+' tcp:'+port))await invoke(['reverse','--remove','tcp:'+port]);else assert(!(await reverse()).includes('tcp:'+port),'unexpected mapping')})
 if(pushed)await clean(async()=>{if((await invoke(['shell','sha256sum',devicePng],false)).split(/\s+/)[0]===rawSha)await invoke(['shell','rm',devicePng])})
 if(exportStarted)await clean(async()=>{const zero="/sdcard/Download/fenbi-private-record-transfer-v3.zip";if((await invoke(["shell","sha256sum",zero],false)).split(/\s+/)[0]==="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")await invoke(["shell","rm",zero])})
 if(zipDevice&&zipSha)await clean(async()=>{if((await invoke(['shell','sha256sum',zipDevice],false)).split(/\s+/)[0]===zipSha)await invoke(['shell','rm',zipDevice])})
 if(initial!==null)await clean(async()=>assert.deepEqual((await reverse()).split(/\r?\n/).sort(),initial.split(/\r?\n/).sort()))
 if(errors.length)throw new AggregateError(errors,'QA cleanup incomplete')
}
