import {spawn,spawnSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:net'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..')
const qa=fs.mkdtempSync(path.join(tmpdir(),'FenbiSubject25QA-'))
const data=path.join(qa,'data'),out=path.join(qa,'essay-notice-edge');fs.mkdirSync(out)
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
 const url='/v1/editor/papers/subject-qa-shenlun';const before=await call('GET',url);assert.equal(before.questions.length,0)
 const loaded=await call('POST',url+'/questions',[{gid:'essay-material-q1',type:'subjective',stem:'合成第一问：对照两份材料。',answer:'合成参考',score:20,material:'',analysis:'合成解析'},{gid:'essay-material-q2',type:'subjective',stem:'合成第二问：独立材料。',answer:'合成参考',score:20,material:'',analysis:'合成解析'}]);assert.equal(loaded.questions.length,2)
 const editor=url+'/essay';const state=await call('GET',editor+'/configuration');const paragraphs=label=>Array.from({length:25},(_,i)=>({id:'p'+(i+1),text:label+' · '+(i+1)+' '+('社区阅读空间改善公共服务可及性，保留原始材料版本。'.repeat(4))}))
 const mk=(gid,revision,title,label)=>{const p=paragraphs(label);return {gid,revision,title,paragraphIds:p.map(x=>x.id),paragraphs:p}}
 const mats=[mk('m1',1,'同名材料','第一份原文'),mk('m2',1,'同名材料','第二份原文'),mk('m3',1,'第三份','独立材料')]
 const spec={gid:'subject-qa-shenlun',revision:state.paperContentRev,durationMinutes:30,materials:mats,questions:state.questions.map((q,i)=>({gid:q.gid,revision:q.rev,kind:'application',formatHint:'通知标题、正文、落款、日期',materialGids:i===0?['m2','m1']:['m3'],minWords:0,maxWords:300,fullCentipoints:2000,referenceAnswers:['PRIVATE_REFERENCE']}))}
 await call('PUT',editor+'/configuration',{schemaVersion:1,baseRev:state.paperRev,baseDraftRev:state.draftRev,configuration:spec});const saved=await call('GET',editor+'/configuration');assert(saved.readyToPublish)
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
 await cdp('Page.navigate',{url:base+'/web/'});await until('!!document.querySelector(".login-card,.wb-catalog")','editor login')
 if(await ev('!!document.querySelector(".login-card")')){await fill('input[autocomplete=username]','qa-subject');await fill('input[type=password]','subject-only-QA-2027!');await btn('登录')}
 await until('!!Array.from(document.querySelectorAll(".wb-catalog tr")).find(x=>x.textContent.includes("25题专项合成套卷"))','synthetic catalog')
 assert(await ev('(()=>{let r=Array.from(document.querySelectorAll(".wb-catalog tr")).find(x=>x.textContent.includes("25题专项 · 申论"));if(!r)r=Array.from(document.querySelectorAll(".wb-catalog tr")).find(x=>x.textContent.includes("25题专项合成套卷"));const b=r?.querySelector(".wb-open");if(!b||b.disabled)return false;b.click();return true})()'))
 await until('!!document.querySelector(".v2-focus")','focused editor')
 await until('!!Array.from(document.querySelectorAll(".sheet-config")).find(b=>b.getAttribute("aria-label")?.includes("申论"))','paper config')
 assert(await ev('(()=>{const b=Array.from(document.querySelectorAll(".sheet-config")).find(b=>b.getAttribute("aria-label")?.includes("申论"));b.click();return true})()'))
 await btn('配置申论训练');await until('document.querySelectorAll("select[aria-label=答案输入格式]").length===2','two explicit format controls')
 assert(await ev('Array.from(document.querySelectorAll("select[aria-label=答案输入格式]")).every(x=>x.value==="")'))
 assert(await ev('(()=>{const n=document.querySelector("select[aria-label=答案输入格式]");n.value="notice-v1";n.dispatchEvent(new Event("change",{bubbles:true}));n.scrollIntoView({block:"center"});return true})()'));await shot('editor-notice-explicit')
 await btn('保存草稿并检查');await wait(async()=>{const r=await call('GET',editor+'/configuration');return r.configuration.questions[0].answerFormat==="notice-v1"&&!r.configuration.questions[1].answerFormat&&r.readyToPublish},'server edition saved')
 await btn('发布申论配置快照');const published=await wait(async()=>{const r=await call('GET',editor+'/configuration');return r.publishedRevision?r:null},'server published by UI');result.editorPublished=true
 const opened=await call('POST','/v1/client/essay-attempts',{paperGid:spec.gid,publishedRevision:published.publishedRevision,clientStartId:crypto.randomUUID(),mode:'practice',questionGids:spec.questions.map(q=>q.gid)});result.record=opened.recordGid
 const initial=await call('GET','/v1/client/essay-attempts/'+opened.recordGid+'/drafts');assert.deepEqual(initial.questions[0].materials.map(x=>x.gid),['m2','m1']);assert(!JSON.stringify(initial).includes('PRIVATE_REFERENCE'));result.materials=initial.questions.map(q=>q.materials.map(m=>m.gid))
 await cdp('Page.navigate',{url:base+'/client/?view=essay&record='+opened.recordGid+'&paper=subject-qa-shenlun'});await until('!!document.querySelector(".login-card,.learning-app")','login')
 if(await ev('!!document.querySelector(".login-card")')){await fill('input[autocomplete=username]','qa-subject');await fill('input[type=password]','subject-only-QA-2027!');await btn('登录')}
 await until('!!document.querySelector("textarea[aria-label=标题]")','four notice fields');assert.equal(await ev('document.querySelectorAll(".essay-notice-fields textarea").length'),4)
 const fields={title:'合成标题',salutation:'合成称谓',body:'第一行\n第二行',signature:'合成落款'}
 for(const [key,label] of Object.entries({title:'标题',salutation:'称谓',body:'正文',signature:'落款'}))await fill('textarea[aria-label="'+label+'"]',fields[key])
 let actual=await call('GET','/v1/client/essay-attempts/'+opened.recordGid+'/drafts');assert.equal(actual.drafts.length,0);await shot('notice-wide')
 await btn('2');await until('!!document.querySelector("textarea[aria-label=文字作答]")','hint-only plain');assert(!await ev('!!document.querySelector(".essay-notice-fields")'));await btn('1');await until('document.querySelector("textarea[aria-label=正文]")?.value==="第一行\\n第二行"','return notice')
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await shot('notice-mobile');await btn('保存文字')
 await until('document.body.innerText.includes("服务器已接收文字")','receipt');actual=await call('GET','/v1/client/essay-attempts/'+opened.recordGid+'/drafts');assert.deepEqual(actual.drafts[0].sections,fields);assert.equal(actual.drafts[0].text,Object.values(fields).join('\n'))
 await cdp('Page.reload');await until('document.querySelector("textarea[aria-label=正文]")?.value==="第一行\\n第二行"','reload structured')
 await btn('交卷并冻结');await until('document.body.innerText.includes("已交卷")','submitted');await shot('notice-frozen-mobile');const frozen=await call('GET','/v1/client/essay-attempts/'+opened.recordGid+'/drafts');assert(frozen.attempt.submitted);assert.deepEqual(frozen.drafts,actual.drafts);assert(await ev('Array.from(document.querySelectorAll(".essay-notice-fields textarea")).every(x=>x.disabled)'));result.submitted=true;result.savedRevision=actual.drafts[0].revision;result.canonicalExact=true
 const older=await call('POST','/v1/client/essay-attempts',{paperGid:spec.gid,publishedRevision:published.publishedRevision,clientStartId:crypto.randomUUID(),mode:'practice',questionGids:spec.questions.map(q=>q.gid)})
 const oldText='旧端标题\n称谓\n正文\n落款';await call('PUT','/v1/client/essay-attempts/'+older.recordGid+'/drafts/'+spec.questions[0].gid,{baseAttemptRev:1,baseRev:0,text:oldText})
 await cdp('Page.navigate',{url:base+'/client/?view=essay&record='+older.recordGid+'&paper=subject-qa-shenlun'});await until('document.querySelector("textarea[aria-label=文字作答]")?.value==='+JSON.stringify(oldText),'old plain text exact')
 assert(!await ev('!!document.querySelector(".essay-notice-fields")'));await shot('notice-legacy-plain');result.oldPlainFallback=true
 assert.deepEqual(errors,[]);assert.deepEqual(network.filter(u=>/^https?:/.test(u)&&!u.startsWith(base)),[]);result.errors=errors;result.externalRequests=0
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(result,null,2));console.log('ESSAY_NOTICE_REAL_EDGE_PASS '+out)
}catch(e){try{if(ev){result.failure=await ev('document.body.innerText.slice(0,4000)');await shot('failure')}}catch{};fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({message:e.message,result,errors},null,2));console.error(out);throw e}
finally{ws?.close();if(proc&&proc.exitCode===null)proc.kill();await stopHost()}
