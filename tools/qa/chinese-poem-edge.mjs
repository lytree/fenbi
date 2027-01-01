import {spawn,spawnSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:net'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..')
const qa=fs.mkdtempSync(path.join(tmpdir(),'FenbiSubject25QA-'))
const data=path.join(qa,'data'),out=path.join(qa,'chinese-poem-edge');fs.mkdirSync(out)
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
 const paperGid='subject-qa-chinese',url='/v1/editor/papers/'+paperGid
 const before=await call('GET',url);assert.equal(before.questions.length,0)
 const original='合成古诗：明月松间照，清泉石上流。\n空山不见人，但闻人语响。'
 const spec={version:1,kind:'blanks',expectedCount:2,blankIds:['b1','b2']},perBlank={version:1,mode:'per_blank'}
 const rows=[{gid:'subject-A06-poem',type:'fill',subject:'语文',stem:original,material:'',answer:'旧参考一||旧参考二',score:2,responseSpec:spec,gradingSpec:perBlank,analysis:'合成默写原卷复盘'},{gid:'subject-A06-legacy',type:'fill',subject:'语文',stem:'旧式填空：____、____',material:'',answer:'甲||乙',score:2,responseSpec:spec,gradingSpec:perBlank,analysis:'旧题解析'}]
 const loaded=await call('POST',url+'/questions',rows);assert.equal(loaded.questions.length,2)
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
 await cdp('Page.navigate',{url:base+'/web/'});await until('!!document.querySelector(".login-card,.wb-catalog")','editor login')
 if(await ev('!!document.querySelector(".login-card")')){await fill('input[autocomplete=username]','qa-subject');await fill('input[type=password]','subject-only-QA-2027!');await btn('登录')}
 await until('!!Array.from(document.querySelectorAll(".wb-catalog tr")).find(x=>x.textContent.includes("25题专项合成套卷"))','actual catalog')
 assert(await ev('(()=>{let r=Array.from(document.querySelectorAll(".wb-catalog tr")).find(x=>x.textContent.includes("25题专项 · 语文"));if(!r)r=Array.from(document.querySelectorAll(".wb-catalog tr")).find(x=>x.textContent.includes("25题专项合成套卷"));const b=r?.querySelector(".wb-open");if(!b||b.disabled)return false;b.click();return true})()'))
 await until('!!document.querySelector(".v2-focus")','actual editor')
 await btn('从原题干选择诗句设空')
 const select=async(start,end)=>{assert(await ev('(()=>{const t=document.querySelector("[aria-label=原诗题干选段]");if(!t)return false;t.focus();t.setSelectionRange('+start+','+end+');return true})()'));await btn('添加选中的诗句空位')}
 const at1=original.indexOf('清泉石上流'),at2=original.indexOf('空山不见人')
 await select(at1,at1+5);await select(at1+1,at1+3);await until('!!document.querySelector("[aria-label=古诗文设空] [role=alert]")','overlap rejected');await shot('author-overlap-rejected')
 await select(at2,at2+5);await btn('预览文中设空');assert((await call('GET',url)).questions[0].stem===original);await shot('author-staged-preview')
 await btn('确认应用设空');await btn('发布当前套卷');await btn('确认发布');await btn('覆盖发布')
 const published=await wait(async()=>{const q=(await call('GET',url)).questions.find(q=>q.gid==='subject-A06-poem');return q?.stem?.includes('[2]')?q:null},'published masked source',45000)
 assert.equal(published.stem,'合成古诗：明月松间照，[1]。\n[2]，但闻人语响。');assert.equal(published.answer,'清泉石上流||空山不见人');assert(!JSON.stringify(published.responseJson||published.responseSpec).includes('清泉'));assert(!JSON.stringify(published.responseJson||published.responseSpec).includes('空山'));result.authorPublished=true
 await cdp('Page.navigate',{url:base+'/client/?view=library&tab=papers'});await until('!!document.querySelector(".login-card,.learning-app")','learning login');if(await ev('!!document.querySelector(".login-card")')){await fill('input[autocomplete=username]','qa-subject');await fill('input[type=password]','subject-only-QA-2027!');await btn('登录')}
 const card='Array.from(document.querySelectorAll(".ll-paper-card")).find(x=>x.textContent.includes("25题专项 · 语文"))';await until('!!('+card+')','published paper');assert(await ev('(()=>{const b=('+card+')?.querySelector(".ll-paper-actions button.primary");if(!b||b.disabled)return false;b.click();return true})()'))
 const first='.poem-inline-control input[aria-label="第 1 空答案"]',second='.poem-inline-control input[aria-label="第 2 空答案"]'
 await until('!!document.querySelector(".poem-inline-control")','inline control');assert(!await ev('document.querySelector(".poem-inline-passage").textContent.includes("清泉石上流")'));await fill(second,'空山不见人');await shot('second-only')
 await sleep(1300);await cdp('Page.reload');await until('document.querySelector('+JSON.stringify(second)+')?.value==="空山不见人"','second-only restored');assert(await ev('document.querySelector('+JSON.stringify(first)+')?.value===""'));await btn('定位漏空');assert(await ev('document.activeElement===document.querySelector('+JSON.stringify(first)+')'));result.restored=true
 await fill(first,'错误一');await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await shot('mobile-inline-partial')
 const old='Array.from(document.querySelectorAll(".le-question")).find(x=>x.querySelector(".le-stem")?.textContent.includes("旧式填空"))'
 await until('!!('+old+')?.querySelector("input.le-input")','legacy inputs');for(const [i,value] of ['甲','乙'].entries())assert(await ev('(()=>{const e=('+old+').querySelectorAll("input.le-input")['+i+'];e.value='+JSON.stringify(value)+';e.dispatchEvent(new Event("input",{bubbles:true}));e.blur();return true})()'))
 await btn('交卷');await until('new URL(location.href).searchParams.get("view")==="report"','report');const record=await ev('new URL(location.href).searchParams.get("record")'),data=await call('GET','/v1/client/records/'+record),answers=data.answers||data.record?.answers,actual=answers.find(a=>a.questionGid==='subject-A06-poem'),legacy=answers.find(a=>a.questionGid==='subject-A06-legacy')
 assert.equal(actual.userAnswer,'错误一||空山不见人');assert.equal(actual.earned,1);assert.equal(legacy.userAnswer,'甲||乙');assert.equal(legacy.earned,2);await until('!!document.querySelector(".lr-comparison")','report compare');await shot('submitted-review');result.record=record;result.earned=actual.earned;result.legacyEarned=legacy.earned
 await btn('全部重做（新记录）');await until('!!document.querySelector(".poem-inline-control")','redo');assert(await ev('document.querySelector('+JSON.stringify(first)+')?.value===""&&document.querySelector('+JSON.stringify(second)+')?.value===""'));const prior=await call('GET','/v1/client/records/'+record);assert.deepEqual(prior.answers||prior.record?.answers,answers);result.historyUnchanged=true;await shot('redo-clean')
 assert.deepEqual(errors,[]);assert.deepEqual(network.filter(u=>/^https?:/.test(u)&&!u.startsWith(base)),[]);result.errors=errors;result.externalRequests=0;fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(result,null,2));console.log('CHINESE_POEM_REAL_EDGE_PASS '+out)
}catch(e){try{if(ev){result.failure=await ev('document.body.innerText.slice(0,4000)');await shot('failure')}}catch{};fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({message:e.message,result,errors},null,2));console.error(out);throw e}
finally{ws?.close();if(proc&&proc.exitCode===null)proc.kill();await stopHost()}
