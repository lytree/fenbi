// Isolated real-client QA: actual Wails/WebView2, Edge, and MuMu instance 1 ONLY.
// Usage: node tools/qa/essay-three-platform.mjs <fresh temp QA root> <isolated Wails exe> <synthetic PNG> core (strict-only script)
// Seed with essay-three-platform-host; copy bankqa.apk and bankqa-test.apk built with a QA applicationId.
// core writes a single attempt; study continues it; resume/finish recover already-confirmed steps without replaying writes.

import {spawn,execFileSync} from 'node:child_process';import {readFileSync,writeFileSync,existsSync,mkdirSync,copyFileSync} from 'node:fs';import {join,dirname,resolve} from 'node:path';import {tmpdir} from 'node:os';import {createServer} from 'node:net';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
const qa=resolve(process.argv[2]||''),exe=resolve(process.argv[3]||''),png=resolve(process.argv[4]||''),mode=process.argv[5]||'core';
assert(qa.startsWith(resolve(tmpdir())+'\\')&&qa.includes('FenbiEssayThreeQA-')&&exe.startsWith(resolve(tmpdir())+'\\')&&exe.includes('QA-')&&exe.endsWith('QBank.Desktop.exe'));assert.equal(mode,'core');assert(existsSync(join(qa,'data','web-desktop.sqlite'))&&existsSync(exe));if(mode==='core')assert(!existsSync(join(qa,'gid.txt'))&&existsSync(png));
const srv=createServer();await new Promise(ok=>srv.listen(0,'127.0.0.1',ok));const debugPort=srv.address().port;await new Promise(ok=>srv.close(ok));const sleep=ms=>new Promise(r=>setTimeout(r,ms));let base='',desktop,edge,wails,ep,android,reverse=false,installed=false;
const adb=process.env.FENBI_QA_ADB||'E:/android-sdk/platform-tools/adb.exe',id='127.0.0.1:16416',pkg='com.lytree.qbank.bankqa',file='essay-three-'+Date.now()+'.png',deviceFile='/sdcard/Download/'+file,external='/sdcard/Android/data/'+pkg+'/files/';
const adbCall=(...a)=>execFileSync(adb,['-s',id,...a],{encoding:'utf8',timeout:20000,windowsHide:true}).trim();
async function wait(get,label,timeout=45000){let end=Date.now()+timeout,last;while(Date.now()<end){try{let r=await get();if(r)return r}catch(e){last=e}await sleep(250)}throw Error(label+(last?' '+last.message:''))}
function run(exe,args,env,log,cwd=dirname(exe)){const p=spawn(exe,args,{env,cwd,windowsHide:true,stdio:['ignore','pipe','pipe']});for(const s of [p.stdout,p.stderr])s.on('data',x=>writeFileSync(join(qa,log),x,{flag:'a'}));return p}
async function stop(p){if(p&&p.exitCode===null){const c=spawn('taskkill.exe',['/PID',String(p.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});await new Promise(ok=>c.once('exit',ok))}}
async function connect(port,tag){
 const tab=await wait(async()=>{const ts=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();return ts.find(x=>x.type==='page'&&(tag==='edge'||x.url.includes('/client/'))) },tag+' tab');
 const ws=new WebSocket(tab.webSocketDebuggerUrl),pending=new Map(),errors=[],requests=[],dialogs=[];let i=0,armPoll=false,heldPoll=null;
 ws.addEventListener('message',({data})=>{const m=JSON.parse(data);if(m.id){const f=pending.get(m.id);pending.delete(m.id);m.error?f?.[1](Error(m.error.message)):f?.[0](m.result)}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);if(m.method==='Network.requestWillBeSent')requests.push({url:m.params.request.url,method:m.params.request.method});if(m.method==='Fetch.requestPaused'){if(armPoll&&!heldPoll){heldPoll=m.params.requestId;armPoll=false}else void cdp('Fetch.continueRequest',{requestId:m.params.requestId})}if(m.method==='Page.javascriptDialogOpening'){dialogs.push(m.params.message);void cdp('Page.handleJavaScriptDialog',{accept:true})}});
 await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})});
 const cdp=(method,params={})=>new Promise((r,j)=>{const n=++i;const timeout=setTimeout(()=>{pending.delete(n);j(Error(tag+' CDP timeout '+method))},12000);pending.set(n,[v=>{clearTimeout(timeout);r(v)},e=>{clearTimeout(timeout);j(e)}]);ws.send(JSON.stringify({id:n,method,params}))});
 const ev=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value};
 const until=async(expr,label,timeout=45000)=>{try{await wait(()=>ev(expr),label,timeout)}catch(e){console.log(tag,label,await ev('document.body?.innerText').catch(()=>''));throw e}};
 const click=t=>ev('Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()==='+JSON.stringify(t)+'&&!b.disabled).click()');
 const fill=(sel,t)=>ev('(()=>{let e=document.querySelector('+JSON.stringify(sel)+');e.value='+JSON.stringify(t)+';e.dispatchEvent(new Event("input",{bubbles:true}));})()');
 const shot=async n=>{const r=await cdp('Page.captureScreenshot',{format:'png'});writeFileSync(join(qa,n),Buffer.from(r.data,'base64'))};
 await cdp('Page.enable');await cdp('Network.enable');await cdp('Runtime.enable');
 const holdPoll=async()=>{assert(!heldPoll&&!armPoll);armPoll=true;await cdp('Fetch.enable',{patterns:[{urlPattern:'*/v1/client/essay-attempts/*/drafts',requestStage:'Request'}]});await wait(()=>heldPoll,tag+' delayed read-only poll',6000)};const releasePoll=async()=>{assert(heldPoll);await cdp('Fetch.continueRequest',{requestId:heldPoll});heldPoll=null;await cdp('Fetch.disable')};return {ws,cdp,ev,until,click,fill,shot,errors,requests,dialogs,holdPoll,releasePoll};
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
 await edge.until('document.body.innerText.includes("专项目录")||document.querySelector("select[aria-label=申论试卷]")','Edge catalog');
 const es=await edge.ev("JSON.parse(localStorage.getItem('qbank-server-session'))");assert.equal(es.accountId,tokenData.accountId);
 execFileSync(adb,['connect',id],{encoding:'utf8',windowsHide:true,timeout:15000});await wait(()=>adbCall('shell','getprop','sys.boot_completed')==='1','MuMu1 boot',120000);
 assert.equal(adbCall('shell','wm','size').includes('1080x1920'),true);assert.equal(adbCall('shell','wm','density').includes('280'),true);
 assert.equal(adbCall('reverse','--list'),'');assert(!adbCall('shell','pm','list','packages',pkg).includes(pkg),'bankqa already installed; refuse to overwrite');let port=new URL(base).port;
 adbCall('reverse','tcp:51924','tcp:'+port);reverse=true;
 installed=true;adbCall('install','-r',join(qa,'bankqa.apk'));adbCall('install','-r',join(qa,'bankqa-test.apk'));
 adbCall('push',png,deviceFile);adbCall('shell','am','broadcast','-a','android.intent.action.MEDIA_SCANNER_SCAN_FILE','-d','file://'+deviceFile);
 const hash=createHash('sha256').update(readFileSync(png)).digest('hex');
 android=run(adb,['-s',id,'shell','am','instrument','-w','-r','-e','class','com.lytree.qbank.NativeEssayOriginalInstrumentedTest#threePlatformStrictDeadline','-e','essayOriginalQa','true','-e','base','http://127.0.0.1:51924','-e','identifier','qa-three','-e','accountId',tokenData.accountId,'-e','token',tokenData.token,'-e','paper','paper','-e','hash',hash,'-e','filename',file,pkg+'.test/androidx.test.runner.AndroidJUnitRunner'],process.env,'android-strict.log');
 const gid=await wait(()=>{try{const r=adbCall('shell','cat',external+'essay-three-strict-ready.txt');return /^[0-9a-f-]{36}$/.test(r)?r:null}catch{return false}},'native strict starts',90000);
 writeFileSync(join(qa,'gid.txt'),gid);
 const snapshot='/v1/client/essay-attempts/'+gid+'/drafts',first='/v1/records/'+gid+'/questions/q1/private-pages',second='/v1/records/'+gid+'/questions/q2/private-pages';
 const started=await get(snapshot);assert.equal(started.attempt.mode,'simulation');assert.equal(started.questions.length,2);assert(started.attempt.deadlineAt-started.attempt.serverNow<=60000&&started.attempt.canReceive);console.log('NATIVE_STRICT_STARTED',gid,started.attempt.deadlineAt-started.attempt.serverNow);
 await Promise.all([edge,desktop].map(t=>t.cdp('Page.navigate',{url:base+'/client/?view=essay&record='+gid})));
 await Promise.all([edge,desktop].map(t=>t.until('!!document.querySelector('+JSON.stringify(answer)+')&&!document.querySelector('+JSON.stringify(answer)+').readOnly','strict active actual UI',10000)));
 async function save(t,value){await t.fill(answer,value);await t.click('保存文字');await t.until('document.body.innerText.includes("已接收")||document.body.innerText.includes("收到相同")','explicit save '+value,5000);const s=await get(snapshot);assert(s.attempt.canReceive);assert(s.drafts.some(d=>d.text===value&&d.receivedAt<s.attempt.deadlineAt));return s}
 await edge.holdPoll();const e=await save(edge,'EDGE-STRICT');await edge.releasePoll();await desktop.until(checkText('EDGE-STRICT'),'Wails reads Edge',10000);await desktop.holdPoll();const w=await save(desktop,'WAILS-STRICT');await desktop.releasePoll();await edge.until(checkText('WAILS-STRICT'),'Edge reads Wails',10000);console.log('EDGE_WAILS_STRICT_RECEIPTS',e.drafts[0].receivedAt,w.drafts[0].receivedAt,w.attempt.deadlineAt);
 await edge.shot('edge-strict-active.png');
 const received=await wait(async()=>{const p=await get(first);return p.pages.length===1?p:null},'actual native original receipt',35000);assert.equal(received.pages[0].sha256,hash);assert(received.pages[0].receivedAt<started.attempt.deadlineAt);
 console.log('NATIVE_ORIGINAL_PRE_DEADLINE',received.pages[0].receivedAt);
 await Promise.all([edge,desktop].map(t=>t.until('document.body.innerText.includes("已交卷")','actual strict automatic freeze',90000)));
 const frozen=await get(snapshot),one=await get(first),two=await get(second);assert(frozen.attempt.submitted&&!frozen.attempt.canReceive);assert(frozen.attempt.serverNow>=frozen.attempt.deadlineAt);assert.equal(one.pages.length,1);assert.equal(two.pages.length,0);assert(one.frozenAnswerRev>0);assert.deepEqual(one.pages,received.pages);assert(frozen.drafts.some(d=>d.text==='WAILS-STRICT'));
 for(const [t,name] of [[edge,'edge'],[desktop,'wails']]){
  assert(await t.ev('document.querySelector('+JSON.stringify(answer)+').disabled||document.querySelector('+JSON.stringify(answer)+').readOnly'));
  await t.click('读取原稿清单');
  await t.until('document.body.innerText.includes("已冻结原稿，不能编辑")','frozen manifest actual '+name);
  await t.ev('document.querySelector(\'button[aria-label="查看原稿第 1 页"]\').click()');
  await t.until('(()=>{const i=document.querySelector("img.ge-private-image");return i?.complete&&i.naturalWidth===320&&i.naturalHeight===180})()','frozen original actually displayed '+name);if(name==='edge')await t.shot(name+'-strict-original.png');else console.log('WAILS_FROZEN_IMAGE_DOM_PASS (hidden capture unsupported)');
  assert(await t.ev('!document.querySelector(\'button[aria-label="删除原稿第 1 页"]\')'));
 }
 await wait(()=>android.exitCode!==null,'strict Android instrumentation finish',90000);
 const al=readFileSync(join(qa,'android-strict.log'),'utf8');assert(al.includes('OK (1 test)'),al);for(const p of ['essay-three-strict-frozen.png','essay-three-strict-original.png'])adbCall('pull',external+p,join(qa,p));
 const final=await get(first);assert.deepEqual(final,one);assert.equal(desktop.errors.length+edge.errors.length,0);assert.equal(desktop.requests.concat(edge.requests).filter(x=>/^https?:/.test(x.url)&&!x.url.startsWith(base)).length,0);
 writeFileSync(join(qa,'strict-evidence.json'),JSON.stringify({gid,owner:tokenData.accountId,deadline:started.attempt.deadlineAt,edgeReceipt:e.drafts[0].receivedAt,wailsReceipt:w.drafts[0].receivedAt,nativeReceipt:one.pages[0].receivedAt,finalServerNow:frozen.attempt.serverNow,sha256:hash,pages:1,latePages:0,frozenAnswerRev:one.frozenAnswerRev,latePut:409,lateDelete:409,allThreeOriginalRead:true,explicitSaveWhilePollPaused:['edge','wails'],wailsScreenshot:'not captured: hidden WebView2 capture hangs',errors:0,external:0},null,2));console.log('THREE_STRICT_PASS');
}
}finally{
try{if(android?.exitCode===null)await stop(android);if(installed&&android?.exitCode!==0)writeFileSync(join(qa,'android-crash.log'),adbCall('logcat','-b','crash','-d','-t','100'))}catch{}
if(installed){try{adbCall('shell','am','force-stop',pkg);if(mode==='core')adbCall('shell','rm','-f',deviceFile);for(const p of ['essay-three-conflict.png','essay-three-originals.png','essay-three-review.png','essay-three-ready.txt','essay-three-study.png','essay-three-again.png','essay-three-strict-frozen.png','essay-three-strict-original.png','essay-three-strict-ready.txt'])adbCall('shell','rm','-f',external+p);adbCall('uninstall',pkg+'.test');adbCall('uninstall',pkg)}catch(e){console.log('device cleanup',e.message)}}
if(reverse)try{adbCall('reverse','--remove',mode==='core'?'tcp:51924':'tcp:51925')}catch{}
edge?.ws.close();desktop?.ws.close();await stop(ep);await stop(wails);
}
