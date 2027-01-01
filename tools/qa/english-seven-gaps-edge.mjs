import {spawn,spawnSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:net'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..')
const qa=fs.mkdtempSync(path.join(tmpdir(),'FenbiSubject25QA-'))
const data=path.join(qa,'data'),out=path.join(qa,'english-seven-gaps-edge');fs.mkdirSync(out)
const seed=path.join(root,'tools/qa/subject-25-seed/bin/Debug/net10.0/Subject25Seed.dll')
const web=path.join(root,'src/QBank.Web/bin/Debug/net10.0/QBank.Web.dll')
const assets=path.join(root,'frontend/dist')
assert(fs.existsSync(seed)&&fs.existsSync(web)&&fs.existsSync(path.join(assets,'client.html')))
const created=spawnSync('dotnet',[seed,data],{windowsHide:true,encoding:'utf8'});assert.equal(created.status,0,created.stderr)
const socket=createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));assert(port>=10000&&port!==8787)
const base='http://127.0.0.1:'+port, sleep=ms=>new Promise(r=>setTimeout(r,ms))
const wait=async(fn,label,timeout=25000)=>{let last,end=Date.now()+timeout;while(Date.now()<end){try{const v=await fn();if(v)return v}catch(e){last=e}await sleep(160)}throw Error(label+(last?' '+last.message:''))}
let host, proc, ws, ev, cdp, shot, token
const errors=[],network=[],postBodies=[],result={screens:[],port}
function stopHost(){if(!host||host.exitCode!==null)return Promise.resolve();const h=host;return new Promise((r,j)=>{const timeout=setTimeout(()=>j(Error('isolated host exit timeout')),10000);h.once('exit',()=>{clearTimeout(timeout);r()});h.kill()})}
async function launch(enabled){const fd=fs.openSync(path.join(out,enabled?'enabled.log':'paused.log'),'a');host=spawn('dotnet',[web,'--urls='+base,'--Db:Path='+path.join(data,'web-desktop.sqlite'),'--Files:Path='+path.join(data,'media'),'--Web:Assets='+assets,'--Training:EnableMathTimedReceipt=false',...['EnablePrivateAnswerPages','EnableEssayConfigurationStorage','EnableEssayAttemptClock','EnableEssaySubmissionPreview','EnableEssayCatalogPreview','EnableEssayStudyPreview','EnableEssayGradingPreview','EnableEssayRecitationPreview','EnableEssayLearning'].map(n=>'--Training:'+n+'=true'),'--Ai:Enabled=false'],{cwd:path.dirname(web),windowsHide:true,stdio:['ignore',fd,fd]});fs.closeSync(fd);await wait(async()=>{assert(host.exitCode===null,'isolated host exited');const r=await fetch(base+'/healthz');return r.ok},'host ready',90000)}
async function call(method,suffix,body){const res=await fetch(base+suffix,{method,headers:{Authorization:'Bearer '+token,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});assert(res.ok,suffix+' '+res.status);return res.json()}
async function auth(){const res=await fetch(base+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-subject',password:'subject-only-QA-2027!'})});assert(res.ok);const a=await res.json();assert.equal(a.accountId,'qa-subject-owner');token=a.accessToken}
try{
 await launch(true);await auth()
 const paperGid='subject-qa-english',url='/v1/editor/papers/'+paperGid, sample=JSON.parse(fs.readFileSync(path.join(root,'tools/qa/fenbi-subject-samples.json'),'utf8')).samples.find(q=>q.id==='B10')
 const before=await call('GET',url);assert.equal(before.questions.length,0)
 const loaded=await call('POST',url+'/questions',[{gid:'subject-B10',type:'match',stem:sample.stem,material:sample.material,answer:sample.reference,score:sample.score,responseSpec:sample.responseSpec,gradingSpec:sample.gradingSpec,analysis:'Synthetic B10 reference'}, {gid:'subject-B10-legacy',type:'match',stem:'Synthetic legacy match item',material:'Legacy pairing prompt without reliable options',answer:'oldLeft=oldRight',score:2,analysis:'Synthetic legacy reference'}]);assert.equal(loaded.questions.length,2)
 const publication=await call('PUT',url+'/config',{baseRev:loaded.rev,payload:{published:true,allowDownload:true}});assert(publication.published)
 const version=await call('POST',url+'/versions');assert(version.version.id)
 const profile=path.join(out,'edge-profile');fs.mkdirSync(profile)
 proc=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--no-first-run','--disable-background-networking','--disable-extensions','--disable-sync','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
 const fp=path.join(profile,'DevToolsActivePort');await wait(()=>fs.existsSync(fp),'debug');const dp=Number(fs.readFileSync(fp,'utf8').split(/\r?\n/)[0]);const tab=(await(await fetch('http://127.0.0.1:'+dp+'/json/list')).json()).find(x=>x.type==='page');ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j})
 let n=0;const pending=new Map()
 cdp=(method,params={})=>new Promise((resolve,reject)=>{const i=++n,timer=setTimeout(()=>{pending.delete(i);reject(Error('CDP time '+method))},15000);pending.set(i,{resolve,reject,timer});ws.send(JSON.stringify({id:i,method,params}))})
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);else if(m.method==='Network.requestWillBeSent'){network.push(m.params.request.url);if(m.params.request.postData)postBodies.push({url:m.params.request.url,data:m.params.request.postData})}}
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
 const q1='Array.from(document.querySelectorAll(".le-question")).find(a=>a.querySelector(".le-stem")?.textContent.includes("【B10】"))',q2='Array.from(document.querySelectorAll(".le-question")).find(a=>a.querySelector(".le-stem")?.textContent.includes("Synthetic legacy match item"))'
 const buttonState=label=>ev('(()=>{const b=Array.from(('+q1+')?.querySelectorAll("button")||[]).find(b=>b.getAttribute("aria-label")==='+JSON.stringify(label)+');return b?{disabled:b.disabled}:null})()')
 const click=async label=>{await wait(async()=>{const b=await buttonState(label);return b&&!b.disabled},label);assert(await ev('(()=>{const b=Array.from(('+q1+').querySelectorAll("button")).find(b=>b.getAttribute("aria-label")==='+JSON.stringify(label)+');if(!b||b.disabled)return false;b.click();return true})()'));await sleep(150)}
 const gap=async i=>{assert(await ev('(()=>{const b=('+q1+').querySelectorAll(".gap-nav button")['+i+'];b.click();return true})()'));await sleep(180)}
 const material=()=>ev('('+q1+').querySelector(".gap-reading").innerText')
 const outerMaterial=()=>ev(`Array.from(document.querySelectorAll('.le-material-body')).filter(x=>x.getBoundingClientRect().width>0).map(x=>x.innerText)`);
 const outerMatches=async(n,full=false)=>{const texts=await outerMaterial();assert(texts.length>0);assert(texts.every(x=>x.includes('['+n+']')&&(full?x.includes('[5]'):!x.includes('['+(n===1?2:1)+']'))));};
 const jump=async(n,question)=>{assert(await ev('(()=>{const b=document.querySelector(".le-dock-open");if(!b||b.disabled)return false;b.click();return true})()'));await until('!!document.querySelector(".le-sheet-grid")','answer card');assert(await ev('(()=>{const b=Array.from(document.querySelectorAll(".le-sheet-grid .le-cell")).find(x=>x.getAttribute("aria-label")?.startsWith('+JSON.stringify('第 '+n+' 题，')+'));if(!b)return false;b.click();return true})()'));await until('!!('+question+')','question '+n)}
 await until('!!('+q1+')?.querySelector(".seven-gap-control")&&('+q1+').querySelectorAll(".gap-candidate").length===7','five gaps unlocked')
 assert((await material()).includes('[1]'));assert(!(await material()).includes('[2]'));await outerMatches(1);await click('排除 r7');assert((await buttonState('选择 r7')).disabled);assert(!await ev('('+q1+').querySelector(".gap-owned")!==null'));await shot('gap-initial-exclusion-wide')
 await gap(1);assert((await material()).includes('[2]'));await outerMatches(2);assert(!(await buttonState('选择 r7')).disabled);await click('选择 r3')
 await gap(0);assert(await ev('('+q1+').textContent.includes("已用于 第 2 空")'));assert(await buttonState('恢复 r7'));await click('解除 第 2 空 的 r3');await click('选择 r3')
 await btn('全文');assert((await material()).includes('[5]'));await outerMatches(1,true);await shot('gap-full-wide');await btn('当前段')
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await outerMatches(1);await shot('gap-mobile');result.themeInitial=await ev('document.documentElement.dataset.theme');assert(await ev('(()=>{const b=document.querySelector(\"button[aria-label=显示设置]\");if(!b)return false;b.click();return true})()'));await btn(result.themeInitial==='dark'?'白天':'夜间');await until('document.documentElement.dataset.theme!=='+JSON.stringify(result.themeInitial),'other theme');result.themeAlternate=await ev('document.documentElement.dataset.theme');await ev('(()=>{const b=document.querySelector(\"button[aria-label=显示设置]\");b?.click();return true})()');await shot('gap-mobile-alternate-theme');await outerMatches(1);result.materialSynchronized=true
 await jump(2,q2);await until('!!('+q2+')?.querySelector("textarea[aria-label=配对文字作答]")','legacy fallback');assert(!await ev('('+q2+').textContent.includes("oldLeft")||('+q2+').textContent.includes("oldRight")'));await fill('textarea[aria-label="配对文字作答"]','oldLeft=oldRight');await shot('gap-legacy')
 await jump(1,q1);await wait(()=>buttonState('恢复 r7'),'return exclusion');await sleep(1200);await cdp('Page.reload');await wait(()=>buttonState('恢复 r7'),'reload exclusion');assert((await material()).includes('[1]'));assert(await ev('('+q1+').textContent.includes("本空已选")'));result.restored=true
 for(const [i,id] of Object.entries(['r3','r4','r2','r5','r1'])){await gap(Number(i));if(Number(i)>0)await click('选择 '+id)}
 await gap(0);await shot('gap-complete-mobile');assert(!await ev('!!('+q1+').querySelector(".le-solution")'));await jump(2,q2);await until('('+q2+').querySelector("textarea[aria-label=配对文字作答]")?.value==="oldLeft=oldRight"','legacy original')
 await btn('交卷');await until('new URL(location.href).searchParams.get("view")==="report"','report');const record=await ev('new URL(location.href).searchParams.get("record")');const data=await call('GET','/v1/client/records/'+record),answers=data.answers||data.record?.answers,actual=answers.find(a=>a.questionGid==='subject-B10');assert(actual.correct);assert.equal(actual.earned,2);assert(actual.userAnswer.includes('g1=r3'));const legacy=answers.find(a=>a.questionGid==='subject-B10-legacy');assert.equal(legacy.userAnswer,'oldLeft=oldRight');result.record=record;result.earned=actual.earned;result.answer=actual.userAnswer;result.legacySubmitted=legacy.userAnswer;assert(!JSON.stringify(answers).includes('excluded'));await until('!!document.querySelector(".lr-comparison")','review');await shot('gap-review')
 await btn('全部重做（新记录）');await wait(async()=>await buttonState('排除 r7')&&await ev('('+q1+').querySelectorAll(".gap-owned").length===0'),'new attempt');assert(!(await buttonState('选择 r7')).disabled);const old=await call('GET','/v1/client/records/'+record);assert.deepEqual(old.answers||old.record?.answers,answers);await shot('gap-redo-clean');result.redoClean=true;result.historyUnchanged=true
 const writes=postBodies.filter(x=>x.url.startsWith(base)&&/\/v1\/(web-state|sync|client\/records)/.test(x.url));assert(writes.length>0);assert(writes.every(x=>!x.data.includes('gapDrafts')&&!x.data.includes('excluded')));const mirrored=await call('GET','/v1/web-state');assert(!JSON.stringify(mirrored).includes('gapDrafts'));result.noScratchInServerWrites=true;result.inspectedWrites=writes.length
 assert.deepEqual(errors,[]);assert.deepEqual(network.filter(u=>/^https?:/.test(u)&&!u.startsWith(base)),[]);result.errors=errors;result.externalRequests=0
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(result,null,2));console.log('ENGLISH_GAPS_REAL_EDGE_PASS '+out)
}catch(e){try{if(ev){result.failure=await ev('document.body.innerText.slice(0,4000)');await shot('failure')}}catch{};fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({message:e.message,result,errors},null,2));console.error(out);throw e}
finally{ws?.close();if(proc&&proc.exitCode===null)proc.kill();await stopHost()}
