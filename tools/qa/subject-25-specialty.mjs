import {spawn} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..')
const fixture=JSON.parse(fs.readFileSync(path.join(root,'tools/qa/fenbi-subject-samples.json'),'utf8')).samples
const qa=path.resolve(process.argv[2]||''), url=new URL(process.argv[3]||'http://invalid'),base=url.origin
assert(path.dirname(qa).toLowerCase()===path.resolve(tmpdir()).toLowerCase()&&path.basename(qa).startsWith('FenbiSubject25QA-')&&fs.existsSync(path.join(qa,'publication.json')))
assert(url.protocol==='http:'&&url.hostname==='127.0.0.1'&&Number(url.port)>=10000&&url.port!=='8787')
const runTag=process.argv[4]||'edge-specialties';assert(/^edge-specialties(?:-[a-z0-9]+)?$/.test(runTag));const out=path.join(qa,runTag);assert(!fs.existsSync(out));fs.mkdirSync(out)
const authResponse=await fetch(base+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-subject',password:'subject-only-QA-2027!'})})
assert(authResponse.ok);const auth=await authResponse.json();assert.equal(auth.accountId,'qa-subject-owner')
const req=async suffix=>{const response=await fetch(base+suffix,{headers:{Authorization:'Bearer '+auth.accessToken}});assert(response.ok,suffix+' '+response.status);return response.json()}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const wait=async(fn,label,timeout=40000)=>{let last,end=Date.now()+timeout;while(Date.now()<end){try{const v=await fn();if(v)return v}catch(e){last=e}await sleep(200)}throw Error(label+(last?' '+last.message:''))}
const profile=path.join(out,'edge-profile');fs.mkdirSync(profile)
const proc=spawn(process.env.EDGE_BINARY||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--no-first-run','--disable-background-networking','--disable-extensions','--disable-sync','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
let ws,ev,cdp,shot
const errors=[],network=[],result={essay:[],math:[],photos:[],screens:[]}
try{
 const fp=path.join(profile,'DevToolsActivePort');await wait(()=>fs.existsSync(fp),'debug');const port=Number(fs.readFileSync(fp,'utf8').split(/\r?\n/)[0]);const tab=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page');ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j})
 let n=0;const pending=new Map()
 cdp=(method,params={})=>new Promise((resolve,reject)=>{const i=++n;const timer=setTimeout(()=>{pending.delete(i);reject(Error('CDP time '+method))},15000);pending.set(i,{resolve,reject,timer});ws.send(JSON.stringify({id:i,method,params}))})
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);else if(m.method==='Network.requestWillBeSent')network.push(m.params.request.url)}
 ev=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 const until=(expr,label)=>wait(()=>ev(expr),label)
 const btn=async(label,within='document')=>{await until(`Array.from(${within}.querySelectorAll("button")).some(b=>!b.disabled&&b.textContent.trim()===${JSON.stringify(label)})`,label);assert(await ev(`(()=>{const b=Array.from(${within}.querySelectorAll("button")).find(b=>!b.disabled&&b.textContent.trim()===${JSON.stringify(label)});if(!b)return false;b.click();return true})()`))}
 const fill=async(sel,val)=>{await until(`!!document.querySelector(${JSON.stringify(sel)} + ":not([disabled])")`,sel);assert(await ev(`(()=>{const x=document.querySelector(${JSON.stringify(sel)});x.focus();x.value=${JSON.stringify(val)};x.dispatchEvent(new Event("input",{bubbles:true}));x.blur();return true})()`))}
 const select=async(sel,value)=>assert(await ev(`(()=>{const x=document.querySelector(${JSON.stringify(sel)});if(!x)return false;x.value=${JSON.stringify(value)};x.dispatchEvent(new Event("change",{bubbles:true}));return true})()`))
 shot=async name=>{const r=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(r.data,'base64'));result.screens.push(name)}
 await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Network.enable');await cdp('DOM.enable')
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false})
 await cdp('Page.navigate',{url:base+'/client/?view=essay&paper=subject-qa-shenlun'})
 await until('!!document.querySelector(".login-card,.learning-app")','login')
 if(await ev('!!document.querySelector(".login-card")')){await fill('input[autocomplete=username]','qa-subject');await fill('input[type=password]','subject-only-QA-2027!');await btn('登录')}
 await until('!!document.querySelector("select[aria-label=申论试卷]")','published essay catalog')
 await select('select[aria-label=申论试卷]','subject-qa-shenlun')
 assert(await ev(`(()=>{const s=Array.from(document.querySelectorAll("select")).find(x=>Array.from(x.options).some(o=>o.value==="practice"));s.value="practice";s.dispatchEvent(new Event("change",{bubbles:true}));return true})()`))
 await until('document.querySelectorAll(".essay-attempt-preview input[type=checkbox]").length===6','six essay practice questions')
 await ev('document.querySelectorAll(".essay-attempt-preview input[type=checkbox]").forEach(x=>{if(!x.checked)x.click()})')
 await btn('开始训练')
 await until('!!document.querySelector(".essay-stem")','essay practice loaded')
 const essayRecord=await ev('new URL(location.href).searchParams.get("record")');assert(essayRecord)
 const essayRows=fixture.filter(s=>s.profile==='SHENLUN')
 for(let i=0;i<essayRows.length;i++){
  let q=essayRows[i];await btn(String(i+1),'document.querySelector(".essay-question-nav")')
  await until(`document.querySelector(".essay-stem")?.textContent.includes(${JSON.stringify('【'+q.id+'】')})`,q.id+' essay question')
  const mode=await ev('document.querySelector(".essay-attempt-grid")?.className')
  assert(mode.includes(q.responseSpec.taskKind==='essay'?'essay-layout-answer':'essay-layout-split'),q.id+' mobile initial '+mode)
  if(q.id==='B02')assert(await ev('document.querySelector(".essay-format-hint")?.textContent.includes("通知标题、正文、落款、日期")'))
  await fill('textarea[aria-label="文字作答"]',q.user)
  if(q.id==='A01'){
   await btn('只看材料','document.querySelector(".essay-layout-actions")')
   await btn('专注作答','document.querySelector(".essay-layout-actions")')
   assert.equal(await ev('document.querySelector("textarea[aria-label=文字作答]").value'),q.user)
   await btn('材料与作答','document.querySelector(".essay-layout-actions")')
  }
  await btn('保存文字')
  await until('Array.from(document.querySelectorAll("button")).some(b=>b.textContent.trim()==="保存文字"&&b.disabled)','essay receipt '+q.id)
  const d=await wait(async()=>{const snap=await req('/v1/client/essay-attempts/'+essayRecord+'/drafts');const row=snap.drafts.find(x=>x.questionGid==='subject-'+q.id);return row&&row.text===q.user&&row.revision>0?row:null},q.id+' exact draft receipt')
  await shot(q.id+'-essay');result.essay.push({id:q.id,mode,draftRevision:d.revision})
 }
 await btn('交卷并冻结')
 await until('document.body.innerText.includes("已交卷")','essay frozen')
 const es=await req('/v1/client/essay-attempts/'+essayRecord+'/drafts');assert(es.attempt.submitted);assert.equal(es.attempt.answers.length,6)
 assert(es.attempt.answers.every(x=>x.pendingReview));await shot('essay-frozen');result.essayRecord=essayRecord
 fs.writeFileSync(path.join(out,'results.partial.json'),JSON.stringify(result,null,2))
 await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false})
 await cdp('Page.navigate',{url:base+'/client/?view=library&tab=papers'})
 await btn('数学限时');await btn('开始限时作答')
 await until('!!document.querySelector(".math-formula-actions")','math workspace')
 const mathRows=fixture.filter(s=>s.profile==='MATH')
 const mathCatalog=await req('/v1/client/math-attempts/catalog');const mathRecord=mathCatalog.attempts[0].recordGid;assert(mathRecord)
 const p1=path.join(out,'synthetic-page-1.png'),p2=path.join(out,'synthetic-page-2.png')
 for(const [p,id] of [[p1,'A09'],[p2,'B07']]){const data=fixture.find(s=>s.id===id).material.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)[1];fs.writeFileSync(p,Buffer.from(data,'base64'))}
 const upload=async files=>{
  await btn('读取原稿清单','document.querySelector(".essay-private-pages")')
  const desired=files.length;await fill('.essay-private-pages input[type=number]:nth-of-type(1)',String(desired)).catch(async()=>{assert(await ev(`(()=>{const x=document.querySelectorAll(".essay-private-pages input[type=number]")[0];x.value=${desired};x.dispatchEvent(new Event("input",{bubbles:true}));return true})()`))})
  for(let i=0;i<files.length;i++){
   await until('!!document.querySelector("input[aria-label=上传原稿图片]:not([disabled])")','upload available')
   const doc=await cdp('DOM.getDocument')
   const {nodeId}=await cdp('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'input[aria-label="上传原稿图片"]'})
   assert(nodeId);await cdp('DOM.setFileInputFiles',{nodeId,files:[files[i]]})
   await until(`document.querySelector(".essay-private-pages")?.innerText.includes("有效 ${i+1}/${desired} 页")`,'original receipt '+(i+1))
  }
 }
 for(let i=0;i<mathRows.length;i++){
  const q=mathRows[i];await btn(String(i+1),'document.querySelector(".essay-question-nav")')
  await until(`document.body.innerText.includes(${JSON.stringify('【'+q.id+'】')})`,'math '+q.id)
  await fill(q.type==='subjective'?'textarea[aria-label="正式数学步骤文字与公式"]':'input[aria-label="数学数值答案"]',q.user)
  if(q.type==='subjective'&&q.user.includes('$'))assert(await ev('!!document.querySelector(".math-formula-preview .katex")'),q.id+' actual rendered formula')
  await btn('发送正式答案')
  await until('document.body.innerText.includes("中心已收到文字")','math explicit receipt '+q.id)
  if(q.photoPages){await upload(q.photoPages===2?[p1,p2]:[p1]);result.photos.push({id:q.id,pages:q.photoPages})}
  const detail=await req('/v1/client/math-attempts/'+mathRecord)
  const row=detail.questions.find(a=>a.questionGid==='subject-'+q.id);assert(row&&row.text===q.user&&row.receivedAt<detail.deadlineAt);if(q.photoPages)assert.equal(row.pages.pages.length,q.photoPages)
  await shot(q.id+'-math');result.math.push({id:q.id,revision:row.revision,receivedAt:row.receivedAt,pages:q.photoPages||0})
 }
 await btn('交卷冻结');await until('document.body.innerText.includes("已交卷")','math frozen')
 const ms=await req('/v1/client/math-attempts/'+mathRecord);assert(ms.submittedAt>0&&!ms.canReceive);assert.equal(ms.questions.length,6);for(const q of ms.questions){assert(q.result);if(q.type==='subjective')assert(q.result.pendingReview);else assert(q.result.correct)}
 await shot('math-frozen');result.mathRecord=mathRecord
 assert.deepEqual(errors,[]);const external=network.filter(u=>/^https?:/.test(u)&&!u.startsWith(base));assert.deepEqual(external,[]);result.errors=errors;result.externalRequests=external.length
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(result,null,2));console.log('REAL_ESSAY_MATH_12_SPECIALTY_PASS')
}catch(e){let page=null;try{page=await ev?.('({url:location.href,text:document.body.innerText.slice(0,5500)})');await shot?.('failure')}catch{};fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({message:e.message,result,errors,page},null,2));throw e}
finally{ws?.close();if(proc.exitCode===null)proc.kill()}
