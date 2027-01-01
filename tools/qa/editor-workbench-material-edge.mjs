import {spawn} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
const qa=path.resolve(process.argv[2]||''),url=new URL(process.argv[3]||'http://invalid'),base=url.origin
assert(path.dirname(qa).toLowerCase()===path.resolve(tmpdir()).toLowerCase()&&path.basename(qa).startsWith('FenbiSubject25QA-')&&fs.existsSync(path.join(qa,'data','web-desktop.sqlite')))
assert(url.protocol==='http:'&&url.hostname==='127.0.0.1'&&Number(url.port)>=10000&&url.port!=='8787')
const out=path.join(qa,'editor-material-'+Date.now()),profile=path.join(out,'edge-profile')
fs.mkdirSync(profile,{recursive:true})
const login=await fetch(base+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-subject',password:'subject-only-QA-2027!'})})
assert(login.ok);const auth=await login.json();assert.equal(auth.accountId,'qa-subject-owner')


async function api(method,route,body){const response=await fetch(base+route,{method,headers:{Authorization:'Bearer '+auth.accessToken,'content-type':'application/json','x-qbank-device':'editor-stage1-fixture'},...(body===undefined?{}:{body:JSON.stringify(body)})});const text=await response.text();assert(response.ok,route+' '+response.status+' '+text.slice(0,800));return JSON.parse(text)}
const chinese='/v1/editor/papers/subject-qa-chinese',essay='/v1/editor/papers/subject-qa-shenlun'
const material='甲段：学而时习之。\n乙段：温故知新。\n丙段：知之为知之。'
const modified='前导新段。\n甲段：学而不厌。\n乙段：温故知新。\n丙段：知之为知之。\n丙段：知之为知之。'
function anchor(id,quote){const start=material.indexOf(quote);assert(start>=0);return {id,state:'linked',materialSha256:createHash('sha256').update(material).digest('hex'),start,end:start+quote.length,quote}}
const paper=await api('GET',chinese),lecture=await api('GET',essay)
assert([0,2].includes(paper.questions.length)&&[0,3].includes(lecture.questions.length),'synthetic seed only')
const common={type:'subjective',material,answer:'合成参考',score:5,options:[],subject:'语文'}
const rows=[{...common,gid:'workbench-q1',stem:'工作台语文第一题',analysis:'原解析第一题',gradingSpec:{mode:'manual',materialEvidence:{version:2,refs:[anchor('a','甲段：学而时习之。'),anchor('b','乙段：温故知新。'),anchor('c','丙段：知之为知之。')]}}},{...common,gid:'workbench-q2',stem:'工作台语文第二题',analysis:'原解析第二题',gradingSpec:{mode:'manual',materialEvidence:{version:2,refs:[anchor('d','甲段：学而时习之。')]}}}]
const created=paper.questions.length?paper:await api('POST',chinese+'/questions',rows)
if(!created.published)await api('PUT',chinese+'/config',{baseRev:created.rev,payload:{published:true,allowDownload:true}})
const essayrows=[15,20,30].map((score,i)=>({gid:'workbench-essay'+(i+1),type:'subjective',stem:'工作台申论第'+(i+1)+'题',material:'申论材料。',analysis:'保留解析',answer:'参考',score,options:[],gradingSpec:{mode:'manual'},responseSpec:{kind:'text',maxChars:800}}))
if(!lecture.questions.length)await api('POST',essay+'/questions',essayrows)
const added=await api('GET',essay)
const protectedQ=added.questions[2]
if(protectedQ.score!==35)await api('PUT','/v1/editor/questions/'+protectedQ.gid,{baseRev:protectedQ.rev,payload:{...essayrows[2],score:35}})
const set=await api('GET',essay)
if(!set.published)await api('PUT',essay+'/config',{baseRev:set.rev,payload:{published:true,allowDownload:true}})
const getPaper=()=>api('GET',chinese)
const getEssay=()=>api('GET',essay)
const before=await getPaper();const reviewOnly=process.argv[4]==='review-only'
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
 if(!reviewOnly){
 await c('Page.navigate',{url:base+'/web/'})
 await until('!!document.querySelector(".login-card,.wb-catalog")','login/catalog')
 if(await ev('!!document.querySelector(".login-card")')){assert(await fill('input[autocomplete=username]','qa-subject'));assert(await fill('input[type=password]','subject-only-QA-2027!'));assert(await click('button.login-submit'))}
 await until('!!Array.from(document.querySelectorAll(".wb-catalog tr")).find(x=>x.textContent.includes("25题专项合成套卷"))','synthetic set catalog')
 await shot('catalog-1440')
 // Real catalog action; prefer the published paper row if its branch is already expanded.
 assert(await ev('(()=>{let r=Array.from(document.querySelectorAll(".wb-catalog tr")).find(x=>x.textContent.includes("25题专项 · 语文"));if(!r)r=Array.from(document.querySelectorAll(".wb-catalog tr")).find(x=>x.textContent.includes("25题专项合成套卷"));const b=r?.querySelector(".wb-open");if(!b||b.disabled)return false;b.click();return true})()'))
 await until('!!document.querySelector(".v2-focus")','open actual focused editor')
 await until('!!document.querySelector("input.search")','search input')
 const byText=(text,root='document')=>ev('(()=>{const b=Array.from('+root+'.querySelectorAll("button")).find(x=>x.textContent.trim()==='+JSON.stringify(text)+'&&!x.disabled&&x.getClientRects().length);if(!b)return false;b.scrollIntoView({block:"center"});b.click();return true})()')
 const modal=(text)=>byText(text,'document.querySelector(".modal-mask:not(.hidden):not(.tool-mask)")')
 const visibleText=()=>ev('document.body.innerText')
 const selectQuestion=async n=>{assert(await byText(String(n),'document.querySelector(".v2-group-nav")'));await until('(document.querySelector(".v2-main-panel .wb-panel-head")?.textContent||"").includes('+JSON.stringify('第 '+n+' 题')+')','question '+n)}
 const states=()=>ev('Array.from(document.querySelectorAll(".material-evidence-entry")).map(x=>[x.dataset.evidenceId,x.dataset.evidenceState])')
 const getRefs=q=>(typeof q.gradingJson==="string"?JSON.parse(q.gradingJson):q.gradingJson).materialEvidence.refs
 assert((await title()).includes('第 1 题'),await title())
 await sleep(500);if(await ev('Array.from(document.querySelectorAll(".modal-mask:not(.hidden):not(.tool-mask) button")).some(b=>b.textContent.trim()==="接着改")')){assert(await modal('接着改'));await until('!document.querySelector(".modal-mask:not(.hidden):not(.tool-mask)")','confirmed restored draft')}; const initialStates=await states();if(JSON.stringify(initialStates)===JSON.stringify([['a','linked'],['b','linked'],['c','linked']])){
 assert.deepEqual(initialStates,[['a','linked'],['b','linked'],['c','linked']])
 await shot('initial-3-linked')
 assert(await click('button[aria-label="编辑材料"]'))
 await until('!!document.querySelector(".modal-qtext textarea[aria-label=共享材料正文]")','material modal')
 assert(await fill('.modal-qtext textarea[aria-label="共享材料正文"]',modified))
 assert(await modal('更新材料'))
 await until('!document.querySelector(".modal-qtext")','saved draft material')
 await until('document.querySelectorAll(".material-evidence-entry[data-evidence-state=stale]").length===2','two stale in first')
 assert.deepEqual(await states(),[['a','stale'],['b','linked'],['c','stale']])
 await shot('first-two-stale')
 assert(await byText('发布当前套卷'))
 await until('!!document.querySelector(".tool-dialog[data-tool=issue]")','stale blocks publish')
 assert.equal((await getPaper()).contentHash,before.contentHash,'no publication while stale')
 await shot('stale-blocks-publish')
 assert(await ev('(()=>{const d=document.querySelector(".tool-dialog[data-tool=issue]");const b=Array.from(d.querySelectorAll(".issue.e")).find(x=>x.textContent.includes("第 1 题"));if(!b)return false;b.click();return true})()'))
 await until('!document.querySelector(".tool-dialog[data-tool=issue]")','jump exact issue')
 await until('document.activeElement?.getAttribute("data-field")==="material-evidence"','focus evidence field')
 await shot('issue-located-field')
 await selectQuestion(2)
 assert.deepEqual(await states(),[['d','stale']])
 assert(await byText('解除材料组全部失效依据'))
 await until('!!document.querySelector(".modal-mask:not(.hidden):not(.tool-mask)")','explicit release confirmation')
 await shot('group-release-confirm')
 assert(await modal('解除失效依据'))
 await until('document.querySelectorAll(".material-evidence-entry[data-evidence-state=pending]").length===1','second pending')
 await selectQuestion(1)
 assert.deepEqual(await states(),[['a','pending'],['b','linked'],['c','pending']])
 }else{assert.deepEqual(initialStates,[['a','pending'],['b','linked'],['c','pending']]);await selectQuestion(2);assert.deepEqual(await states(),[['d','pending']]);await selectQuestion(1);await shot('recovered-pending-draft')}
 const publish=async()=>{const old=(await getPaper()).contentHash;assert(await byText('发布当前套卷'));await until('Array.from(document.querySelectorAll(".modal-mask:not(.hidden):not(.tool-mask) button")).some(b=>b.textContent.trim()==="确认发布")','publish confirmation');await shot('publish-confirm');assert(await modal('确认发布'));await until('Array.from(document.querySelectorAll(".modal-mask:not(.hidden):not(.tool-mask) button")).some(b=>b.textContent.trim()==="覆盖发布")','existing suite confirmation');assert(await modal('覆盖发布'));await wait(async()=>{const after=await getPaper();return after.contentHash&&after.contentHash!==old},'actual changed server contentHash');await until('!(document.querySelector(".modal-mask:not(.hidden):not(.tool-mask)"))','publish complete');await sleep(350)}
 await publish()
 let committed=await getPaper();let q1=committed.questions.find(x=>x.gid==='workbench-q1'),q2=committed.questions.find(x=>x.gid==='workbench-q2')
 assert(q1&&q2);assert.equal(q1.analysis,'原解析第一题');assert.equal(q2.analysis,'原解析第二题')
 assert.deepEqual(getRefs(q1).map(x=>[x.id,x.state]),[['a','pending'],['b','linked'],['c','pending']])
 assert(getRefs(q1).filter(x=>x.state==='pending').every(x=>Object.keys(x).length===2))
 assert.deepEqual(getRefs(q2).map(x=>[x.id,x.state]),[['d','pending']])
 await shot('published-pending-retained')
 // Stable per-question workbench navigation after publishing may return to catalog.
 if(!await ev('!!document.querySelector(".v2-focus")')){
  assert(await ev('(()=>{const r=Array.from(document.querySelectorAll(".wb-catalog tr")).find(x=>x.textContent.includes("25题专项 · 语文"));const b=r?.querySelector(".wb-open");if(!b)return false;b.click();return true})()'))
  await until('!!document.querySelector(".v2-focus")','reopen published paper')
 }
 if(!(await title()).includes('第 1 题'))await selectQuestion(1)
 assert(await ev('(()=>{const row=document.querySelector(".material-evidence-entry[data-evidence-id=a]");const b=Array.from(row.querySelectorAll("button")).find(x=>x.textContent==="补录此处依据");if(!b)return false;b.click();return true})()'))
 await until('!!document.querySelector("textarea[aria-label*=材料原文]")','relink textarea')
 assert(await ev('(()=>{const t=document.querySelector("textarea[aria-label*=材料原文]");const a=t.value.indexOf("甲段：学而不厌。");if(a<0)return false;t.setSelectionRange(a,a+"甲段：学而不厌。".length);return true})()'))
 assert(await byText('保存选中依据'))
 await until('document.querySelector(".material-evidence-entry[data-evidence-id=a]")?.dataset.evidenceState==="linked"','first ref relink')
 assert.deepEqual(await states(),[['a','linked'],['b','linked'],['c','pending']])
 await selectQuestion(2);assert.deepEqual(await states(),[['d','pending']])
 await selectQuestion(1)
 await shot('relink-one-only')
 await publish()
 committed=await getPaper();q1=committed.questions.find(x=>x.gid==='workbench-q1');q2=committed.questions.find(x=>x.gid==='workbench-q2')
 assert.deepEqual(getRefs(q1).map(x=>[x.id,x.state]),[['a','linked'],['b','linked'],['c','pending']])
 assert.deepEqual(getRefs(q2).map(x=>[x.id,x.state]),[['d','pending']])
 results.push({stage:'edit-release-relink-publish',first:before.contentHash,last:committed.contentHash,refs:getRefs(q1).map(x=>[x.id,x.state]),second:getRefs(q2).map(x=>[x.id,x.state])})
 for(const [w,h,theme] of [[1440,900,'dark'],[390,844,'dark'],[390,844,'light']]){
  await dimension(w,h)
  if(await ev('document.documentElement.dataset.theme')!==theme){if(!await ev('!!document.querySelector("button[aria-label=切换主题]")?.getClientRects().length'))await click('.v4-head-menu');assert(await click('button[aria-label=切换主题]'));await until('document.documentElement.dataset.theme==='+JSON.stringify(theme),'theme')}
  assert(await ev('document.documentElement.scrollWidth<=innerWidth+2'))
  await shot('editor-'+w+'-'+theme)
 }
 }else{const qq=before.questions;assert.deepEqual(qq[0].gradingJson.materialEvidence.refs.map(x=>[x.id,x.state]),[['a','linked'],['b','linked'],['c','pending']]);assert.deepEqual(qq[1].gradingJson.materialEvidence.refs.map(x=>[x.id,x.state]),[['d','pending']])}
 const reviewClick=(text,root='document')=>ev('(()=>{const b=Array.from('+root+'.querySelectorAll("button")).find(x=>x.textContent.trim()==='+JSON.stringify(text)+'&&!x.disabled&&x.getClientRects().length);if(!b)return false;b.click();return true})()')
 // Actual student exam and submitted report through the same local account, no simulated transport.
 await dimension(1440,900);await c('Page.navigate',{url:base+'/client/?view=library&tab=papers'})
 await until('!!document.querySelector(".login-card,.learning-app")','student login')
 if(await ev('!!document.querySelector(".login-card")')){assert(await fill('input[autocomplete=username]','qa-subject'));assert(await fill('input[type=password]','subject-only-QA-2027!'));assert(await click('button.login-submit'))}
 const card='Array.from(document.querySelectorAll(".ll-paper-card")).find(x=>x.textContent.includes("25题专项 · 语文"))'
 await until('!!('+card+')','new published paper')
 assert(await ev('(()=>{const b=('+card+')?.querySelector("button[aria-label=模拟考试]");if(!b||b.disabled)return false;b.click();return true})()'))
 await until('!!document.querySelector(".learning-exam")','student active exam')
 assert(!await ev('!!document.querySelector(".material-evidence-review,.material-evidence-editor")'))
 for(let i=0;i<2;i++){
  assert(await click('.le-dock-open'));await until('!!document.querySelector(".le-sheet-grid")','answer grid')
  assert(await ev('(()=>{const b=Array.from(document.querySelectorAll(".le-sheet-grid .le-cell")).find(x=>x.getAttribute("aria-label")?.startsWith('+JSON.stringify('第 '+(i+1)+' 题，')+'));if(!b)return false;b.click();return true})()'))
  await until('!!document.querySelector(".le-question textarea:not([disabled])")','actual answer '+i)
  const stem='工作台语文第'+(i===0?'一':'二')+'题'
  const row='Array.from(document.querySelectorAll(".le-question")).find(a=>a.querySelector(".le-stem")?.textContent.includes('+JSON.stringify(stem)+'))'
  assert(await ev('(()=>{const t=('+row+')?.querySelector("textarea:not([disabled])");if(!t)return false;t.focus();t.value='+JSON.stringify('合成作答 '+(i+1))+';t.dispatchEvent(new Event("input",{bubbles:true}));t.blur();return true})()'))
  await until('('+row+')?.querySelector("textarea")?.value==='+JSON.stringify('合成作答 '+(i+1)),'actual current answer text')
  assert(!await ev('!!document.querySelector(".material-evidence-review,.material-evidence-editor")'))
  await shot('student-active-'+(i+1))
 }
 const submit=await ev('(()=>{const b=document.querySelector(".le-submit")||Array.from(document.querySelectorAll("button")).find(x=>x.textContent.trim()==="交卷");if(!b||b.disabled)return false;b.click();return true})()');assert(submit)
 await until('new URL(location.href).searchParams.get("view")==="report"','submitted actual report')
 const record=await ev('new URL(location.href).searchParams.get("record")');assert(record)
 for(let i=0;i<2;i++){
  await until('!!document.querySelector(".lr-grid-toggle")','report card')
  assert(await ev('(()=>{const b=document.querySelector(".lr-grid-toggle");if(b.getAttribute("aria-expanded")!=="true")b.click();return true})()'))
  await until('!!document.querySelector("#lr-question-grid:not([hidden])")','report grid')
  assert(await ev('(()=>{const b=Array.from(document.querySelectorAll("#lr-question-grid button:not([hidden])")).find(x=>x.getAttribute("aria-label")?.startsWith('+JSON.stringify('第 '+(i+1)+' 题，')+'));if(!b)return false;b.click();return true})()'))
  const row='Array.from(document.querySelectorAll("article.lr-question")).find(x=>x.getAttribute("aria-current")==="step")'
  await until('!!('+row+')&&!!('+row+').querySelector(".lr-comparison")','current review')
  const count=await ev('('+row+').querySelectorAll(".material-evidence-review button.ghost").length')
  assert.equal(count,i===0?2:0,'only valid refs for current question')
  if(i===0){assert(await ev('(()=>{const b=('+row+').querySelector(".material-evidence-review button.ghost");b.click();return true})()'));await until('!!document.querySelector("dialog.material-evidence-dialog[open]")','open exact location');assert.equal(await ev('document.querySelector("dialog.material-evidence-dialog[open] mark").textContent'),'甲段：学而不厌。');await shot('student-report-location');assert(await reviewClick('关闭','document.querySelector("dialog.material-evidence-dialog[open]")'))}
  assert(!await ev('('+row+').innerText.includes("待补")&&('+row+').innerText.includes("材料依据待补")'))
  await shot('student-review-'+(i+1))
 }
 results.push({stage:'actual-student-submit-review',record,validReferences:[2,0]})
 assert.equal(errors.length,0,errors.join('\n'));assert.equal(network.filter(x=>/^https?:/.test(x.url)&&new URL(x.url).origin!==base).length,0)
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({results,screens,errors},null,2))
 console.log('EDITOR_STAGE1_MATERIAL_EDGE_PASS',JSON.stringify({out,results,screens:screens.length}))
} catch(e) {
 let page=null;try{page=await evaluate('({url:location.href,body:document.body.innerText.slice(0,6000),modals:Array.from(document.querySelectorAll(".modal-mask:not(.hidden)")).map(x=>x.innerText),buttons:Array.from(document.querySelectorAll(".modal-mask:not(.hidden) button")).map(b=>[b.textContent,b.disabled,b.getClientRects().length])})');await shotRef('failure')}catch{}
 fs.writeFileSync(path.join(out,'failed.json'),JSON.stringify({message:String(e),page,results,errors,network:network.map(x=>({url:x.url,method:x.method})),screens},null,2))
 console.log('EVIDENCE',out)
 throw e
} finally {try{ws?.close()}catch{}if(edge.exitCode===null)edge.kill()}