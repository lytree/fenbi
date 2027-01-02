import {spawn,spawnSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:net'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const root=process.env.FENBI_QA_ROOT||path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..')
const qa=fs.mkdtempSync(path.join(tmpdir(),'FenbiSubject25QA-'))
const data=path.join(qa,'data'),out=path.join(qa,'chinese-writing-material-edge');fs.mkdirSync(out)
const seed=path.join(root,'tools/qa/subject-25-seed/bin/Debug/net10.0/Subject25Seed.dll')
const web=path.join(root,'src/QBank.Web/bin/Debug/net10.0/QBank.Web.dll')
const assets=process.env.FENBI_QA_ASSETS||path.join(root,'frontend/dist')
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
 const long=Array.from({length:60},(_,i)=>'合成阅读段落 '+(i+1)+'：'+('阅读写作材料，用于独立测试。'.repeat(8))).join('\n\n')
 const spec={version:1,kind:'longText',taskKind:'appreciation'},rows=[{gid:'subject-A05-reading',type:'subjective',subject:'语文',stem:'合成第一道阅读写作',material:long,answer:'合成参考',score:5,responseSpec:spec,analysis:'合成解析'},{gid:'subject-A05-reading2',type:'subjective',subject:'语文',stem:'合成第二道阅读写作',material:long,answer:'合成参考',score:5,responseSpec:spec,analysis:'合成解析'}]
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
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false})
 await cdp('Page.navigate',{url:base+'/client/?view=library&tab=papers'});await until('!!document.querySelector(".login-card,.learning-app")','learning login')
 if(await ev('!!document.querySelector(".login-card")')){await fill('input[autocomplete=username]','qa-subject');await fill('input[type=password]','subject-only-QA-2027!');await btn('登录')}
 const card='Array.from(document.querySelectorAll(".ll-paper-card")).find(x=>x.textContent.includes("25题专项 · 语文"))';await until('!!('+card+')','published paper');assert(await ev('(()=>{const b=('+card+')?.querySelector(".ll-paper-actions button.primary");if(!b||b.disabled)return false;b.click();return true})()'))
 const area='.le-block[data-position="0"] textarea.le-textarea',modal='.le-material-dialog .le-material-body'
 await until('!!document.querySelector('+JSON.stringify(area)+')','writing input')
 await fill(area,'甲乙丙丁戊己');await sleep(800)
 assert(await ev('(()=>{const x=document.querySelector('+JSON.stringify(area)+');x.focus();x.setSelectionRange(1,4);return true})()'))
 const clickSelector=async(sel)=>{await until('!!document.querySelector('+JSON.stringify(sel)+')','selector '+sel);assert(await ev('(()=>{const b=document.querySelector('+JSON.stringify(sel)+');b.click();return true})()'))}
 const open=async()=>{await clickSelector('button[aria-label="打开材料"]');await until('!!document.querySelector('+JSON.stringify(modal)+')','material modal')}
 const close=async()=>{await clickSelector('button[aria-label="关闭材料"]');await until('!document.querySelector('+JSON.stringify(modal)+')','modal closed')}
 const top=()=>ev('document.querySelector('+JSON.stringify(modal)+')?.scrollTop')
 await open();assert(await ev('document.querySelector('+JSON.stringify(modal)+').scrollHeight>2000'))
 await ev('document.querySelector('+JSON.stringify(modal)+').scrollTop=1200');await sleep(160);result.before=await top();assert(result.before>0);await shot('material-before-close')
 await close();result.selection=await ev('(()=>{const x=document.querySelector('+JSON.stringify(area)+');return [x.value,x.selectionStart,x.selectionEnd]})()');assert.deepEqual(result.selection,['甲乙丙丁戊己',1,4])
 await open();await sleep(160);result.after=await top();await shot('material-after-reopen')
 const broken=process.argv.includes('--expect-broken')
 assert.equal(result.after,broken?0:result.before)
 if(!broken){await close();await cdp('Page.reload');await until('document.querySelector('+JSON.stringify(area)+')?.value==="甲乙丙丁戊己"','draft after reload');await open();await sleep(160);assert.equal(await top(),result.before);result.reloadRestored=true;await shot('material-after-reload');await close();const jump=async(n)=>{await clickSelector('.le-dock-open');assert(await ev('(()=>{const b=Array.from(document.querySelectorAll(".le-sheet-grid .le-cell")).find(x=>x.getAttribute("aria-label")?.startsWith('+JSON.stringify('第 '+n+' 题，')+'));if(!b)return false;b.click();return true})()'));await sleep(250)};await jump(2);await open();await sleep(160);assert.equal(await top(),0);await ev('document.querySelector('+JSON.stringify(modal)+').scrollTop=400');await close();await jump(1);await open();await sleep(160);assert.equal(await top(),result.before);await shot('first-question-restored');await close();await jump(2);await open();await sleep(160);assert.equal(await top(),400);result.questionIsolation=true;await shot('second-question-independent');await close()}
 assert(!postBodies.some(x=>x.data.includes("qbank.local.chinese.material-reading")));result.readingStateSynced=false;assert.deepEqual(errors,[]);assert.deepEqual(network.filter(u=>/^https?:/.test(u)&&!u.startsWith(base)),[]);result.errors=errors;result.externalRequests=0;fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(result,null,2));console.log('CHINESE_WRITING_MATERIAL_'+(broken?'BASELINE_REPRO':'PASS')+' '+out)
}catch(e){try{if(ev){result.failure=await ev('document.body.innerText.slice(0,4000)');await shot('failure')}}catch{};fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({message:e.message,result,errors},null,2));console.error(out);throw e}
finally{ws?.close();if(proc&&proc.exitCode===null)proc.kill();await stopHost()}
