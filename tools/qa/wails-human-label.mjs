// QA reproduction helper organized from a successful disposable local run; this exact repository copy has only passed node --check.
// Actual Wails human label retained for previous disposable P4 real-human-confirmed 18-point record.
// Usage: node tools/qa/wails-human-label.mjs <isolated build root> <synthetic P4 database>
// The input must be a FenbiWailsHolistic-* isolated temp database; it is read-only.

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

try{
 const input=process.argv[3];assert(input.startsWith(tmpdir())&&input.includes('FenbiWailsHolistic-')&&input.endsWith('web-desktop.sqlite'));
 const d=new DatabaseSync(input,{readOnly:true});const rec=d.prepare('SELECT * FROM records').get();const ans=d.prepare('SELECT * FROM record_answers').get();assert.equal(ans.grading_source,'human');assert.equal(rec.score,18);const {backup}=await import('node:sqlite');await backup(d,join(data,'web-desktop.sqlite'));d.close();
 await startTarget();await target.click('成绩');await target.clickContains('合成');await target.until("document.body.innerText.includes('人工修订')");const text=await target.ev('document.body.innerText');assert(text.includes('曾人工修订')&&text.includes('18'));await stopTarget();const after=new DatabaseSync(join(data,'web-desktop.sqlite'),{readOnly:true});assert.equal(after.prepare('SELECT * FROM record_answers').get().rev,ans.rev);assert.equal(after.prepare('SELECT score FROM records').get().score,18);after.close();console.log('PASS actual human-confirmed old report preserves human label and 18 points, no write');
}finally{await stopTarget()}
