import {spawn,spawnSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:net'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..')
const qa=fs.mkdtempSync(path.join(tmpdir(),'FenbiSubject25QA-'))
const data=path.join(qa,'data'),out=path.join(qa,'math-gate-edge');fs.mkdirSync(out)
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
async function launch(enabled){const fd=fs.openSync(path.join(out,enabled?'enabled.log':'paused.log'),'a');host=spawn('dotnet',[web,'--urls='+base,'--Db:Path='+path.join(data,'web-desktop.sqlite'),'--Files:Path='+path.join(data,'media'),'--Web:Assets='+assets,'--Training:EnableMathTimedReceipt='+enabled,'--Training:EnablePrivateAnswerPages='+enabled,'--Training:EnableEssayLearning=false','--Ai:Enabled=false'],{cwd:path.dirname(web),windowsHide:true,stdio:['ignore',fd,fd]});fs.closeSync(fd);await wait(async()=>{assert(host.exitCode===null,'isolated host exited');const r=await fetch(base+'/healthz');return r.ok},'host ready')}
async function call(method,suffix,body){const res=await fetch(base+suffix,{method,headers:{Authorization:'Bearer '+token,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});assert(res.ok,suffix+' '+res.status);return res.json()}
async function auth(){const res=await fetch(base+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-subject',password:'subject-only-QA-2027!'})});assert(res.ok);const a=await res.json();assert.equal(a.accountId,'qa-subject-owner');token=a.accessToken}
try{
 await launch(true);await auth()
 const url='/v1/editor/papers/subject-qa-math';const before=await call('GET',url);assert.equal(before.questions.length,0)
 const loaded=await call('POST',url+'/questions',[{gid:'rollback-q',type:'fill',stem:'合成数学恢复：12 厘米，填数值和单位。',answer:'12',score:10,material:'',analysis:'合成解析',responseSpec:{kind:'number',number:{unit:'cm',requireUnit:true}}}]);assert.equal(loaded.questions.length,1)
 const published=await call('PUT',url+'/config',{baseRev:loaded.rev,payload:{published:true,allowDownload:true}});assert(published.published)
 const cat=await call('GET','/v1/client/math-attempts/catalog');const p=cat.papers.find(x=>x.gid==='subject-qa-math');assert(p)
 const opened=await call('POST','/v1/client/math-attempts/',{paperGid:p.gid,contentRev:p.contentRev,clientStartId:crypto.randomUUID()});result.record=opened.recordGid;assert(opened.canReceive)
 await stopHost();await launch(false);await auth();const capability=await call('GET','/v1/client/math-receipt-capabilities');assert(!capability.enabled&&capability.resumeExisting);result.capability=capability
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
 await btn('数学限时');await until('document.body.innerText.includes("新增会话已暂停")','paused catalog');assert(!await ev('document.body.innerText.includes("开始限时作答")'));await shot('paused-catalog')
 await btn('打开');await fill('input[aria-label="数学数值答案"]','12 cm');await btn('发送正式答案');await until('document.body.innerText.includes("中心已收到文字")','receipt');await shot('resumed-receipt')
 await btn('交卷冻结');await until('document.body.innerText.includes("已交卷")','freeze');await until('document.body.innerText.includes("得分 10/10")','score');await shot('frozen')
 const actual=await call('GET','/v1/client/math-attempts/'+opened.recordGid);assert(actual.submittedAt>0&&!actual.canReceive&&actual.questions[0].result.correct&&actual.questions[0].result.earned===10);result.actual={submittedAt:actual.submittedAt,earned:actual.questions[0].result.earned,revision:actual.questions[0].revision}
 await cdp('Page.navigate',{url:base+'/client/?view=library&tab=papers'});await btn('数学限时');await btn('打开');await until('document.body.innerText.includes("得分 10/10")','historical read');await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await shot('history-mobile')
 assert.deepEqual(errors,[]);assert.deepEqual(network.filter(u=>/^https?:/.test(u)&&!u.startsWith(base)),[]);result.errors=errors;result.externalRequests=0
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(result,null,2));console.log('MATH_GATE_REAL_EDGE_PASS '+out)
}catch(e){try{if(ev){result.failure=await ev('document.body.innerText.slice(0,4000)');await shot('failure')}}catch{};fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({message:e.message,result,errors},null,2));console.error(out);throw e}
finally{ws?.close();if(proc&&proc.exitCode===null)proc.kill();await stopHost()}
