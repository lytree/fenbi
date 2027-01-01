import {spawn} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
const qa=path.resolve(process.argv[2]||''),url=new URL(process.argv[3]||'http://invalid'),base=url.origin
assert(path.dirname(qa).toLowerCase()===path.resolve(tmpdir()).toLowerCase()&&path.basename(qa).startsWith('FenbiSubject25QA-')&&fs.existsSync(path.join(qa,'data','web-desktop.sqlite')))
assert(url.protocol==='http:'&&url.hostname==='127.0.0.1'&&Number(url.port)>=10000&&url.port!=='8787')
const out=path.join(qa,'editor-workbench-'+Date.now()),profile=path.join(out,'edge-profile')
fs.mkdirSync(profile,{recursive:true})
const login=await fetch(base+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-subject',password:'subject-only-QA-2027!'})})
assert(login.ok);const auth=await login.json();assert.equal(auth.accountId,'qa-subject-owner')
const getPaper=async()=>{const r=await fetch(base+'/v1/client/papers/subject-qa-shenlun',{headers:{Authorization:'Bearer '+auth.accessToken}});assert(r.ok);return r.json()}
const before=await getPaper();assert.equal(before.questions.length,6);assert(before.contentHash)
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function wait(fn,label,timeout=45000){let last,end=Date.now()+timeout;while(Date.now()<end){try{const v=await fn();if(v)return v}catch(e){last=e}await sleep(180)}throw Error(label+(last?' '+last.message:''))}
const edge=spawn(process.env.EDGE_BINARY||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--no-first-run','--disable-background-networking','--disable-extensions','--disable-sync','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
let ws;const errors=[],network=[],results=[],screens=[]
try{
 const pf=path.join(profile,'DevToolsActivePort');await wait(()=>fs.existsSync(pf),'Edge debug port')
 const port=Number(fs.readFileSync(pf,'utf8').split(/\r?\n/)[0])
 const tab=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page')
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j})
 let id=0;const pending=new Map()
 const c=(method,params={})=>new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('CDP timeout '+method))},18000);pending.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}))})
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);else if(m.method==='Network.requestWillBeSent')network.push({url:m.params.request.url,method:m.params.request.method,preferenceKey:m.params.request.url===base+'/v1/web-state'?(()=>{try{return JSON.parse(m.params.request.postData||'{}').key}catch{return null}})():undefined})}
 async function ev(expression){const r=await c('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 const until=(x,l)=>wait(()=>ev(x),l)
 const click=s=>ev('(()=>{const e=document.querySelector('+JSON.stringify(s)+');if(!e||e.disabled)return false;e.click();return true})()')
 const fill=(s,v)=>ev('(()=>{const e=document.querySelector('+JSON.stringify(s)+');if(!e||e.disabled)return false;e.value='+JSON.stringify(v)+';e.dispatchEvent(new Event("input",{bubbles:true}));return true})()')
 const shot=async name=>{const r=await c('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(r.data,'base64'));screens.push(name)}
 const dimension=async(w,h)=>{await c('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false});await sleep(300)}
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
 const initial=await title()
 assert(initial.includes('第 1 题'),initial)
 // Theme setting and resize go through actual browser state and UI controls.
 for(const [w,h,theme] of [[1440,900,'light'],[1440,900,'dark'],[390,844,'dark'],[390,844,'light']]){
   await dimension(w,h)
   if(await ev('document.documentElement.dataset.theme')!==theme){
     if(!await ev('!!document.querySelector("button[aria-label=切换主题]")?.getClientRects().length'))await click('.v4-head-menu')
     assert(await click('button[aria-label="切换主题"]'));await until('document.documentElement.dataset.theme==='+JSON.stringify(theme),'theme')
   }
   if(w<900&&await ev('!!document.querySelector(".v4-compact-head.v4-head-open")'))assert(await click('.v4-head-menu'))
   const tag=w+'-'+theme
   if(w<900)await until('document.querySelector(".v2-focus")?.classList.contains("v2-dir-closed") && !document.querySelector(".v2-directory")?.getClientRects().length','narrow directory is collapsed')
   else await until('!!document.querySelector(".v2-directory")?.getClientRects().length','wide directory is visible')
   // Workbar is usable at both widths; never interact with an input absent from the actual DOM.
   assert(await ev('!!document.querySelector("input.search")?.getClientRects().length'),'search is visible '+tag)
   assert(await fill(search,'【B02】'))
   await until('(document.querySelector(".v2-main-panel .wb-panel-head")?.textContent||"").includes("第 5 题")','filter selects fifth')
   assert(await ev('!!document.querySelector("button[aria-label=上一题]")?.disabled&&!!document.querySelector("button[aria-label=下一题]")?.disabled'))
   await shot(tag+'-matched')
   assert(await fill(search,'绝不匹配的工作台隔离样题'))
   await until('(document.querySelector(".v2-main-panel")?.textContent||"").includes("暂无匹配题目")','empty match')
   assert(!await ev('!!document.querySelector(".v2-focused-card")'),'no hidden question edit panel')
   const size=await ev('({viewport:innerWidth,page:document.documentElement.scrollWidth,main:document.querySelector(".v2-main-panel")?.clientWidth})')
   assert(size.page<=size.viewport+2,JSON.stringify(size))
   await shot(tag+'-empty')
   assert(await fill(search,''))
   await until('(document.querySelector(".v2-main-panel .wb-panel-head")?.textContent||"").includes("第 1 题")','clear restores first focus')
   await shot(tag+'-restored')
   if(w>=900){
     assert(await click('button[data-view=material]'))
     await until('!!document.querySelector("textarea[aria-label=共享材料正文]")','shared material workbench')
     await shot(tag+'-material-workbench')
     assert(await click('button[data-view=list]'))
     await until('(document.querySelector(".v2-main-panel .wb-panel-head")?.textContent||"").includes("第 1 题")','return question workbench')
   }
   assert(await click('button[aria-label="编辑材料"]'))
   await until('!!document.querySelector(".modal-qtext textarea[aria-label=共享材料正文]")','material modal')
   const originalMaterial=await ev('document.querySelector(".modal-qtext textarea[aria-label=共享材料正文]").value')
   assert(originalMaterial.includes('社区'))
   assert(await fill('.modal-qtext textarea[aria-label="共享材料正文"]',originalMaterial+'\n仅供取消验收'))
   await sleep(400)
   await shot(tag+'-material-cancel')
   assert(await ev('(()=>{const b=Array.from(document.querySelectorAll(".modal-qtext .mfoot button")).find(x=>x.textContent.trim()==="取消");if(!b)return false;b.click();return true})()'))
   await until('!document.querySelector(".modal-qtext")','cancel material edit')
   assert(await click('button[aria-label="编辑材料"]'))
   await until('!!document.querySelector(".modal-qtext textarea[aria-label=共享材料正文]")','open again')
   assert.equal(await ev('document.querySelector(".modal-qtext textarea[aria-label=共享材料正文]").value'),originalMaterial)
   assert(await ev('(()=>{const b=Array.from(document.querySelectorAll(".modal-qtext .mfoot button")).find(x=>x.textContent.trim()==="取消");if(!b)return false;b.click();return true})()'))
   await until('!document.querySelector(".modal-qtext")','close material modal')
   assert(await click('button[aria-label="整卷预览"]'))
   await until('!!document.querySelector(".paper-preview-page[open]")','whole paper preview')
   assert((await ev('document.querySelector(".paper-preview-page .full-meta")?.textContent||""')).includes('6 题'))
   await sleep(350)
   await shot(tag+'-whole-preview')
   assert(await click('.paper-preview-page button[aria-label="返回编辑器"]'))
   await until('!document.querySelector(".paper-preview-page")','return editor from whole paper')
   assert((await title()).includes('第 1 题'))
   results.push({width:w,height:h,theme,filtered:5,empty:true,restored:1,materialCancel:true,wholePreview:true,size})
 }
 const after=await getPaper();assert.equal(after.contentHash,before.contentHash,'published snapshot unchanged')
 assert.equal(errors.length,0,errors.join('\n'))
 const external=network.filter(x=>/^https?:/.test(x.url)&&new URL(x.url).origin!==base)
 assert.equal(external.length,0,JSON.stringify(external))
 const preferences=network.filter(x=>x.url===base+'/v1/web-state'&&x.method==='POST'&&['editor:fenbi.lan-editor.theme','editor:fenbi.lan-editor.ui-scale','editor:fenbi.lan-editor.atmosphere'].includes(x.preferenceKey))
 const writes=network.filter(x=>x.url.startsWith(base+'/v1/')&&!['GET','HEAD','OPTIONS'].includes(x.method)&&!x.url.endsWith('/v1/auth/login')&&!preferences.includes(x))
 assert.equal(writes.length,0,JSON.stringify(writes))
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({results,errors,external,writes,preferences,screens,contentHash:before.contentHash},null,2))
 console.log('EDITOR_STAGE1_FILTER_EDGE_PASS',JSON.stringify({out,checks:results.length,screens:screens.length,preferences:preferences.length}))
} catch(e) {
 fs.writeFileSync(path.join(out,'failed.json'),JSON.stringify({message:String(e),results,errors,network:network.map(x=>({url:x.url,method:x.method})),screens},null,2))
 throw e
} finally {try{ws?.close()}catch{}if(edge.exitCode===null)edge.kill()}