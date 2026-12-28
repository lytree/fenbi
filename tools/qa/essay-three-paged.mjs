// Isolated real-client QA: actual Wails/WebView2, Edge, and MuMu instance 1 ONLY.
// Usage: node tools/qa/essay-three-paged.mjs <fresh temp QA root> <isolated Wails exe>
// Seed with essay-three-platform-host; copy bankqa.apk and bankqa-test.apk built with a QA applicationId.
// Two real UI records, 3 real human-comment cards, 30 isolated API scale-fixture cards. Never replay against an existing QA DB.

import {spawn,execFileSync} from 'node:child_process';import {readFileSync,writeFileSync,existsSync,mkdirSync,copyFileSync} from 'node:fs';import {join,dirname,resolve} from 'node:path';import {tmpdir} from 'node:os';import {createServer} from 'node:net';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
const qa=resolve(process.argv[2]||''),exe=resolve(process.argv[3]||''),mode='core';
assert(qa.startsWith(resolve(tmpdir())+'\\')&&qa.includes('FenbiEssayThreeQA-')&&exe.startsWith(resolve(tmpdir())+'\\')&&exe.includes('QA-')&&exe.endsWith('QBank.Desktop.exe'));assert.equal(mode,'core');assert(existsSync(join(qa,'data','web-desktop.sqlite'))&&existsSync(exe));assert(!existsSync(join(qa,'gid.txt')));writeFileSync(join(qa,'gid.txt'),'paged run started',{flag:'wx'});
const srv=createServer();await new Promise(ok=>srv.listen(0,'127.0.0.1',ok));const debugPort=srv.address().port;await new Promise(ok=>srv.close(ok));const sleep=ms=>new Promise(r=>setTimeout(r,ms));let base='',desktop,edge,wails,ep,android,reverse=false,installed=false;
const adb=process.env.FENBI_QA_ADB||'E:/android-sdk/platform-tools/adb.exe',id='127.0.0.1:16416',pkg='com.lytree.qbank.bankqa',external='/sdcard/Android/data/'+pkg+'/files/';
const adbCall=(...a)=>execFileSync(adb,['-s',id,...a],{encoding:'utf8',timeout:20000,windowsHide:true}).trim();
async function wait(get,label,timeout=45000){let end=Date.now()+timeout,last;while(Date.now()<end){try{let r=await get();if(r)return r}catch(e){last=e}await sleep(250)}throw Error(label+(last?' '+last.message:''))}
function run(exe,args,env,log,cwd=dirname(exe)){const p=spawn(exe,args,{env,cwd,windowsHide:true,stdio:['ignore','pipe','pipe']});for(const s of [p.stdout,p.stderr])s.on('data',x=>writeFileSync(join(qa,log),x,{flag:'a'}));return p}
async function stop(p){if(p&&p.exitCode===null){const c=spawn('taskkill.exe',['/PID',String(p.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});await new Promise(ok=>c.once('exit',ok))}}
async function connect(port,tag){
 const tab=await wait(async()=>{const ts=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();return ts.find(x=>x.type==='page'&&(tag==='edge'||x.url.includes('/client/'))) },tag+' tab');
 const ws=new WebSocket(tab.webSocketDebuggerUrl),pending=new Map(),errors=[],requests=[],dialogs=[];let i=0;
 ws.addEventListener('message',({data})=>{const m=JSON.parse(data);if(m.id){const f=pending.get(m.id);pending.delete(m.id);m.error?f?.[1](Error(m.error.message)):f?.[0](m.result)}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);if(m.method==='Network.requestWillBeSent')requests.push({url:m.params.request.url,method:m.params.request.method});if(m.method==='Page.javascriptDialogOpening'){dialogs.push(m.params.message);void cdp('Page.handleJavaScriptDialog',{accept:true})}});
 await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})});
 const cdp=(method,params={})=>new Promise((r,j)=>{const n=++i;const timeout=setTimeout(()=>{pending.delete(n);j(Error(tag+' CDP timeout '+method))},12000);pending.set(n,[v=>{clearTimeout(timeout);r(v)},e=>{clearTimeout(timeout);j(e)}]);ws.send(JSON.stringify({id:n,method,params}))});
 const ev=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value};
 const until=async(expr,label,timeout=45000)=>{try{await wait(()=>ev(expr),label,timeout)}catch(e){console.log(tag,label,await ev('document.body?.innerText').catch(()=>''));throw e}};
 const click=t=>ev('Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()==='+JSON.stringify(t)+'&&!b.disabled).click()');
 const fill=(sel,t)=>ev('(()=>{let e=document.querySelector('+JSON.stringify(sel)+');e.value='+JSON.stringify(t)+';e.dispatchEvent(new Event("input",{bubbles:true}));})()');
 const shot=async n=>{const r=await cdp('Page.captureScreenshot',{format:'png'});writeFileSync(join(qa,n),Buffer.from(r.data,'base64'))};
 await cdp('Page.enable');await cdp('Network.enable');await cdp('Runtime.enable');
 return {ws,cdp,ev,until,click,fill,shot,errors,requests,dialogs};
}
const answer='textarea[aria-label="文字作答"]';
const checkText=v=>'document.querySelector('+JSON.stringify(answer)+')?.value==='+JSON.stringify(v);
const flags=['EnableEssayLearning','EnableEssayConfigurationStorage','EnablePrivateAnswerPages','EnableEssayAttemptClock','EnableEssaySubmissionPreview','EnableEssayCatalogPreview','EnableEssayStudyPreview','EnableEssayGradingPreview','EnableEssayRecitationPreview'];
const env={...process.env};for(const k of Object.keys(env))if(/^(AI__|QBANK_|Training__|WEBVIEW2_|Db__|Files__|Web__|ASPNETCORE_)/i.test(k))delete env[k];for(const g of flags)env['Training__'+g]='true';env.AI__BaseUrl='http://127.0.0.1:1';env.AI__ApiKey='qa-only';env.AI__Model='qa-offline';env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port='+debugPort+' --disable-background-networking --disable-sync --disable-extensions';

try{
if(mode==='core'){
 wails=run(exe,['--desktop-data-dir',join(qa,'data'),'--qa-hidden'],env,'wails.log');
 desktop=await connect(debugPort,'desktop');
 base=await wait(async()=>{const v=await desktop.ev('location.origin');return /^http:\/\/127\.0\.0\.1:879[0-9]$/.test(v)?v:null},'isolated desktop origin');writeFileSync(join(qa,'base.url'),base);
 const tokenData=await wait(async()=>{const r=await desktop.ev("JSON.parse(localStorage.getItem('qbank-server-session')||'null')");return r?.token?r:null},'desktop session');
 assert.equal(tokenData.accountId,'qa-three-owner');
 const headers={Authorization:'Bearer '+tokenData.token};const get=async u=>{let r=await fetch(base+u,{headers});assert(r.ok,u+' '+r.status);return r.json()};
 const prof=join(qa,'edge-profile-new');mkdirSync(prof);
 ep=run('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--window-size=1440,1000','--no-first-run','--disable-background-networking','--disable-extensions','--remote-debugging-port=0','--user-data-dir='+prof,'about:blank'],process.env,'edge.log');
 let fp=join(prof,'DevToolsActivePort');await wait(()=>existsSync(fp),'Edge debug');edge=await connect(Number(readFileSync(fp,'utf8').split(/\r?\n/)[0]),'edge');await edge.cdp('Page.navigate',{url:base+'/client/?view=essay'});
 const root='/v1/client/essay-attempts';
 async function mutate(path,body,expected=200){const r=await fetch(base+path,{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)});if(expected===200){assert(r.ok,path+' '+r.status);return r.json()}assert.equal(r.status,expected);return null}
 const rec=(gid,q)=>root+'/'+gid+'/recitation/'+q;
 const queuePath=root+'/recitation-queue?limit=30';
 async function fullQueue(){const first=await get(queuePath);assert.equal(first.schemaVersion,1);const second=first.next?await get(queuePath+'&afterDue='+first.next.afterDue+'&afterGid='+first.next.afterGid):null;return {first,second,all:[...first.entries,...(second?.entries??[])].map(x=>x.card)}}
 async function catalog(t){await t.cdp('Page.navigate',{url:base+'/client/?view=essay'});await t.until('document.body.innerText.includes("专项成绩统计")&&!!Array.from(document.querySelectorAll("select")).find(e=>Array.from(e.options).some(o=>o.value==="practice"))','catalog ready');const s=await t.ev("JSON.parse(localStorage.getItem('qbank-server-session'))");assert.equal(s.accountId,tokenData.accountId)}
 async function start(t,index,text){
  await catalog(t);await t.ev("(()=>{const q=Array.from(document.querySelectorAll('select')).find(e=>Array.from(e.options).some(o=>o.value==='practice'));q.value='practice';q.dispatchEvent(new Event('change',{bubbles:true}));})()");
  await t.until('document.querySelectorAll("input[type=checkbox]").length===2','two question choices');await t.ev('document.querySelectorAll("input[type=checkbox]")['+index+'].click()');await t.click('开始训练');
  await t.until('!!document.querySelector('+JSON.stringify(answer)+')','actual answer');const gid=await t.ev("new URL(location.href).searchParams.get('record')");assert(gid);
  await t.fill(answer,text);await t.click('保存文字');await t.until('document.body.innerText.includes("已接收")||document.body.innerText.includes("收到相同")','explicit save');
  await t.click('交卷并冻结');await t.until('document.body.innerText.includes("已交卷")','submitted');
  const s=await get(root+'/'+gid+'/drafts');assert(s.attempt.submitted&&s.questions.length===1);return gid
 }
 async function grade(t,gid,score,comment){
  await t.cdp('Page.navigate',{url:base+'/client/?view=essay&record='+gid});
  await t.until('!!Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="人工整题评分"&&!b.disabled)','grading loaded');await t.click('人工整题评分');await t.fill('input[aria-label="申论整题得分"]',String(score));await t.fill('textarea[aria-label="申论人工评语"]',comment);await t.click('确认正式成绩');await t.until('!!document.querySelector(".modal-mask:not(.hidden) .modal")','confirm grade');await t.ev("document.querySelector('.modal-mask:not(.hidden) .mfoot .primary').click()");await t.until('document.body.innerText.includes("人工成绩已确认")','human grade receipt');
 }
 const section='[aria-label="论点金句摘录"]';
 async function excerpt(t,gid,q,comment,note){
  await t.cdp('Page.navigate',{url:base+'/client/?view=essay&record='+gid});await t.until('document.body.innerText.includes("已交卷")','submitted record');await t.click('读取摘录来源');await t.until('!!document.querySelector('+JSON.stringify(section+' select')+')','actual sources');
  await t.ev('(()=>{const el=document.querySelector('+JSON.stringify(section+' select')+');const o=Array.from(el.options).find(x=>x.textContent.includes("人工确认评语"));if(!o)throw Error("no confirmed human comment");el.value=o.value;el.dispatchEvent(new Event("change",{bubbles:true}))})()');
  await t.until('document.querySelector('+JSON.stringify(section+' .essay-material')+')?.textContent==='+JSON.stringify(comment),'frozen comment exact source');
  await t.fill(section+' textarea',comment);await t.ev('(()=>{const el=document.querySelectorAll('+JSON.stringify(section+' textarea')+')[1];el.value='+JSON.stringify(note)+';el.dispatchEvent(new Event("input",{bubbles:true}))})()');
  await t.click('保存摘录');await t.until('Array.from(document.querySelectorAll(".essay-recitation-card")).some(c=>c.innerText.includes('+JSON.stringify(note)+'))','actual excerpt created');
  await t.ev('Array.from(document.querySelectorAll(".essay-recitation-card")).find(c=>c.innerText.includes('+JSON.stringify(note)+')).querySelector("button:last-of-type").click()');
  let state=await wait(async()=>{const s=await get(rec(gid,q));return s.cards.some(c=>c.note===note&&c.queued)?s:null},'explicit queue receipt');
  let c=state.cards.find(c=>c.note===note);assert.equal(c.sourceKind,'confirmed_comment');assert.equal(c.excerpt,comment);return c
 }
 const r1=await start(edge,0,'EDGE-PAGE-Q1');const r2=await start(desktop,1,'WAILS-PAGE-Q2');assert.notEqual(r1,r2);
 await grade(edge,r1,13.5,'明确问题，细化公共服务措施。');
 const src1=(await get(rec(r1,'q1'))).sources.find(x=>x.sourceKind==='confirmed_comment');assert(src1);
 const old=await excerpt(edge,r1,'q1',src1.text,'EDGE-HUMAN-OLD');
 const bodyOld={schemaVersion:1,configRevision:1,sourceKind:src1.sourceKind,sourceRevision:src1.sourceRevision,kind:old.kind,excerpt:old.excerpt,note:old.note};
 assert.equal((await mutate(rec(r1,'q1'),bodyOld)).gid,old.gid); // exact replay only
 await grade(desktop,r1,13.5,'聚焦治理成效，完善阅读空间。');
 const s1=await get(rec(r1,'q1')),src2=s1.sources.find(x=>x.sourceKind==='confirmed_comment');
 assert(src2.sourceRevision>src1.sourceRevision&&src2.text!==src1.text);
 assert.deepEqual(s1.cards.find(c=>c.gid===old.gid),old);
 await mutate(rec(r1,'q1'),bodyOld,409); // stale human source is never silently rebuilt
 const newer=await excerpt(desktop,r1,'q1',src2.text,'WAILS-HUMAN-NEW');
 assert.notEqual(newer.sourceHash,old.sourceHash);assert.notEqual(newer.sourceRevision,old.sourceRevision);
 await grade(desktop,r2,14,'采用明确措施，完善服务体系。');writeFileSync(join(qa,'gid.txt'),JSON.stringify({r1,r2}));
 console.log('ACTUAL_TWO_RECORDS_AND_REVISED_COMMENT',r1,r2,src1.sourceRevision,src2.sourceRevision);
 // Scale fixture only: 30 distinct exact frozen material substrings via actual API, not claimed as UI creation.
 const material=(await get(rec(r1,'q1'))).sources.filter(x=>x.sourceKind==='material');assert.equal(material.length,2);
 const generated=[];
 for(const [j,s] of material.entries()){
  const unique=[...new Set([2,3].flatMap(len=>Array.from({length:s.text.length-len+1},(_,i)=>s.text.slice(i,i+len))))].filter(x=>x.trim().length>=2);
  assert(unique.length>=15);
  for(let i=0;i<15;i++){const note='FIXTURE-'+j+'-'+String(i).padStart(2,'0');const c=await mutate(rec(r1,'q1'),{schemaVersion:1,configRevision:1,sourceKind:'material',sourceRevision:s.sourceRevision,materialGid:s.materialGid,paragraphId:s.paragraphId,kind:'phrase',excerpt:unique[i],note});const queued=await mutate(rec(r1,'q1')+'/'+c.gid+'/action',{schemaVersion:1,baseRev:c.revision,action:'queue',note:''});generated.push(queued)}
 }
 assert.equal(new Set(generated.map(c=>c.gid)).size,30);
 const beforeNative=await fullQueue();assert.equal(beforeNative.first.totalDue,32);assert.equal(beforeNative.first.entries.length,30);assert.equal(beforeNative.second.entries.length,2);
 async function uiQueue(t,n,finalCount){await catalog(t);await t.click('读取到期复习');await t.until('document.body.innerText.includes("服务端到期 '+n+' 张 · 已加载 30 张")','UI first30');const actual=async()=>t.ev('document.querySelectorAll(".essay-review-entry").length');assert.equal(await actual(),30);await t.click('加载更多到期摘录');await t.until('document.body.innerText.includes("服务端到期 '+n+' 张 · 已加载 '+finalCount+' 张")','UI next page');assert.equal(await actual(),finalCount);assert(await t.ev('!Array.from(document.querySelectorAll("button")).some(b=>b.textContent==="加载更多到期摘录")'))}
 async function readNotes(t,expected){await t.ev('(()=>{for(const row of document.querySelectorAll(".essay-review-entry")){Array.from(row.querySelectorAll("button")).find(x=>x.textContent==="显示摘录")?.click()}})()');await t.until('Array.from(document.querySelectorAll(".essay-review-entry")).every(x=>x.querySelectorAll(".essay-material").length===2)','all actual notes visible');const actual=await t.ev('Array.from(document.querySelectorAll(".essay-review-entry")).map(x=>Array.from(x.querySelectorAll(".essay-material")).at(-1)?.textContent)');assert.deepEqual(actual,expected.map(x=>x.note));return actual}
 await uiQueue(edge,32,32);await readNotes(edge,beforeNative.all);await edge.shot('edge-page-before-native.png');
 execFileSync(adb,['connect',id],{encoding:'utf8',windowsHide:true,timeout:15000});await wait(()=>adbCall('shell','getprop','sys.boot_completed')==='1','MuMu1 boot',120000);assert(adbCall('shell','wm','size').includes('1080x1920')&&adbCall('shell','wm','density').includes('280'));assert.equal(adbCall('reverse','--list'),'');assert(!adbCall('shell','pm','list','packages',pkg).includes(pkg),'bankqa preinstalled');
 adbCall('reverse','tcp:51925','tcp:'+new URL(base).port);reverse=true;installed=true;adbCall('install','-r',join(qa,'bankqa.apk'));adbCall('install','-r',join(qa,'bankqa-test.apk'));
 android=run(adb,['-s',id,'shell','am','instrument','-w','-r','-e','class','com.lytree.qbank.NativeEssayStudyToolsInstrumentedTest#actualPagedQueueAndConfirmedComment','-e','essayToolsQa','true','-e','base','http://127.0.0.1:51925','-e','identifier','qa-three','-e','accountId',tokenData.accountId,'-e','token',tokenData.token,'-e','webRecord',r2,pkg+'.test/androidx.test.runner.AndroidJUnitRunner'],process.env,'android-paged.log');
 await wait(()=>android.exitCode!==null,'Android instrumentation',90000);const al=readFileSync(join(qa,'android-paged.log'),'utf8');assert(al.includes('OK (1 test)'),al);
 for(const p of ['essay-paged-android-tail.png','essay-paged-android-after.png','essay-paged-android-actions.txt'])adbCall('pull',external+p,join(qa,p));
 const actions=JSON.parse(readFileSync(join(qa,'essay-paged-android-actions.txt'),'utf8'));const after=await fullQueue();assert.equal(after.first.totalDue,32);assert.equal(after.second.entries.length,2);assert.equal(new Set(after.all.map(c=>c.gid)).size,32);assert(!after.all.some(c=>c.gid===actions.known));assert(after.all.some(c=>c.gid===actions.again));
 const actualNative=(await get(rec(r2,'q2'))).cards.find(c=>c.note==='ANDROID-HUMAN-COMMENT');assert(actualNative?.queued&&actualNative.sourceKind==='confirmed_comment');
 await uiQueue(desktop,32,32);await readNotes(desktop,after.all);console.log('WAILS_ACTUAL_PAGINATION_PASS');
 await uiQueue(edge,32,32);await readNotes(edge,after.all);await edge.shot('edge-page-after-native.png');
 const firstRecord=await get(rec(r1,'q1')),secondRecord=await get(rec(r2,'q2')),cards=[...firstRecord.cards,...secondRecord.cards];assert.equal(cards.length,33);
 assert.equal(cards.filter(c=>c.sourceKind==='confirmed_comment').length,3);assert.equal(new Set(cards.filter(c=>c.sourceKind==='confirmed_comment').map(c=>c.sourceHash)).size,3);
 const known=cards.find(c=>c.gid===actions.known),again=cards.find(c=>c.gid===actions.again);assert.equal(known.reviewCount,1);assert.equal(again.reviewCount,1);assert.equal(known.nextReviewAt,actions.knownDue);assert.equal(again.nextReviewAt,actions.againDue);assert(known.nextReviewAt>after.first.serverNow&&again.nextReviewAt<=after.first.serverNow);
 assert.equal(desktop.errors.length+edge.errors.length,0);assert.equal(desktop.requests.concat(edge.requests).filter(x=>/^https?:/.test(x.url)&&!x.url.startsWith(base)).length,0);
 writeFileSync(join(qa,'paged-evidence.json'),JSON.stringify({r1,r2,owner:tokenData.accountId,actualCards:3,fixtureCards:30,allCards:33,oldSourceRevision:src1.sourceRevision,newSourceRevision:src2.sourceRevision,sourceHashes:[old.sourceHash,newer.sourceHash,actualNative.sourceHash],dueBefore:32,dueAfter:32,androidBefore:33,pages:[30,2],staleSource:409,known:actions.known,again:actions.again,knownDue:known.nextReviewAt,againDue:again.nextReviewAt,errors:0,external:0},null,2));console.log('THREE_PAGED_PASS');
}
}finally{
try{if(android?.exitCode===null)await stop(android)}catch{}
if(installed){try{adbCall('shell','am','force-stop',pkg);for(const p of ['essay-paged-android-tail.png','essay-paged-android-after.png','essay-paged-android-actions.txt'])adbCall('shell','rm','-f',external+p);adbCall('uninstall',pkg+'.test');adbCall('uninstall',pkg)}catch(e){console.log('device cleanup',e.message)}}
if(reverse)try{adbCall('reverse','--remove','tcp:51925')}catch{}
edge?.ws.close();desktop?.ws.close();await stop(ep);await stop(wails);
}
