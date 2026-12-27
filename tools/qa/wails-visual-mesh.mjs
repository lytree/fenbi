// QA reproduction helper organized from a successful disposable local run; this exact repository copy has only passed node --check.
// Actual Wails static mesh playback, separate copy of disposable v4 transfer fixture.
// Run wails-record-transfer-v4.mjs first and pass its printed fixtureDatabase:
// node tools/qa/wails-visual-mesh.mjs <isolated build root> <fixtureDatabase>
// Requires the human-label fix in the candidate frontend. No production I/O.
// Source database is only opened read-only; hashes are corrupted solely in new QA copy.

import {spawn} from 'node:child_process';
import {mkdtempSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
const snap=process.argv[2], dir=mkdtempSync(join(tmpdir(),'FenbiWailsV4-')), data=join(dir,'target');
const sourceDir=join(tmpdir(),'FenbiHolisticHost-'+Date.now()+'-v3');mkdirSync(data);
let host,edge,wails,source,target,sourceSession,targetSession;
const errors=[],requests=[],dialogs=[];
const hash=x=>createHash('sha256').update(x).digest('hex');
const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(get,label,timeout=30000){const until=Date.now()+timeout;while(Date.now()<until){try{const v=await get();if(v)return v}catch{}await sleep(150)}throw Error('timeout: '+label)}
const free=async()=>{let s=createServer();await new Promise(ok=>s.listen(0,'127.0.0.1',ok));const n=s.address().port;await new Promise(ok=>s.close(ok));return n};
const cleanEnv=()=>{let env={...process.env};for(const k of Object.keys(env))if(/^(AI__|QBANK_|Training__|WEBVIEW2_|Db__|Files__|Web__|ASPNETCORE_)/i.test(k))delete env[k];return {...env,Training__EnablePrivateAnswerPages:'true',Training__EnablePrivateAnswerPackages:'true',Training__EnablePrivateAnswerTransfers:'true',Training__EnablePrivateRecordTransfers:'true',Training__EnablePrivateMixedRecordTransfers:'true',Training__EnableVisualSceneReview:'true',Training__EnableVisualMeshSceneReview:'true',AI__BaseUrl:'http://127.0.0.1:1',AI__ApiKey:'qa-only',AI__Model:'qa-offline'}};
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

try {
 const input=process.argv[3];assert(input&&input.startsWith(tmpdir())&&input.includes('FenbiWailsV4-')&&input.endsWith('web-desktop.sqlite'));
 const src=new DatabaseSync(input,{readOnly:true});const {backup}=await import('node:sqlite');await backup(src,join(data,'web-desktop.sqlite'));src.close();
 const dbPath=join(data,'web-desktop.sqlite'), fa=new DatabaseSync(dbPath,{readOnly:true}), rec=fa.prepare('SELECT * FROM records').get(),gid=rec.gid;
 const scene=fa.prepare("SELECT * FROM visual_scene_versions WHERE kind='static-mesh' AND revision=1").get(), later=fa.prepare("SELECT * FROM visual_scene_versions WHERE kind='static-mesh' AND revision=2").get();assert(scene.published_at<=rec.submitted_at&&later.published_at>rec.submitted_at);const before=JSON.stringify(rec),answers=JSON.stringify(fa.prepare('SELECT * FROM record_answers ORDER BY position').all());fa.close();
 const btn='空间网格复盘',route='/v1/records/'+gid+'/questions/'+scene.question_gid+'/visual-scene/static-mesh';
 const openReport=async()=>{await target.click('成绩');await target.clickContains('合成');await target.until("document.body.innerText.includes('批改本题')");assert(!await target.ev("document.body.innerText.includes('人工修订')"));await target.click('下一题 ›');await target.until("document.body.innerText.includes('第 2 题')")};
 await startTarget({Training__EnableVisualMeshSceneReview:'false'});await openReport();await sleep(300);assert(!await target.ev("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==="+JSON.stringify(btn)+")"));
 const denied=await fetch(target.origin+route,{headers:{authorization:'Bearer '+targetSession.token}});assert.equal(denied.status,404);await stopTarget();console.log('PASS real Wails default disabled static mesh hidden and unavailable');
 await startTarget();await openReport();await target.until("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==="+JSON.stringify(btn)+")");const mr=await api(target.origin,targetSession,route);assert.equal(mr.sceneRevision,1);assert.equal(mr.snapshotHash,scene.snapshot_hash);assert.equal(mr.answerEditable,false);
 const reqBefore=requests.length;await target.click(btn);const svg="document.querySelector('svg[aria-label=历史网格线框]')";await target.until(svg+"!==null");const initial=await target.ev(svg+'.innerHTML');assert(initial.includes('polygon'));
 await target.cdp('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});await target.click('主视图');const front=await target.ev(svg+'.innerHTML');assert.notEqual(front,initial);await target.click('俯视图');assert.notEqual(await target.ev(svg+'.innerHTML'),front);await target.click('左视图');assert.notEqual(await target.ev(svg+'.innerHTML'),front);await target.click('旋转');await target.ev("Object.assign(document.querySelector('input[aria-label=水平视角]'),{value:'70'}).dispatchEvent(new Event('input',{bubbles:true}))");await sleep(100);assert.notEqual(await target.ev(svg+'.innerHTML'),initial);await target.click('复位');assert.equal(await target.ev(svg+'.innerHTML'),initial);
 await target.cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await sleep(100);assert(await target.ev('document.documentElement.scrollWidth<=innerWidth'));await target.cdp('Emulation.setFocusEmulationEnabled',{enabled:true});await target.ev('document.querySelector("dialog button").focus()');await target.cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await target.cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await sleep(300);const escapeClosed=await target.ev("!document.querySelector('dialog[aria-label=历史空间网格复盘]')");if(!escapeClosed){await target.click('关闭');await target.until("!document.querySelector('dialog[aria-label=历史空间网格复盘]')")}console.log('PASS offline views/rotation/reset/390px/close; CDP Escape',escapeClosed);await target.cdp('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});assert.equal(requests.slice(reqBefore).filter(r=>r.method==='POST'||r.method==='PUT'||r.method==='DELETE').length,0);assert.equal(requests.slice(reqBefore).filter(r=>r.url.endsWith(route)).length,1);await stopTarget();
 // Corrupt only the isolated scene hash, then verify that the real service/UI fail closed.
 let d=new DatabaseSync(dbPath);d.prepare("UPDATE visual_scene_versions SET snapshot_hash=? WHERE kind='static-mesh' AND revision=1").run('f'.repeat(64));d.close();
 await startTarget();await openReport();await target.click(btn);await target.until("document.body.innerText.includes('没有与历史题版匹配')");assert.equal(await target.ev(svg+'!==null'),false);const rejected=await fetch(target.origin+route,{headers:{authorization:'Bearer '+targetSession.token}});assert.equal(rejected.status,404);await stopTarget();
 d=new DatabaseSync(dbPath,{readOnly:true});assert.equal(JSON.stringify(d.prepare('SELECT * FROM records').get()),before);assert.equal(JSON.stringify(d.prepare('SELECT * FROM record_answers ORDER BY position').all()),answers);d.close();assert.equal(errors.length,0,errors.join('\n'));assert.equal(dialogs.length,0);console.log(JSON.stringify({pass:true,gid,meshRevision:1,sceneSha:scene.snapshot_hash,offlinePlayback:true,views:3,rotateReset:true,viewport:390,escape:escapeClosed,capDisabled:true,hashMismatchRejected:true,lateSceneRejected:true,historicalReadCount:1,businessWrites:0,recordAndAnswersUnchanged:true,errors:0,dir}));
}finally{await stopTarget()}
