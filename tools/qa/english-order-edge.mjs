import {spawn,spawnSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:net'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..')
const qa=fs.mkdtempSync(path.join(tmpdir(),'FenbiSubject25QA-'))
const data=path.join(qa,'data'),out=path.join(qa,'english-order-edge');fs.mkdirSync(out)
const seed=path.join(root,'tools/qa/subject-25-seed/bin/Debug/net10.0/Subject25Seed.dll')
const web=path.join(root,'src/QBank.Web/bin/Debug/net10.0/QBank.Web.dll')
const assets=path.join(root,'frontend/dist')
assert(fs.existsSync(seed)&&fs.existsSync(web)&&fs.existsSync(path.join(assets,'client.html')))
const created=spawnSync('dotnet',[seed,data],{windowsHide:true,encoding:'utf8'});assert.equal(created.status,0,created.stderr)
const socket=createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));assert(port>=10000&&port!==8787)
const base='http://127.0.0.1:'+port, sleep=ms=>new Promise(r=>setTimeout(r,ms))
const wait=async(fn,label,timeout=25000)=>{let last,end=Date.now()+timeout;while(Date.now()<end){try{const v=await fn();if(v)return v}catch(e){last=e}await sleep(160)}throw Error(label+(last?' '+last.message:''))}
let host, proc, ws, ev, cdp, shot, token
const errors=[],network=[],result={screens:[],port}
function stopHost(){if(!host||host.exitCode!==null)return Promise.resolve();const h=host;return new Promise((r,j)=>{const timeout=setTimeout(()=>j(Error('isolated host exit timeout')),10000);h.once('exit',()=>{clearTimeout(timeout);r()});h.kill()})}
async function launch(enabled){const fd=fs.openSync(path.join(out,enabled?'enabled.log':'paused.log'),'a');host=spawn('dotnet',[web,'--urls='+base,'--Db:Path='+path.join(data,'web-desktop.sqlite'),'--Files:Path='+path.join(data,'media'),'--Web:Assets='+assets,'--Training:EnableMathTimedReceipt=false',...['EnablePrivateAnswerPages','EnableEssayConfigurationStorage','EnableEssayAttemptClock','EnableEssaySubmissionPreview','EnableEssayCatalogPreview','EnableEssayStudyPreview','EnableEssayGradingPreview','EnableEssayRecitationPreview','EnableEssayLearning'].map(n=>'--Training:'+n+'=true'),'--Ai:Enabled=false'],{cwd:path.dirname(web),windowsHide:true,stdio:['ignore',fd,fd]});fs.closeSync(fd);await wait(async()=>{assert(host.exitCode===null,'isolated host exited');const r=await fetch(base+'/healthz');return r.ok},'host ready',90000)}
async function call(method,suffix,body){const res=await fetch(base+suffix,{method,headers:{Authorization:'Bearer '+token,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});assert(res.ok,suffix+' '+res.status);return res.json()}
async function auth(){const res=await fetch(base+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-subject',password:'subject-only-QA-2027!'})});assert(res.ok);const a=await res.json();assert.equal(a.accountId,'qa-subject-owner');token=a.accessToken}
try{
 await launch(true);await auth()
 const paperGid='subject-qa-english',url='/v1/editor/papers/'+paperGid, sample=JSON.parse(fs.readFileSync(path.join(root,'tools/qa/fenbi-subject-samples.json'),'utf8')).samples.find(q=>q.id==='B12')
 const before=await call('GET',url);assert.equal(before.questions.length,0)
 const loaded=await call('POST',url+'/questions',[{gid:'subject-B12',type:'order',stem:sample.stem,material:sample.material,answer:sample.reference,score:sample.score,responseSpec:sample.responseSpec,gradingSpec:sample.gradingSpec,analysis:'Synthetic B12 reference'}, {gid:'subject-B12-legacy',type:'order',stem:'Synthetic legacy ordering item',material:'Legacy prompt without reliable options',answer:'legacy2,legacy1',score:2,analysis:'Synthetic legacy reference'}]);assert.equal(loaded.questions.length,2)
 const publication=await call('PUT',url+'/config',{baseRev:loaded.rev,payload:{published:true,allowDownload:true}});assert(publication.published)
 const version=await call('POST',url+'/versions');assert(version.version.id)
 const profile=path.join(out,'edge-profile');fs.mkdirSync(profile)
 proc=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--no-first-run','--disable-background-networking','--disable-extensions','--disable-sync','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
 const fp=path.join(profile,'DevToolsActivePort');await wait(()=>fs.existsSync(fp),'debug');const dp=Number(fs.readFileSync(fp,'utf8').split(/\r?\n/)[0]);const tab=(await(await fetch('http://127.0.0.1:'+dp+'/json/list')).json()).find(x=>x.type==='page');ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j})
 let n=0;const pending=new Map()
 cdp=(method,params={})=>new Promise((resolve,reject)=>{const i=++n,timer=setTimeout(()=>{pending.delete(i);reject(Error('CDP time '+method))},15000);pending.set(i,{resolve,reject,timer});ws.send(JSON.stringify({id:i,method,params}))})
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);else if(m.method==='Network.requestWillBeSent')network.push(m.params.request.url)}
 ev=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 const until=(expr,label)=>wait(()=>ev(expr),label)
 const btn=async(label)=>{await until(`Array.from(document.querySelectorAll('button')).some(b=>!b.disabled&&b.textContent.trim()===${JSON.stringify(label)})`,label);assert(await ev(`(()=>{const b=Array.from(document.querySelectorAll('button')).find(b=>!b.disabled&&b.textContent.trim()===${JSON.stringify(label)});if(!b)return false;b.click();return true})()`))}
 const fill=async(sel,val)=>{await until(`!!document.querySelector(${JSON.stringify(sel)} + ':not([disabled])')`,sel);assert(await ev(`(()=>{const x=document.querySelector(${JSON.stringify(sel)});x.focus();x.value=${JSON.stringify(val)};x.dispatchEvent(new Event('input',{bubbles:true}));x.blur();return true})()`))}
 shot=async name=>{const r=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(r.data,'base64'));result.screens.push(name)}
 await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Network.enable');await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false})
 await cdp('Page.navigate',{url:base+'/client/?view=library&tab=papers'});await until('!!document.querySelector(".login-card,.learning-app")','login')
 if(await ev('!!document.querySelector(".login-card")')){await fill('input[autocomplete=username]','qa-subject');await fill('input[type=password]','subject-only-QA-2027!');await btn('登录')}
 const card='Array.from(document.querySelectorAll(".ll-paper-card")).find(x=>x.textContent.includes("25题专项 · 英语"))'
 await until('!!('+card+')','published English card');assert(await ev('(()=>{const b=('+card+')?.querySelector(\"button[aria-label=模拟考试]\");if(!b||b.disabled)return false;b.click();return true})()'))
 await until('!!document.querySelector(".learning-exam")','real exam')
 const q1='Array.from(document.querySelectorAll(".le-question")).find(a=>a.querySelector(".le-stem")?.textContent.includes("【B12】"))',q2='Array.from(document.querySelectorAll(".le-question")).find(a=>a.querySelector(".le-stem")?.textContent.includes("Synthetic legacy ordering item"))'
 const row=async expr=>ev('('+q1+')?.querySelectorAll('+JSON.stringify(expr)+')?.length||0')
 const waitRows=async n=>until('('+q1+')?.querySelectorAll(".order-answer-row").length==='+n,'ordered '+n)
 const add=async name=>{await until('Array.from(('+q1+')?.querySelectorAll(".order-available-button")||[]).some(b=>b.textContent.includes('+JSON.stringify(name)+'))','candidate '+name);assert(await ev('(()=>{const b=Array.from(('+q1+').querySelectorAll(".order-available-button")).find(x=>x.textContent.includes('+JSON.stringify(name)+'));b.click();return true})()'));await sleep(180)}
 const action=async label=>{assert(await ev('(()=>{const b=('+q1+').querySelector("button[aria-label="+JSON.stringify('+JSON.stringify(label)+')+"]");if(!b||b.disabled)return false;b.click();return true})()'));await sleep(180)}
 const order=()=>ev('Array.from(('+q1+').querySelectorAll(".order-answer-row > span")).map(x=>x.textContent.trim())')
 const jump=async(n,question)=>{assert(await ev('(()=>{const b=document.querySelector(".le-dock-open");if(!b||b.disabled)return false;b.click();return true})()'));await until('!!document.querySelector(".le-sheet-grid")','answer card');assert(await ev('(()=>{const b=Array.from(document.querySelectorAll(".le-sheet-grid .le-cell")).find(x=>x.getAttribute("aria-label")?.startsWith('+JSON.stringify('第 '+n+' 题，')+'));if(!b)return false;b.click();return true})()'));await until('!!('+question+')','question '+n)}
 await until('!!('+q1+')?.querySelector(".order-empty")&&('+q1+').querySelectorAll(".order-available-button").length===3','unanswered and unlocked');assert.equal(await row('.order-available-button'),3);assert.equal(await row('.order-answer-row'),0);assert(!await ev('!!('+q1+').querySelector(".le-solution")'));await shot('order-initial-wide')
 await add('Return the books.');await waitRows(1);await add('Enter the library.');await waitRows(2);await action('上移第 2 项');assert.deepEqual(await order(),['Enter the library.','Return the books.'])
 await action('移除第 2 项');assert.deepEqual(await order(),['Enter the library.']);await add('Borrow a book.');await add('Return the books.');await waitRows(3);assert.deepEqual(await order(),['Enter the library.','Borrow a book.','Return the books.'])
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await shot('order-complete-mobile');result.themeInitial=await ev('document.documentElement.dataset.theme');assert(await ev('(()=>{const b=document.querySelector(\"button[aria-label=显示设置]\");if(!b)return false;b.click();return true})()'));await btn(result.themeInitial==='dark'?'白天':'夜间');await until('document.documentElement.dataset.theme!=='+JSON.stringify(result.themeInitial),'other theme');result.themeAlternate=await ev('document.documentElement.dataset.theme');await ev('(()=>{const b=document.querySelector(\"button[aria-label=显示设置]\");b?.click();return true})()');await shot('order-complete-alternate-theme')
 await jump(2,q2);await until('!!('+q2+')?.querySelector("textarea[aria-label=排序文字作答]")','legacy plain');assert(!await ev('('+q2+').textContent.includes("legacy2")||('+q2+').textContent.includes("legacy1")'));await shot('order-legacy-plain')
 await fill('textarea[aria-label="排序文字作答"]','legacy2,legacy1');await jump(1,q1);await waitRows(3);assert.deepEqual(await order(),['Enter the library.','Borrow a book.','Return the books.'])
 await sleep(1300);await cdp('Page.reload');await until('!!('+q1+')?.querySelector(".order-answer-row")','draft reload');await waitRows(3);assert.deepEqual(await order(),['Enter the library.','Borrow a book.','Return the books.']);result.restored=true
 assert(await ev('(()=>{const b=('+q1+').querySelector(".order-clear");if(!b||b.disabled)return false;b.click();return true})()'));await waitRows(0);assert.equal(await row('.order-available-button'),3);await shot('order-cleared-mobile')
 await add('Enter the library.');await add('Borrow a book.');await add('Return the books.');await waitRows(3);await jump(2,q2);await until('('+q2+').querySelector("textarea[aria-label=排序文字作答]")?.value==="legacy2,legacy1"','old text retained')
 await btn('交卷');await until('new URL(location.href).searchParams.get("view")==="report"','report');const record=await ev('new URL(location.href).searchParams.get("record")');const data=await call('GET','/v1/client/records/'+record);const answers=data.answers||data.record?.answers;const actual=answers.find(a=>a.questionGid==='subject-B12');assert(actual.correct);assert.equal(actual.userAnswer,'f2,f3,f1');assert.equal(actual.earned,2);result.record=record;result.correct=actual.correct;result.answer=actual.userAnswer;const legacy=answers.find(a=>a.questionGid==='subject-B12-legacy');assert.equal(legacy.userAnswer,'legacy2,legacy1');result.legacySubmitted=legacy.userAnswer
 await until('!!document.querySelector(".lr-comparison")','review');await shot('order-submitted-review');result.legacyNoLeak=true;result.initialUnanswered=true;result.cleared=true;await btn('全部重做（新记录）');await until('!!('+q1+')?.querySelector(".order-empty")&&('+q1+').querySelectorAll(".order-available-button").length===3','redo fresh');assert.equal(await row('.order-answer-row'),0);const old=await call('GET','/v1/client/records/'+record);assert.deepEqual(old.answers||old.record?.answers,answers);await shot('order-redo-empty');result.redoClean=true;result.savedHistoryUnchanged=true
 assert.deepEqual(errors,[]);assert.deepEqual(network.filter(u=>/^https?:/.test(u)&&!u.startsWith(base)),[]);result.errors=errors;result.externalRequests=0
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(result,null,2));console.log('ENGLISH_ORDER_REAL_EDGE_PASS '+out)
}catch(e){try{if(ev){result.failure=await ev('document.body.innerText.slice(0,4000)');await shot('failure')}}catch{};fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({message:e.message,result,errors},null,2));console.error(out);throw e}
finally{ws?.close();if(proc&&proc.exitCode===null)proc.kill();await stopHost()}
