// QA reproduction helper organized from a successful disposable local run; this exact repository copy has only passed node --check.
// Isolated QA host prerequisite: in mixed SOURCE fixture, outgoing target account must be read from FENBI_QA_MIXED_TARGET_ACCOUNT (fallback to qa-mixed-target-account).
// The completed real run supplied that one-line override only in the isolated host snapshot; do not modify production configuration.
// Windows real-shell candidate acceptance. Requires a built isolated source tree:
// frontend/dist, QBank.Desktop Windows Release web-dist, tools/qa/holistic-host Release.
// Usage: node tools/qa/wails-record-transfer-v4.mjs <absolute isolated build root>
// The actual Wails local auto-login uses a fresh temp SQLite/profile; Edge is a
// separate source center. Only public content fixture rows are seeded in target.
// A QA-only source env mapping binds the generated account, never production.
// A temporary reviewed mesh is seeded after import for the independent replay test.
// No external AI; only exact QA-owned PIDs are terminated. Requires Node 24+.

import {spawn} from 'node:child_process';
import {mkdtempSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
const snap=process.argv[2], dir=mkdtempSync(join(tmpdir(),'FenbiWailsV4-')), data=join(dir,'target');
const sourceDir=join(tmpdir(),'FenbiHolisticHost-'+Date.now()+'-v4');mkdirSync(data);
let host,edge,wails,source,target,sourceSession,targetSession;
const errors=[],requests=[],dialogs=[];
const hash=x=>createHash('sha256').update(x).digest('hex');

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(get,label,timeout=30000){const until=Date.now()+timeout;while(Date.now()<until){try{const v=await get();if(v)return v}catch{}await sleep(150)}throw Error('timeout: '+label)}
const free=async()=>{let s=createServer();await new Promise(ok=>s.listen(0,'127.0.0.1',ok));const n=s.address().port;await new Promise(ok=>s.close(ok));return n};
const cleanEnv=()=>{let env={...process.env};for(const k of Object.keys(env))if(/^(AI__|QBANK_|Training__|WEBVIEW2_|Db__|Files__|Web__|ASPNETCORE_|FENBI_QA_)/i.test(k))delete env[k];return {...env,Training__EnablePrivateAnswerPages:'true',Training__EnablePrivateAnswerPackages:'true',Training__EnablePrivateAnswerTransfers:'true',Training__EnablePrivateRecordTransfers:'true',Training__EnablePrivateMixedRecordTransfers:'true',Training__EnableVisualSceneReview:'true',Training__EnableVisualMeshSceneReview:'true',AI__BaseUrl:'http://127.0.0.1:1',AI__ApiKey:'qa-only',AI__Model:'qa-offline'}};
const run=(exe,args,env,log,cwd=dirname(exe))=>{const p=spawn(exe,args,{cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']});const append=x=>writeFileSync(join(dir,log+'.log'),x,{flag:'a'});p.stdout.on('data',append);p.stderr.on('data',append);return p};
const stop=async p=>{if(p&&p.exitCode===null){const t=spawn('taskkill.exe',['/PID',String(p.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});await new Promise(ok=>t.once('exit',ok));await wait(()=>p.exitCode!==null,'qa exit',5000).catch(()=>{})}};
async function connect(tab,tag){const s=new WebSocket(tab.webSocketDebuggerUrl), pending=new Map();let n=0;const cdp=(method,params={})=>new Promise((ok,no)=>{let i=++n,t=setTimeout(()=>{pending.delete(i);no(Error('CDP timeout '+method))},20000);pending.set(i,{ok,no,t});s.send(JSON.stringify({id:i,method,params}))});
 s.addEventListener('message',e=>{let m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);clearTimeout(p.t);m.error?p.no(Error(m.error.message)):p.ok(m.result)}if(m.method==='Runtime.exceptionThrown')errors.push(tag+':'+m.params.exceptionDetails.text);if(m.method==='Network.requestWillBeSent')requests.push({tag,url:m.params.request.url,method:m.params.request.method});if(m.method==='Page.javascriptDialogOpening'){dialogs.push(tag);void cdp('Page.handleJavaScriptDialog',{accept:false})}});
 await new Promise((ok,no)=>{s.addEventListener('open',ok,{once:true});s.addEventListener('error',no,{once:true})});await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Network.enable');await cdp('DOM.enable');
 const ev=async(expression)=>{const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value};
 const until=async expr=>{try{await wait(()=>ev(expr),tag+':'+expr)}catch(e){console.log(tag,'DOM',await ev('document.body?.innerText').catch(()=>''));throw e}};
 const click=async label=>{const exp='Array.from(document.querySelectorAll("button,a")).find(x=>!x.disabled&&x.textContent.trim()==='+JSON.stringify(label)+')';await until('!!('+exp+')');await ev('('+exp+').click()')};
 const clickContains=async label=>{const exp='Array.from(document.querySelectorAll("button,a")).find(x=>!x.disabled&&x.textContent.includes('+JSON.stringify(label)+'))';await until('!!('+exp+')');await ev('('+exp+').click()')};
 const file=async(selector,path)=>{const d=await cdp('DOM.getDocument'),f=await cdp('DOM.querySelector',{nodeId:d.root.nodeId,selector});assert(f.nodeId);await cdp('DOM.setFileInputFiles',{nodeId:f.nodeId,files:[path]})};
 const modal=async accept=>{await until('!!document.querySelector(".modal [data-confirm-cancel]")');const text=await ev('document.querySelector(".modal[aria-modal=true]").innerText');await ev(accept?'document.querySelector(".modal .mfoot button.primary").click()':'document.querySelector(".modal [data-confirm-cancel]").click()');await until('!document.querySelector(".modal [data-confirm-cancel]")');return text};
 return {s,cdp,ev,until,click,clickContains,file,modal,origin:new URL(tab.url).origin};
}
async function api(origin,session,path,method='GET',body){assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&!origin.endsWith(':8787'));const r=await fetch(origin+path,{method,headers:{authorization:'Bearer '+session.token,...(body!==undefined?{'content-type':'application/json'}:{})},body:body!==undefined?JSON.stringify(body):undefined});const text=await r.text();if(!r.ok)throw Error(method+' '+path+' '+r.status+' '+text);return text?JSON.parse(text):null}
const exe=join(snap,'src','QBank.Desktop','bin','Release','net10.0-windows10.0.19041.0','QBank.Desktop.exe');
async function startTarget(trust={}){
 const dp=await free();wails=run(exe,['--desktop-data-dir',data,'--qa-hidden'],{...cleanEnv(),...trust,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+dp+' --disable-background-networking --disable-sync --disable-extensions'},'target-'+Date.now());
 const tab=await wait(async()=>{let l=await(await fetch('http://127.0.0.1:'+dp+'/json/list')).json();return l.find(x=>x.type==='page'&&/^http:\/\/127\.0\.0\.1:879[0-9]\/client\//.test(x.url))},'Wails target');
 target=await connect(tab,'wails-target');await target.until("(async()=>{const token=JSON.parse(localStorage.getItem('qbank-server-session')||'null')?.token;return !!token&&(await fetch('/v1/me',{headers:{authorization:'Bearer '+token}})).ok})()");
 targetSession=await target.ev("JSON.parse(localStorage.getItem('qbank-server-session'))");assert(targetSession.token);assert(existsSync(join(data,'local-webview-profile','EBWebView')));return target;
}
async function stopTarget(){target?.s.close();await stop(wails);wails=null;await sleep(500)}
try{
 console.log('QA dirs',dir,sourceDir);
 await startTarget();const tm=await api(target.origin,targetSession,'/v1/me');const ta=targetSession.accountId||tm.accountId||tm.id;assert(ta);assert.equal((await api(target.origin,targetSession,'/v1/records')).records.length,0);await stopTarget();
 const port=await free();assert(port!==8787);const so='http://127.0.0.1:'+port;
 host=run(join(snap,'tools','qa','holistic-host','bin','Release','net10.0','HolisticEvidenceHost.exe'),[String(port),sourceDir,join(snap,'frontend','dist')],{...cleanEnv(),FENBI_QA_MIXED_ROLE:'source',FENBI_QA_MIXED_TARGET_ACCOUNT:ta},'source');
 await wait(async()=>(await fetch(so+'/healthz')).ok,'real source');
 const login=await(await fetch(so+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-holistic',password:'qa-holistic-private-2026!'})})).json();sourceSession={...login,token:login.accessToken,baseUrl:so,identifier:'qa-holistic'};assert(sourceSession.token);const sm=await api(so,sourceSession,'/v1/me');const sa=sourceSession.accountId||sm.accountId||sm.id;assert(sa&&ta!==sa);
 const sourceDb=join(sourceDir,'synthetic.sqlite'),targetDb=join(data,'web-desktop.sqlite');assert(sourceDb.startsWith(sourceDir)&&targetDb.startsWith(data));
 // Clone only four public-content fixture rows, not records, users, sessions, scores or private originals.
 const d=new DatabaseSync(targetDb);d.prepare('ATTACH DATABASE ? AS src').run(sourceDb);d.exec('BEGIN');for(const table of ['libraries','paper_sets','papers','questions']){const cols=d.prepare('PRAGMA table_info('+table+')').all().map(x=>x.name);const vals=cols.map(c=>c==='account_id'?'?':c);const args=cols.includes('account_id')?[ta]:[];d.prepare('INSERT INTO main.'+table+'('+cols.join(',')+') SELECT '+vals.join(',')+' FROM src.'+table).run(...args)}d.exec('COMMIT');assert.equal(d.prepare('SELECT COUNT(*) AS n FROM records').get().n,0);assert.equal(d.prepare('SELECT COUNT(*) AS n FROM private_answer_pages').get().n,0);d.close();
 const trust={Training__PrivateOriginalTransfer__CenterId:'qa-mixed-target',Training__PrivateOriginalTransfer__Incoming__0__SourceCenterId:'qa-mixed-source',Training__PrivateOriginalTransfer__Incoming__0__SourceAccountId:sa,Training__PrivateOriginalTransfer__Incoming__0__TargetAccountId:ta,Training__PrivateOriginalTransfer__Incoming__0__SourcePublicKeyPem:readFileSync(join(sourceDir,'synthetic-public.pem'),'utf8')};
 const ep='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',profile=join(dir,'edge-profile');mkdirSync(profile);edge=run(ep,['--headless=new','--window-size=1280,900','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync','--disable-extensions','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],cleanEnv(),'edge');
 const pf=join(profile,'DevToolsActivePort');await wait(()=>existsSync(pf),'Edge debug port');const dp=Number(readFileSync(pf,'utf8').split(/\r?\n/)[0]);const tab=await wait(async()=>(await(await fetch('http://127.0.0.1:'+dp+'/json/list')).json()).find(x=>x.type==='page'),'Edge tab');source=await connect(tab,'edge-source');
 await source.cdp('Page.addScriptToEvaluateOnNewDocument',{source:'if(location.origin==='+JSON.stringify(so)+')localStorage.setItem("qbank-server-session",'+JSON.stringify(JSON.stringify(sourceSession))+')'});await source.cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:dir});await source.cdp('Page.navigate',{url:so+'/client/'});
 await source.until("document.body.innerText.includes('前往练习')||document.body.innerText.includes('开始学习')");await source.click('练习');await source.until("document.body.innerText.includes('纸质答卷练习')");await source.click('纸质答卷练习（不限时）');await source.until("!!document.querySelector('input[aria-label=选择纸质答卷图片]:not(:disabled)')");const png=join(sourceDir,'synthetic-answer.png');await source.file('input[aria-label=选择纸质答卷图片]',png);await source.until("document.body.innerText.includes('1 / 1 页')");
await source.ev("(()=>{const t=document.querySelector('.le-auto-next input');if(t?.checked)t.click()})()");
const select=async(pos,label)=>{await source.until('Array.from(document.querySelectorAll(".le-block[data-position=\\"'+pos+'\\"] .le-option .le-option-text")).some(x=>x.textContent.trim()==='+JSON.stringify(label)+')');await source.ev('Array.from(document.querySelectorAll(".le-block[data-position=\\"'+pos+'\\"] .le-option")).find(x=>x.querySelector(".le-option-text")?.textContent.trim()==='+JSON.stringify(label)+').click()')};
await select(1,'甲');await select(2,'甲');await select(2,'丙');await select(3,'正确');await source.click('交卷');await source.until("document.body.innerText.includes('批改本题')&&document.body.innerText.includes('混合纸质卷')");
const openV4=async c=>{await c.until("Array.from(document.querySelectorAll('.ge-signed-transfer summary')).some(x=>x.textContent.includes('v4'))");await c.ev("Array.from(document.querySelectorAll('.ge-signed-transfer')).find(x=>x.querySelector('summary').textContent.includes('v4')).open=true")};
await openV4(source);await source.click('中心正式判分');await source.modal(false);await source.click('中心正式判分');await source.modal(true);await source.until("!document.body.innerText.includes('请先显式执行中心正式判分')");

 const sr=await api(so,sourceSession,'/v1/records');const gid=sr.records.find(x=>x.status==='done').gid;let rec=await api(so,sourceSession,'/v1/records/'+gid), item=rec.items[0];assert.equal(item.privateSnapshotVersion,2);assert(item.sourceQuestionRev>0);const route='/v1/records/'+gid+'/questions/qa-question/private-pages',m=await api(so,sourceSession,route);const sha=hash(readFileSync(png));assert.equal(m.pages[0].sha256,sha);assert.equal(sr.records.find(x=>x.gid===gid).pendingReviewCount,1);console.log('PASS real source producer',gid,item.sourceQuestionRev,sha);
 await openV4(source);
 for(const [label,value] of [['目标中心 ID','qa-mixed-target'],['目标账户 ID',ta]])await source.ev('(()=>{const e=document.querySelector(".ge-signed-transfer[open] input[aria-label="+CSS.escape('+JSON.stringify(label)+')+"]");e.value='+JSON.stringify(value)+';e.dispatchEvent(new Event("input",{bubbles:true}))})()');
 console.log('source transfer before export',await source.ev('document.querySelector(".ge-signed-transfer").innerText'),await source.ev('Array.from(document.querySelectorAll(".ge-signed-transfer input")).map(x=>[x.value,x.disabled])'));await source.click('导出完整卷签名 ZIP');assert((await source.modal(true)).includes(ta));const zip=join(dir,'fenbi-private-mixed-record-transfer-v4.zip');await wait(()=>existsSync(zip),'signed real download');const zipHash=hash(readFileSync(zip));console.log('PASS signed ZIP export',zipHash);
 await startTarget(trust);assert.equal((await api(target.origin,targetSession,'/v1/records')).records.length,0);
 await target.click('成绩');await openV4(target);await target.file('.ge-signed-transfer[open] input[type=file]',zip);await target.click('预检完整卷');await target.until("document.body.innerText.includes('判断题 · 0 原稿页')");let txt=await target.ev('document.querySelector(".ge-signed-transfer[open]").innerText');assert(txt.includes(sa)&&txt.includes(ta)&&txt.includes(sha)&&txt.includes(zipHash));
 assert.equal((await api(target.origin,targetSession,'/v1/records')).records.length,0);
 await target.click('导入完整记录');let confirm=await target.modal(false);assert(confirm.includes(zipHash)&&confirm.includes(sa)&&confirm.includes(ta));assert.equal((await api(target.origin,targetSession,'/v1/records')).records.length,0);console.log('PASS preflight pinned key+explicit mapping+same paper; cancel zero records');
 await target.click('导入完整记录');await target.modal(true);await target.until("document.body.innerText.includes('批改本题')||document.body.innerText.includes('记录已确认')");let dst=(await api(target.origin,targetSession,'/v1/records')).records;assert.equal(dst.length,1);assert.equal(dst[0].gid,gid);assert.equal(dst[0].score,6);assert.equal(dst[0].pendingReviewCount,1);let dm=await api(target.origin,targetSession,route);assert.equal(dm.pages[0].sha256,sha);const a=await fetch(target.origin+route+'/'+encodeURIComponent(dm.pages[0].pageId),{headers:{authorization:'Bearer '+targetSession.token}});assert(a.ok);assert.equal(hash(Buffer.from(await a.arrayBuffer())),sha);console.log('PASS real Wails import one complete record same gid, score6/26 pending1, raw bytes match');
 await stopTarget();await startTarget(trust);await target.click('成绩');await target.clickContains('合成');await target.until("document.body.innerText.includes('批改本题')");dst=(await api(target.origin,targetSession,'/v1/records')).records;assert.equal(dst.length,1);assert.equal(dst[0].gid,gid);assert.equal(dst[0].pendingReviewCount,1);assert.equal((await api(target.origin,targetSession,route)).pages[0].sha256,sha);
assert.equal((await api(so,sourceSession,'/__qa/evidence')).calls,0);
const targetRecord=await api(target.origin,targetSession,'/v1/records/'+gid+'?snapshotOnly=true'),sourceRecord=await api(so,sourceSession,'/v1/records/'+gid+'?snapshotOnly=true');
assert.equal(targetRecord.score,6);assert.equal(targetRecord.fullScore,26);assert.deepEqual(targetRecord.answers.map(a=>[a.questionGid,a.userAnswer,a.earned,a.full,a.pendingReview,a.snapshotFingerprint]),sourceRecord.answers.map(a=>[a.questionGid,a.userAnswer,a.earned,a.full,a.pendingReview,a.snapshotFingerprint]));
console.log('PASS objective answer/grade evidence unchanged across v4 transfer');
await stopTarget();
// Seed only reviewed historical static mesh fixture on exact single-question frozen evidence; no record write.
const meshDb=new DatabaseSync(targetDb);const evidence=meshDb.prepare("SELECT * FROM record_question_snapshots WHERE record_gid=? AND question_gid='qa-single'").get(gid);const submitted=meshDb.prepare("SELECT submitted_at FROM records WHERE gid=?").get(gid).submitted_at;assert(evidence.source_question_rev>0);
const meshJson=JSON.stringify({vertices:[[0,0,0],[2,0,0],[2,1,0],[1,1,0],[1,2,0],[0,2,0],[0,0,1]],triangles:[[0,1,2],[0,2,3],[0,3,4],[0,4,5],[0,5,6],[0,1,6]]});
const makeScene=(n,reviewedAt)=>JSON.stringify({schemaVersion:1,kind:'static-mesh',sceneId:'mesh-qa',questionGid:'qa-single',questionRev:evidence.source_question_rev,sceneRev:n,assetHashes:[],meshJson,meshHash:hash(meshJson),humanReview:{meshHash:hash(meshJson),reviewedAt,note:'synthetic checked'}});
const insert=meshDb.prepare("INSERT INTO visual_scene_versions(account_id,question_gid,kind,revision,question_rev,question_fingerprint,snapshot_json,snapshot_hash,published_at) VALUES(?,?,'static-mesh',?,?,?,?,?,?)");
const scene=makeScene(1,submitted-300);insert.run(ta,'qa-single',1,evidence.source_question_rev,evidence.content_fingerprint,scene,hash(scene),submitted-200);
const later=makeScene(2,submitted+100);insert.run(ta,'qa-single',2,evidence.source_question_rev,evidence.content_fingerprint,later,hash(later),submitted+200);
const beforeMesh=JSON.stringify(meshDb.prepare("SELECT * FROM records WHERE gid=?").get(gid));const beforeAnswers=JSON.stringify(meshDb.prepare("SELECT * FROM record_answers WHERE record_gid=? ORDER BY position").all(gid));meshDb.close();
// The mesh fixture is deliberately synthetic, seeded only after the transfer on the disposable target.
assert.equal(errors.length,0,errors.join('\n'));assert.equal(dialogs.length,0);
assert(requests.every(r=>r.url.startsWith('http://127.0.0.1:')||r.url.startsWith('data:')||r.url.startsWith('blob:')||r.url==='about:blank'));
console.log(JSON.stringify({pass:true,version:4,gid,sha,zipHash,score:6,fullScore:26,pendingReviewCount:1,sourceQuestionRev:item.sourceQuestionRev,requests:requests.length,errors:0,dialogs:0,sourceModels:0,fixtureDatabase:targetDb,dir}));
}finally{source?.s.close();await stopTarget();await stop(edge);await stop(host)}