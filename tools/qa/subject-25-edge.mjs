import {spawn} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..')
const fixture=JSON.parse(fs.readFileSync(path.join(root,'tools/qa/fenbi-subject-samples.json'),'utf8')).samples
const qa=path.resolve(process.argv[2]||''),url=new URL(process.argv[3]||'http://invalid')
assert(path.dirname(qa).toLowerCase()===path.resolve(tmpdir()).toLowerCase()&&path.basename(qa).startsWith('FenbiSubject25QA-'))
const tag=process.argv[4]||'edge'; assert(url.hostname==='127.0.0.1'&&url.protocol==='http:'&&url.port!=='8787'&&(tag==='edge'?Number(url.port)>=10000:/^879[0-9]$/.test(url.port)))
const base=url.origin,pub=JSON.parse(fs.readFileSync(path.join(qa,'publication.json'),'utf8'))
assert.equal(pub.accountId,'qa-subject-owner')
const out=path.join(qa,tag+'-common')
assert(/^(edge|wails)$/.test(tag));assert(!fs.existsSync(out),'fresh run output only')
fs.mkdirSync(out)
const authResp=await fetch(base+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-subject',password:'subject-only-QA-2027!'})});assert(authResp.ok);const auth=await authResp.json();assert.equal(auth.accountId,'qa-subject-owner')
for(const pr of pub.reports){const response=await fetch(base+'/v1/client/papers/'+pr.paperGid,{headers:{Authorization:'Bearer '+auth.accessToken}});assert(response.ok);const current=await response.json();assert.equal(current.contentHash,pr.contentHash,'same published paper '+pr.profile);assert.equal(current.questions.length,pr.verified.length)}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function wait(get,label,ms=45000){let end=Date.now()+ms,last;while(Date.now()<end){try{const v=await get();if(v)return v}catch(e){last=e}await sleep(200)}throw Error(label+(last?' '+last.message:''))}
const prof=path.join(out,'edge-profile')
let edge,ws,evaluate,screenshot
const results=[],errors=[],network=[],screens=[]
try{
 let port
 if(tag==='edge'){
  fs.mkdirSync(prof);
  edge=spawn(process.env.EDGE_BINARY||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--window-size=1440,900','--no-first-run','--disable-background-networking','--disable-extensions','--disable-sync','--remote-debugging-port=0','--user-data-dir='+prof,'about:blank'],{windowsHide:true,stdio:'ignore'})
  const pf=path.join(prof,'DevToolsActivePort');await wait(()=>fs.existsSync(pf),'Edge debug port');port=Number(fs.readFileSync(pf,'utf8').split(/\r?\n/)[0])
 } else {port=Number(process.argv[5]);assert(port>10000)}
 const tab=await wait(async()=>{const a=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();return a.find(x=>x.type==='page'&&(tag==='edge'||x.url.startsWith(base+'/client/')))},tag+' page')
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});const pending=new Map();let id=0
 function c(method,params={}){return new Promise((resolve,reject)=>{let n=++id;const timer=setTimeout(()=>{pending.delete(n);reject(Error('CDP timeout '+method))},18000);pending.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}))})}
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);else if(m.method==='Network.requestWillBeSent')network.push(m.params.request.url);else if(m.method==='Page.javascriptDialogOpening')void c('Page.handleJavaScriptDialog',{accept:true})}
 const ev=async expression=>{const r=await c('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 evaluate=ev;const until=(expr,label)=>wait(()=>ev(expr),label)
 const shot=async name=>{if(tag==='wails')return;const f=path.join(out,name+'.png');const s=await c('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(f,Buffer.from(s.data,'base64'));screens.push(name)}
 screenshot=shot;const fill=(sel,val)=>ev(`(()=>{const x=document.querySelector(${JSON.stringify(sel)});if(!x)return false;x.focus();x.value=${JSON.stringify(val)};x.dispatchEvent(new Event('input',{bubbles:true}));x.blur();return true})()`)
 await c('Page.enable');await c('Runtime.enable');await c('Network.enable')
 if(tag==='edge') await c('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false})
 await c('Page.navigate',{url:base+'/client/?view=library&tab=papers'})
 // Login through actual portal (local desktop may already have a valid loopback session).
 await until('!!document.querySelector(".login-card,.learning-app")','login or client')
 if(await ev('!!document.querySelector(".login-card")')){
  assert(await fill('input[autocomplete=username]','qa-subject'));assert(await fill('input[type=password]','subject-only-QA-2027!'))
  assert(await ev('(()=>{const b=document.querySelector(".login-card button");if(!b)return false;b.click();return true})()'))
 }
 await until('!!document.querySelector(".learning-app")','logged-in client')
 const session=await ev('JSON.parse(localStorage.getItem("qbank-server-session")||"null")');assert.equal(session?.accountId,'qa-subject-owner')
 for(const pr of pub.reports){
  // A fresh navigation to actual library reduces stale local route state between papers.
  await c('Page.navigate',{url:base+'/client/?view=library&tab=papers'})
  const group=fixture.filter(s=>s.profile===pr.profile)
  const label={SHENLUN:'申论',CHINESE:'语文',MATH:'数学',ENGLISH:'英语'}[pr.profile]
  const card=`Array.from(document.querySelectorAll(".ll-paper-card")).find(x=>x.textContent.includes("25题专项 · "+${JSON.stringify(label)}))`
  await until('!!('+card+')','published '+label+' card')
  assert(await ev(`(()=>{const card=${card};const b=card?.querySelector('button[aria-label="模拟考试"]');if(!b||b.disabled)return false;b.click();return true})()`))
  await until('!!document.querySelector(".learning-exam")','actual exam '+label)
  // All controls are accessed via the actual application DOM, never imported state or mocked transport.
  const answerRows=[]
  for(const q of group){
   const sel=`Array.from(document.querySelectorAll(".le-question")).find(a=>a.querySelector(".le-stem")?.textContent.includes(${JSON.stringify('【'+q.id+'】')}))`
   // Material-run mode mounts only the current material group. Use the actual answer card for every ID.
   const n=group.indexOf(q)+1;
   assert(await ev('(()=>{const b=document.querySelector(".le-dock-open");if(!b||b.disabled)return false;b.click();return true})()'),'open actual answer card '+q.id)
   await until('!!document.querySelector(".le-sheet-grid")','answer card '+q.id)
   assert(await ev(`(()=>{const b=Array.from(document.querySelectorAll(".le-sheet-grid .le-cell")).find(x=>x.getAttribute("aria-label")?.startsWith(${JSON.stringify('第 '+n+' 题，')}));if(!b||b.disabled)return false;b.click();return true})()`),'jump actual question '+q.id)
   await until('!!('+sel+')','question '+q.id)
   await wait(()=>ev(`(()=>{const a=${sel};return !!a&&!!a.querySelector("textarea:not([disabled]),input:not([disabled]),.le-option:not([disabled]),.le-match button:not([disabled]),.seven-gap-control button:not([disabled]),.order-answer-control button:not([disabled])")})()`),"enabled answer control "+q.id);const entered=await ev(`(()=>{const a=${sel};if(!a)return false;a.scrollIntoView({block:'center'});const s=${JSON.stringify(q)};const put=(el,v)=>{if(!el||el.disabled)return false;el.focus();el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));el.blur();return true};
    if(s.type==='subjective')return put(a.querySelector('textarea:not(.le-scratch-input)'),s.user);
    if(s.type==='fill'){const fields=Array.from(a.querySelectorAll('.le-blank input'));const vals=s.structuredAnswer||[s.user];return fields.length===vals.length&&fields.every((x,i)=>put(x,vals[i]))}
    if(s.type==='single'){const b=Array.from(a.querySelectorAll('.le-option')).find(x=>x.querySelector('.le-option-key')?.textContent.trim()===s.user);if(!b||b.disabled)return false;b.click();return b.getAttribute('aria-checked')==='true'||true}
    if(s.type==='match'&&s.id==='B10')return !!a.querySelector('.seven-gap-control');
    if(s.type==='match'){const cols=a.querySelectorAll('.le-match-col');if(cols.length!==2)return false;for(const [l,r] of Object.entries(s.structuredAnswer)){const i=s.responseSpec.lefts.findIndex(x=>x.id===l),j=s.responseSpec.rights.findIndex(x=>x.id===r);const lb=cols[0].querySelectorAll('button')[i],rb=cols[1].querySelectorAll('button')[j];if(!lb||!rb||lb.disabled||rb.disabled)return false;lb.click();rb.click()}return true}
    if(s.type==='order')return !!a.querySelector('.order-empty')&&a.querySelectorAll('.order-available-button').length===s.responseSpec.fragments.length
    return false})()`)
   assert(entered,'real control '+q.id)
   if(q.id==='B10')for(const [left,right] of Object.entries(q.structuredAnswer)){const i=q.responseSpec.lefts.findIndex(x=>x.id===left);assert(await ev('(()=>{const a='+sel+';const b=a.querySelectorAll(".gap-nav button")['+i+'];if(!b||b.disabled)return false;b.click();return true})()'));await sleep(100);assert(await ev('(()=>{const a='+sel+';const b=Array.from(a.querySelectorAll(".gap-actions button")).find(x=>x.getAttribute("aria-label")==='+JSON.stringify('选择 '+right)+');if(!b||b.disabled)return false;b.click();return true})()'));await sleep(100)}
   if(q.type==='order')for(const id of q.structuredAnswer){const label=q.responseSpec.fragments.find(x=>x.id===id).text;assert(await ev('(()=>{const a='+sel+';const b=Array.from(a.querySelectorAll(".order-available-button")).find(x=>x.textContent.includes('+JSON.stringify(label)+'));if(!b||b.disabled)return false;b.click();return true})()'),'explicit add '+id);await sleep(150)}
   await sleep(250)
   assert(await ev(`(()=>{const a=${sel};return !!a&&a.scrollWidth<=a.clientWidth+1&&!a.querySelector('.le-solution')})()`),'exam no row overflow and no solution '+q.id)
   await shot(q.id+'-answer')
   answerRows.push(q.id)

  }
  const cardState=await ev('document.querySelector(".le-dock-open")?.getAttribute("aria-label")||document.querySelector(".le-pager")?.innerText')
  assert(new RegExp('已答 '+group.length+'( 题|$)').test(cardState),'actual answered count '+cardState)
  assert(await ev('(()=>{const b=document.querySelector(".le-submit")||Array.from(document.querySelectorAll("button")).find(x=>x.textContent.trim()==="交卷");if(!b||b.disabled)return false;b.click();return true})()'))
  await until('new URL(location.href).searchParams.get("view")==="report"','actual result route '+label)
  const record=await ev('new URL(location.href).searchParams.get("record")');assert(record)
  const rr=await fetch(base+'/v1/client/records/'+encodeURIComponent(record),{headers:{Authorization:'Bearer '+auth.accessToken}});assert(rr.ok);const data=await rr.json()
  const answers=data.answers||data.record?.answers;assert.equal(answers?.length,group.length,'record count '+label)
  const checked=group.map(q=>{const row=answers.find(a=>a.questionGid==='subject-'+q.id||a.gid==='subject-'+q.id);assert(row,'missing actual answer '+q.id);assert((row.userAnswer||row.answerStateJson||'').length>0,'answer missing '+q.id);assert.equal(Boolean(row.pendingReview),q.type==='subjective','pending review '+q.id);if(q.type!=='subjective')assert.equal(Boolean(row.correct),true,'objective grade '+q.id+JSON.stringify({answer:row.userAnswer,earned:row.earned,full:row.full}));return {id:q.id,questionGid:row.questionGid||row.gid,answer:row.userAnswer,earned:row.earned,pendingReview:row.pendingReview,correct:row.correct}})
  // Record the actual server result separately before the review pass. Use next in the real
  // report instead of 25 full reloads (which can exceed the application's auth/read limit).
  const reviewRows=[];results.push({profile:pr.profile,record,answerRows,checked,reviewRows});
  fs.writeFileSync(path.join(out,'results.partial.json'),JSON.stringify({results,errors,screens},null,2))
  for(let i=0;i<group.length;i++){
   const q=group[i]; const no=i+1;
   await until('!!document.querySelector(".lr-grid-toggle")','report answer card');
   assert(await ev('(()=>{const b=document.querySelector(".lr-grid-toggle");if(!b)return false;if(b.getAttribute("aria-expanded")!=="true")b.click();return true})()'),'open real report card '+q.id)
   await until('!!document.querySelector("#lr-question-grid:not([hidden])")','report grid visible');
   assert(await ev(`(()=>{const b=Array.from(document.querySelectorAll("#lr-question-grid button:not([hidden])")).find(x=>x.getAttribute("aria-label")?.startsWith(${JSON.stringify('第 '+no+' 题，')}));if(!b)return false;b.click();return true})()`),'select exact real report entry '+q.id)
   const reviewRow=`Array.from(document.querySelectorAll("article.lr-question")).find(a=>a.textContent.includes(${JSON.stringify('【'+q.id+'】')}))`
   await until(`!!(${reviewRow})&&(${reviewRow}).getAttribute("aria-current")==="step"&&!!(${reviewRow}).querySelector(".lr-comparison")`,'real current review '+q.id)
   assert(await ev(`(()=>{const a=${reviewRow};a.scrollIntoView({block:'start'});return !!a.querySelector('.lr-comparison')})()`),'review exact row '+q.id)
   await sleep(180)
   await shot(q.id+'-review');reviewRows.push(q.id)
  }
  fs.writeFileSync(path.join(out,'results.partial.json'),JSON.stringify({results,errors,screens},null,2))
 }
 assert.equal(results.flatMap(x=>x.checked).length,25);assert.equal(results.flatMap(x=>x.reviewRows).length,25);assert.deepEqual(errors,[])
 const external=network.filter(u=>/^https?:/.test(u)&&!u.startsWith(base));assert.equal(external.length,0)
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({engine:await ev('navigator.userAgent'),results,errors,screens,external:0},null,2))
 console.log('REAL_'+tag.toUpperCase()+'_COMMON_25_PASS')
} catch(e){let page=null;try{page=await evaluate?.(`({url:location.href,title:document.title,text:document.body.innerText.slice(0,5000),controls:Array.from(document.querySelectorAll(".le-question textarea,.le-question input,.le-question button")).slice(0,40).map(x=>({tag:x.tagName,class:x.className,label:x.getAttribute("aria-label"),disabled:x.disabled,text:x.textContent.slice(0,60)}))})`);await screenshot?.("failure")}catch{};fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({message:e.message,completed:results,errors,screens,page},null,2));throw e}
finally{ws?.close();if(edge&&edge.exitCode===null)edge.kill()}
