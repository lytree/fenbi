import {spawn} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
const qa=path.resolve(process.argv[2]||''),url=new URL(process.argv[3]||'http://invalid'),base=url.origin
assert(path.dirname(qa).toLowerCase()===path.resolve(tmpdir()).toLowerCase()&&path.basename(qa).startsWith('FenbiSubject25QA-')&&fs.existsSync(path.join(qa,'data','web-desktop.sqlite')))
assert(url.protocol==='http:'&&url.hostname==='127.0.0.1'&&Number(url.port)>=10000&&url.port!=='8787')
const out=path.join(qa,'editor-batch-selection-'+Date.now()),profile=path.join(out,'edge-profile')
fs.mkdirSync(profile,{recursive:true})
const login=await fetch(base+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-subject',password:'subject-only-QA-2027!'})})
assert(login.ok);const auth=await login.json();assert.equal(auth.accountId,'qa-subject-owner')
const getPaper=async()=>{const r=await fetch(base+'/v1/client/papers/subject-qa-shenlun',{headers:{Authorization:'Bearer '+auth.accessToken}});assert(r.ok);return r.json()}
const before=await getPaper();assert.equal(before.questions.length,3);assert(before.contentHash);assert.deepEqual(before.questions.map(x=>x.score),[10,10,10])
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function wait(fn,label,timeout=45000){let last,end=Date.now()+timeout;while(Date.now()<end){try{const v=await fn();if(v)return v}catch(e){last=e}await sleep(180)}throw Error(label+(last?' '+last.message:''))}
const edge=spawn(process.env.EDGE_BINARY||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--no-first-run','--disable-background-networking','--disable-extensions','--disable-sync','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
let ws,evaluate,shotRef;const errors=[],network=[],results=[],screens=[]
try{
 const pf=path.join(profile,'DevToolsActivePort');await wait(()=>fs.existsSync(pf),'Edge debug port')
 const port=Number(fs.readFileSync(pf,'utf8').split(/\r?\n/)[0])
 const tab=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page')
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j})
 let id=0;const pending=new Map()
 const c=(method,params={})=>new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('CDP timeout '+method))},18000);pending.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}))})
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);else if(m.method==='Network.requestWillBeSent')network.push({url:m.params.request.url,method:m.params.request.method,preferenceKey:m.params.request.url===base+'/v1/web-state'?(()=>{try{return JSON.parse(m.params.request.postData||'{}').key}catch{return null}})():undefined})}
 async function ev(expression){const r=await c('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 evaluate=ev;const until=(x,l)=>wait(()=>ev(x),l)
 const click=s=>ev('(()=>{const e=document.querySelector('+JSON.stringify(s)+');if(!e||e.disabled)return false;e.click();return true})()')
 const fill=(s,v)=>ev('(()=>{const e=document.querySelector('+JSON.stringify(s)+');if(!e||e.disabled)return false;e.value='+JSON.stringify(v)+';e.dispatchEvent(new Event("input",{bubbles:true}));return true})()')
 const shot=async name=>{await sleep(350);const r=await c('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(r.data,'base64'));screens.push(name)}
 shotRef=shot;const dimension=async(w,h)=>{await c('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false});await sleep(300)}
 const title=()=>ev('document.querySelector(".v2-main-panel .wb-panel-head")?.textContent||""')
 const search='input.search'
 await c('Page.enable');await c('Runtime.enable');await c('Network.enable')
 await dimension(1440,900)
 await c('Page.navigate',{url:base+'/web/'})
 await until('!!document.querySelector(".login-card,.wb-catalog")','login/catalog')
 if(await ev('!!document.querySelector(".login-card")')){assert(await fill('input[autocomplete=username]','qa-subject'));assert(await fill('input[type=password]','subject-only-QA-2027!'));assert(await click('button.login-submit'))}
 await until('!!Array.from(document.querySelectorAll(".wb-catalog tr")).find(x=>x.textContent.includes("25题专项合成套卷"))','synthetic set catalog')
 await shot('catalog-1440')
 // Real catalog action; prefer the published paper row if its branch is already expanded.
 assert(await ev('(()=>{let r=Array.from(document.querySelectorAll(".wb-catalog tr")).find(x=>x.textContent.includes("25题专项 · 申论"));if(!r)r=Array.from(document.querySelectorAll(".wb-catalog tr")).find(x=>x.textContent.includes("25题专项合成套卷"));const b=r?.querySelector(".wb-open");if(!b||b.disabled)return false;b.click();return true})()'))
 await until('!!document.querySelector(".v2-focus")','open actual focused editor')
 await until('!!document.querySelector("input.search")','search input')
 const byText=(text,root='document')=>ev('(()=>{const b=Array.from('+root+'.querySelectorAll("button")).find(x=>x.textContent.trim()==='+JSON.stringify(text)+'&&!x.disabled&&x.getClientRects().length);if(!b)return false;b.scrollIntoView({block:"center"});b.click();return true})()')
 const modal=(text)=>byText(text,'document.querySelector(".modal-mask:not(.hidden)")')
 const scores=async()=> (await getPaper()).questions.map(x=>x.score)
 const batch='document.querySelector("[data-completeness-pane]")'
 const waitText=(s,l)=>until('document.body.innerText.includes('+JSON.stringify(s)+')',l)
 const openBatch=async()=>{assert(await ev('(()=>{const b=Array.from(document.querySelectorAll("summary")).find(x=>x.getAttribute("aria-label")==="套卷操作");if(!b)return false;b.click();return true})()'));assert(await byText('完整度'));await until('!!document.querySelector("[data-completeness-pane] [data-action=preview-batch]")','actual batch loaded')}
 const checkAll=async()=>{assert(await click('input[aria-label="全选当前筛选题目"]'));await waitText('已选 3 题','all chosen')}
 const setScore=async n=>assert(await fill('[data-completeness-pane] .completeness-batch input[type=number]',String(n)))
 const preview=async total=>{assert(await click('[data-action=preview-batch]'));await waitText('预计总分 '+total,'preview total '+total)}
 const apply=async expected=>{assert(await click('[data-action=apply-batch]'));await wait(async()=>JSON.stringify(await scores())===JSON.stringify(expected),'actual scores '+expected);await until('!document.querySelector("[data-action=apply-batch]:not([disabled])")','batch complete')}
 await openBatch();
 assert(await click('[data-completeness-item=workbench-essay3] input[type=checkbox]'));await waitText('已选 1 题','only protected selected')
 await setScore(19);await preview(30)
 await waitText('预计更新 0 题 · 跳过 1 题','protected-only preview')
 await shot('only-protected-preview')
 assert.deepEqual(await scores(),[10,10,10])
 const beforeRev=(await getPaper()).questions.map(q=>q.rev)
 assert(await click('[data-action=apply-batch]'))
 await waitText('已批量更新 0 题，跳过 1 题','protected-only apply no change')
 assert.deepEqual(await scores(),[10,10,10]);assert.deepEqual((await getPaper()).questions.map(q=>q.rev),beforeRev)
 assert(await click('[data-completeness-item=workbench-essay1] input[type=checkbox]'));await waitText('已选 1 题','one unprotected selected')
 await setScore(19);await preview(39)
 await waitText('预计更新 1 题 · 跳过 0 题','specific subset preview')
 await shot('subset-preview')
 assert(await click('.tool-dialog[data-tool=completeness] .tool-close'));await until('!document.querySelector(".tool-dialog[data-tool=completeness]")','cancel chosen subset')
 assert.deepEqual(await scores(),[10,10,10]);assert.deepEqual((await getPaper()).questions.map(q=>q.rev),beforeRev)
 results.push({stage:'selected protected only / selected unprotected cancel',unchanged:true,scores:await scores(),revisions:beforeRev}); assert.equal(errors.length,0,errors.join('\n'));assert.equal(network.filter(x=>/^https?:/.test(x.url)&&new URL(x.url).origin!==base).length,0)
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({results,screens,errors},null,2))
 console.log('EDITOR_STAGE1_BATCH_SELECTION_EDGE_PASS',JSON.stringify({out,results,screens:screens.length}))
} catch(e) {
 let page=null;try{page=await evaluate('({url:location.href,body:document.body.innerText.slice(0,6000),buttons:Array.from(document.querySelectorAll("button,summary,[role=menuitem]")).filter(x=>x.getClientRects().length).map(x=>[x.textContent?.trim(),x.getAttribute("aria-label"),x.getAttribute("data-action"),x.disabled])})');await shotRef('failure')}catch{};fs.writeFileSync(path.join(out,'failed.json'),JSON.stringify({message:String(e),page,results,errors,network:network.map(x=>({url:x.url,method:x.method})),screens},null,2))
 console.log('EVIDENCE',out)
 throw e
} finally {try{ws?.close()}catch{}if(edge.exitCode===null)edge.kill()}