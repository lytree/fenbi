import {spawn,spawnSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:net'
import {createServer as createHttpServer} from 'node:http'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const root=process.env.FENBI_QA_ROOT||path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..')
const qa=fs.mkdtempSync(path.join(tmpdir(),'FenbiSubject25QA-'))
const data=path.join(qa,'data'),out=path.join(qa,'web60-pair-edge');fs.mkdirSync(out)
const seed=path.join(root,'tools/qa/subject-25-seed/bin/Debug/net10.0/Subject25Seed.dll')
const web=path.join(root,'src/QBank.Web/bin/Debug/net10.0/QBank.Web.dll')
const assets=process.env.FENBI_QA_ASSETS||path.join(root,'frontend/dist')
assert(fs.existsSync(seed)&&fs.existsSync(web)&&fs.existsSync(path.join(assets,'client.html')))
const created=spawnSync('dotnet',[seed,data],{windowsHide:true,encoding:'utf8'});assert.equal(created.status,0,created.stderr)
const socket=createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));assert(port>=10000&&port!==8787)
const base='http://127.0.0.1:'+port, sleep=ms=>new Promise(r=>setTimeout(r,ms))
const wait=async(fn,label,timeout=25000)=>{let last,end=Date.now()+timeout;while(Date.now()<end){try{const v=await fn();if(v)return v}catch(e){last=e}await sleep(160)}throw Error(label+(last?' '+last.message:''))}
let host, proc, ws, ev, cdp, shot, token
const errors=[],network=[],postBodies=[],result={screens:[],port};let referenceHost,referenceBase
function stopHost(){if(!host||host.exitCode!==null)return Promise.resolve();const h=host;return new Promise((r,j)=>{const timeout=setTimeout(()=>j(Error('isolated host exit timeout')),10000);h.once('exit',()=>{clearTimeout(timeout);r()});h.kill()})}
async function launch(enabled){const fd=fs.openSync(path.join(out,enabled?'enabled.log':'paused.log'),'a');host=spawn('dotnet',[web,'--urls='+base,'--Db:Path='+path.join(data,'web-desktop.sqlite'),'--Files:Path='+path.join(data,'media'),'--Web:Assets='+assets,'--Training:EnableMathTimedReceipt=false',...['EnablePrivateAnswerPages','EnableEssayConfigurationStorage','EnableEssayAttemptClock','EnableEssaySubmissionPreview','EnableEssayCatalogPreview','EnableEssayStudyPreview','EnableEssayGradingPreview','EnableEssayRecitationPreview','EnableEssayLearning'].map(n=>'--Training:'+n+'=true'),'--Ai:Enabled=false'],{cwd:path.dirname(web),windowsHide:true,stdio:['ignore',fd,fd]});fs.closeSync(fd);await wait(async()=>{assert(host.exitCode===null,'isolated host exited');const r=await fetch(base+'/healthz');return r.ok},'host ready',90000)}
async function call(method,suffix,body){const res=await fetch(base+suffix,{method,headers:{Authorization:'Bearer '+token,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});assert(res.ok,suffix+' '+res.status);return res.json()}
async function auth(){const res=await fetch(base+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-subject',password:'subject-only-QA-2027!'})});assert(res.ok);const a=await res.json();assert.equal(a.accountId,'qa-subject-owner');token=a.accessToken}
try{
 await launch(true);await auth()
 const ref=path.resolve(process.env.FENBI_QA_REFERENCE||'');assert(fs.existsSync(path.join(ref,'index.html')))
 const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.svg':'image/svg+xml','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf'}
 referenceHost=createHttpServer((req,res)=>{try{const u=new URL(req.url,'http://127.0.0.1'),p=path.resolve(ref,'.'+decodeURIComponent(u.pathname));if(p!==ref&&!p.startsWith(ref+path.sep)){res.writeHead(403);res.end();return}const file=fs.existsSync(p)&&fs.statSync(p).isFile()?p:path.join(ref,'index.html');res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream'});res.end(fs.readFileSync(file))}catch{res.writeHead(500);res.end()}})
 await new Promise(r=>referenceHost.listen(0,'127.0.0.1',r));referenceBase='http://127.0.0.1:'+referenceHost.address().port;result.referencePort=referenceHost.address().port
 // Exact data from current committed template CalcReplayWorkflow. Source IDs intentionally synthetic.
 const fixtures=[['128 × 25',3200,'3100',7,10],['48 × 15',720,'720',13,10],['728 ÷ 7',104,null,null,10],['96 + 87',183,'183',5,8],['305 − 147',158,'148',18,10],['12 × 11',132,'132',null,null]]
 const rows=[0,1].map(batch=>({entity:'calc_session',gid:'50000000-0000-4000-8000-00000000000'+(batch+1),op:'upsert',baseRev:0,payload:{schemaVersion:1,finishedAt:1798301100000+batch*60000,kind:'custom-standard',mode:'fast',ruleVersion:'calc-v1',sourceGid:null,items:fixtures.slice(batch*3,batch*3+3).map((f,i)=>({itemId:'60000000-0000-4000-8000-00000000000'+(batch*3+i+1),prompt:f[0],parameters:{correctValue:f[1],decimals:0,percentInput:false,tolerance:{kind:'exact'},targets:f[4]===null?null:{pass:f[4],good:f[4],excellent:f[4]},correctAnswer:String(f[1])},input:f[2],correct:f[2]===null?null:Number(f[2])===f[1],durationMs:f[3]===null?null:1000*f[3],targetMs:f[4]===null?null:1000*f[4],originItemId:null}))}}))
 const push=await fetch(base+'/v1/sync/push',{method:'POST',headers:{Authorization:'Bearer '+token,'content-type':'application/json','Idempotency-Key':'70000000-0000-4000-8000-000000000001'},body:JSON.stringify({items:rows})})
 const pushed=await push.json();assert(push.ok,JSON.stringify(pushed));assert(pushed.results.every(r=>r.status==='applied'),JSON.stringify(pushed));result.seeded=rows.map(r=>r.gid);result.fixture=fixtures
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
 const view={width:1179,height:652,deviceScaleFactor:1,mobile:false}
 await cdp('Emulation.setDeviceMetricsOverride',view)
 const expected=['128 × 25','48 × 15','728 ÷ 7','305 − 147'];const allExpected=fixtures.map(x=>x[0]),wrongExpected=['128 × 25','305 − 147']
 const selectText=async(sel,text)=>ev('(()=>{const e=Array.from(document.querySelectorAll('+JSON.stringify(sel)+')).find(b=>b.textContent.trim()=== '+JSON.stringify(text)+');if(!e)return false;e.click();return true})()')
 const bounds=async sel=>ev('(()=>{const el=document.querySelector('+JSON.stringify(sel)+');if(!el)return null;const b=el.getBoundingClientRect(),s=getComputedStyle(el);return {x:b.x,y:b.y,w:b.width,h:b.height,fontFamily:s.fontFamily,fontSize:s.fontSize,background:s.backgroundColor,scrollTop:el.scrollTop,scrollHeight:el.scrollHeight,clientHeight:el.clientHeight}})()')
 const capture=async(name,sel)=>{await shot(name);const b=await bounds(sel);assert(b&&b.w>0&&b.h>0);const x=Math.max(0,Math.floor(b.x)),y=Math.max(0,Math.floor(b.y)),right=Math.min(view.width,Math.ceil(b.x+b.w)),bottom=Math.min(view.height,Math.ceil(b.y+b.h));assert(right>x&&bottom>y,name+' visible region');const r=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,clip:{x,y,width:right-x,height:bottom-y,scale:1}});fs.writeFileSync(path.join(out,name+'-grid.png'),Buffer.from(r.data,'base64'));return {bounds:b,viewportClip:{x,y,width:right-x,height:bottom-y},viewport:await ev('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scrollX,scrollY,theme:document.documentElement.dataset.theme,classes:document.documentElement.className})')}}
 const pairs=[]
 for(const theme of ['dark','light']){
   await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]})
   // Set legitimate theme preference through the design's own documented storage key.
   await cdp('Page.navigate',{url:referenceBase+'/?view=Web-60-14#case/fenbi'});await until('!!document.querySelector(".fb-study-calcrows")','reference CalcReplayWorkflow')
   await ev('localStorage.setItem("vue-antd-template:theme",'+JSON.stringify(theme)+')');await cdp('Page.reload');await until('!!document.querySelector(".fb-study-calcrows")','reference reload')
   await until('document.documentElement.classList.contains("dark")==='+String(theme==='dark'),'reference theme')
   const designPending=await ev('Array.from(document.querySelectorAll(".fb-study-calcrows .fb-calc-record")).map(x=>x.querySelector("b").textContent)')
   assert.deepEqual([...designPending].sort(),[...expected].sort())
   await ev('document.querySelector(".fb-study-filters").scrollIntoView({block:"start",behavior:"instant"})');await sleep(250)
   await shot('reference-pending-'+theme)
   assert(await selectText('.fb-study-filters button','全部'));await until('document.querySelectorAll(".fb-study-calcrows .fb-calc-record").length===6','six reference all')
   const designAll=await ev('Array.from(document.querySelectorAll(".fb-study-calcrows .fb-calc-record")).map(x=>x.querySelector("b").textContent)')
   assert.deepEqual([...designAll].sort(),[...allExpected].sort());await shot('reference-all-'+theme)
   assert(await selectText('.fb-study-filters button','原答错误'));await until('document.querySelectorAll(".fb-study-calcrows .fb-calc-record").length===2','two reference wrong')
   const designCards=await ev('Array.from(document.querySelectorAll(".fb-study-calcrows .fb-calc-record")).map(x=>x.querySelector("b").textContent)')
   assert.deepEqual([...designCards].sort(),[...wrongExpected].sort());assert(await ev('Array.from(document.querySelectorAll(".fb-study-calcrows input")).every(x=>!x.checked)'))
   const reference=await capture('reference-'+theme,'.fb-study-calcrows');reference.cards=designCards;reference.pending=designPending;reference.all=designAll
   await cdp('Page.navigate',{url:base+'/client/?view=calc'});await until('!!document.querySelector(".login-card,.learning-app")','actual login')
   if(await ev('!!document.querySelector(".login-card")')){await fill('input[autocomplete=username]','qa-subject');await fill('input[type=password]','subject-only-QA-2027!');await btn('登录');await cdp('Page.navigate',{url:base+'/client/?view=calc'})}
   await until('!!document.querySelector("button[aria-label=历史记录]")','actual calc entry')
   // The app uses data-theme and the synthetic account's own UI preference, not modified CSS.
   if(await ev('document.documentElement.dataset.theme')!==theme){
     assert(await ev('(()=>{const b=Array.from(document.querySelectorAll("button")).find(x=>/切换.*(白天|夜间|浅色|深色)|白天|夜间/.test(x.getAttribute("aria-label")||x.title||x.textContent.trim()));if(!b)return false;b.click();return true})()'))
   }
   await until('document.documentElement.dataset.theme==='+JSON.stringify(theme),'actual theme')
   assert(await ev('(()=>{document.querySelector("button[aria-label=历史记录]").click();return true})()'))
   await btn('错题与超时复盘');await until('document.querySelectorAll(".lc-replay-row").length>0','actual pending entries')
   const actualPending=await ev('Array.from(document.querySelectorAll(".lc-replay-row")).map(x=>x.querySelector("b").textContent)')
   assert.deepEqual([...actualPending].sort(),[...expected.filter(x=>x!=='728 ÷ 7')].sort())
   await shot('actual-pending-'+theme)
   assert(await selectText('.lc-replay-tabs button','全部'));await sleep(200)
   const actualAll=await ev('Array.from(document.querySelectorAll(".lc-replay-row")).map(x=>x.querySelector("b").textContent)')
   assert.deepEqual([...actualAll].sort(),[...actualPending].sort());await shot('actual-all-'+theme)
   assert(await selectText('.lc-replay-tabs button','原答错误'));await until('document.querySelectorAll(".lc-replay-row").length===2','two actual wrong')
   const actualCards=await ev('Array.from(document.querySelectorAll(".lc-replay-row")).map(x=>x.querySelector("b").textContent)')
   assert.deepEqual([...actualCards].sort(),[...wrongExpected].sort())
   assert(await ev('Array.from(document.querySelectorAll(".lc-replay-row input")).every(x=>!x.checked)'))
   const actual=await capture('actual-'+theme,'.lc-replay-grid');actual.cards=actualCards;actual.pending=actualPending;actual.all=actualAll
   pairs.push({theme,reference,actual,strictAccepted:false})
 }
 result.pairs=pairs;result.referenceSource='a8a1636a52e617a287585398f4990a1b2ca05ff7';result.actualSource='0f23e81fb83a37aa1332a09f4e5a0c1383f1d245';result.strictAccepted=false
 assert.deepEqual(errors,[]);assert.deepEqual(network.filter(u=>/^https?:/.test(u)&&!u.startsWith(base)&&!u.startsWith(referenceBase)),[]);result.errors=errors;result.externalRequests=0;fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(result,null,2));console.log('WEB60_STATE_PAIR_PASS '+out)
}catch(e){try{if(ev){result.failure=await ev('document.body.innerText.slice(0,4000)');await shot('failure')}}catch{};fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({message:e.message,result,errors},null,2));console.error(out);throw e}
finally{ws?.close();if(proc&&proc.exitCode===null)proc.kill();if(referenceHost)await new Promise(r=>referenceHost.close(r));await stopHost()}
