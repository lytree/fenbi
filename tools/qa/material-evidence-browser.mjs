import { spawn } from 'node:child_process'
import { mkdtempSync,existsSync,readFileSync,writeFileSync,mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join,resolve } from 'node:path'
import { fileURLToPath,pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const repo=resolve(fileURLToPath(new URL('../../',import.meta.url))),root=join(repo,'frontend')
const out=mkdtempSync(join(tmpdir(),'fenbi-material-evidence-')),fixture=join(root,'tmp','material-evidence-qa')
mkdirSync(fixture,{recursive:true})
writeFileSync(join(fixture,'index.html'),'<!doctype html><html lang="zh"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><script type="module" src="./fixture.tsx"></script></html>')
writeFileSync(join(fixture,'fixture.tsx'),String.raw`
import {createApp,h,reactive,ref,nextTick} from 'vue'
import {blankQuestion,stopDraftAutoSave} from '../../src/store'
import MaterialEvidenceEditor from '../../src/components/editor/MaterialEvidenceEditor'
import MaterialEvidenceReview from '../../src/components/learning/MaterialEvidenceReview'
import LearningExam from '../../src/components/learning/LearningExam'
import LearningReport from '../../src/components/learning/LearningReport'
import {learningApi} from '../../src/features/learning/learning-api'
import {startExam,closeExam,setAutoNext} from '../../src/features/exam/exam'
import {markClientEnd} from '../../src/shared/core/platform'
import {buildEvidence} from '../../src/shared/domain/materialEvidence'
import '../../src/styles.scss'
import '../../src/features/learning/learning.scss'
import '../../src/features/learning/learning-redesign.scss'
const p=new URLSearchParams(location.search)
document.documentElement.dataset.theme=p.get('dark')==='1'?'dark':'light'
document.documentElement.dataset.ui='learner'
markClientEnd()
const material='首段：同一句。\n'+Array.from({length:30},(_,i)=>'材料段落'+(i+1)+'。其余内容用于检查原文滚动。').join('\n')+'\n结尾段：同一句。'
const start=material.lastIndexOf('同一句。'),anchor=buildEvidence(material,start,start+4)
const q=reactive(Object.assign(blankQuestion('subjective'),{_uid:1,id:1,stem:'阅读材料，简述依据。',material,subject:'语文',score:5,gradingSpec:{mode:'manual',unknown:'preserve',materialEvidence:anchor}}))
window.fetch=async()=>new Response(JSON.stringify({ok:true,changes:[],cursor:'0',note:'',records:[],events:[],favoriteGids:[],masteredGids:[]}),{headers:{'content-type':'application/json'}})
if(p.get('mode')==='exam'){
 closeExam(false);setAutoNext(false);startExam([q],'语文专项',{preset:'paper_exam'})
 createApp(LearningExam,{onExit:()=>{},onSubmitted:()=>{}}).mount('#app')
}else if(p.get('mode')==='report'){
 const a={gid:'q1',position:0,no:1,type:'subjective',subject:'语文',stem:q.stem,material:p.get('stale')==='1'?material+'改':material,options:[],answer:'参考答案',analysis:'解析',knowledge:'',note:'',userAnswer:'本人作答',correct:false,partial:false,pending:false,pendingReview:true,reviewStatus:'pending',earned:0,full:5,rev:1,gradingSource:'server_auto',gradingVersion:'v1',gradedAt:1,comment:'',rubric:[],hasSnapshot:p.get('snapshot')!=='0',snapshotFingerprint:'synthetic',gradingJson:q.gradingSpec}
 ;(learningApi as any).record=async()=>({gid:'qa-record',clientSessionId:'qa-session',paperGid:'qa-paper',paperName:'合成卷',name:'合成卷',mode:'exam',status:'submitted',scope:'paper',gradingStatus:'pending_review',gradingSource:'server_auto',gradingVersion:'v1',gradedAt:1,startedAt:1,submittedAt:2,durationSec:60,score:0,fullScore:5,correctRate:0,rev:1,updatedAt:1,contentFingerprint:'',answers:[a]})
 createApp(LearningReport,{initialGid:'qa-record',initialPosition:0,onBack:()=>{},onPractice:()=>{}}).mount('#app')
}else{
 createApp({render:()=>h('main',{style:{maxWidth:'720px',margin:'auto',padding:'8px'}},[h(MaterialEvidenceEditor,{question:q})])}).mount('#app')
}
await nextTick();stopDraftAutoSave();(window as any).qa={q,material,start,anchor}
`)
const {createServer}=await import(pathToFileURL(join(root,'node_modules/vite/dist/node/index.js')).href)
const vite=await createServer({root,logLevel:'error',server:{host:'127.0.0.1',port:0,hmr:false}})
await vite.listen()
const origin=vite.resolvedUrls.local[0].replace(/\/$/,'').replace(/\/web$/,'')
const profile=join(out,'browser'),browser=process.env.FENBI_QA_CHROME||join(process.env.LOCALAPPDATA,'ms-playwright','chromium-1255','chrome-win64','chrome.exe')
assert(existsSync(browser),browser)
const proc=spawn(browser,['--headless=new','--disable-background-networking','--disable-sync','--disable-extensions','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
let socket
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const wait=async f=>{for(let i=0;i<200;i++){const r=await Promise.resolve().then(f).catch(()=>null);if(r)return r;await sleep(150)}throw Error('timeout')}
try{
 const port=await wait(()=>readFileSync(join(profile,'DevToolsActivePort'),'utf8').split(/\r?\n/)[0])
 const page=await wait(async()=> (await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page'))
 socket=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{socket.addEventListener('open',r,{once:true});socket.addEventListener('error',j,{once:true})})
 let n=0;const pending=new Map(),errors=[],network=[]
 socket.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const [r,j]=pending.get(m.id)||[];pending.delete(m.id);if(m.error)j?.(Error(m.error.message));else r?.(m.result)}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);else if(m.method==='Network.requestWillBeSent')network.push(m.params.request.url)})
 const c=(method,params={})=>new Promise((r,j)=>{const id=++n;pending.set(id,[r,j]);socket.send(JSON.stringify({id,method,params}))})
 const ev=async expression=>{const r=await c('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 const until=expr=>wait(()=>ev(expr)),click=t=>ev('Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()==='+JSON.stringify(t)+').click()')
 const stats=[]
 await c('Page.enable');await c('Runtime.enable');await c('Network.enable')
 for(const width of [390,1440])for(const dark of [0,1]){
  const base=origin+'/web/tmp/material-evidence-qa/?dark='+dark
  const navigate=async mode=>{await c('Page.navigate',{url:base+'&mode='+mode});await until('!!window.qa')}
  await c('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:false})
  await navigate('editor');await until('!!document.querySelector(".material-evidence-editor")')
  await ev('window.qa.q.material+="变"');await until('document.body.innerText.includes("失效")');await click('解除此处依据（待补）');await until('window.qa.q.gradingSpec.materialEvidence.refs[0].state==="pending"')
  assert.equal(await ev('window.qa.q.gradingSpec.unknown'),'preserve');await click('补录此处依据');await until('!!document.querySelector("textarea")')
  await ev('const t=document.querySelector("textarea"); t.setSelectionRange(window.qa.start,window.qa.start+4)');await click('保存选中依据')
  await until('window.qa.q.gradingSpec.materialEvidence.refs[0].state==="linked"')
  assert.equal(await ev('window.qa.q.gradingSpec.materialEvidence.refs[0].start'),await ev('window.qa.start'))
  assert(await ev('document.documentElement.scrollWidth<=innerWidth+1'))
  await navigate('exam');await until('!!document.querySelector(".le-stem, .le-question, .le-writing-limits")')
  assert.equal(await ev('!!document.querySelector(".material-evidence-review")'),false)
  await navigate('report');await until('!!document.querySelector(".material-evidence-review")');await click('定位材料原文')
  await until('!!document.querySelector("dialog.material-evidence-dialog[open]")')
  assert.equal(await ev('document.querySelector("mark").textContent'),'同一句。')
  assert(await ev('document.querySelector("mark").offsetTop>100'))
  assert(await ev('document.documentElement.scrollWidth<=innerWidth+1'))
  const shot=await c('Page.captureScreenshot',{format:'png'});writeFileSync(join(out,width+'-'+dark+'.png'),Buffer.from(shot.data,'base64'))
  await navigate('report&stale=1');await until('!!document.querySelector(".lr-stem")');assert.equal(await ev('!!document.querySelector(".material-evidence-review")'),false)
  await navigate('report&snapshot=0');await until('!!document.querySelector(".lr-snapshot-warning")');assert.equal(await ev('!!document.querySelector(".material-evidence-review")'),false)
  stats.push({width,dark,editor:'mark-stale-unlink-relink',exam:'hidden',snapshot:'exact',stale:'hidden',legacy:'hidden'})
 }
 assert.deepEqual(errors,[]);assert(network.every(url=>url.startsWith(origin)||url.startsWith('data:')||url.startsWith('blob:')))
 writeFileSync(join(out,'results.json'),JSON.stringify({stats,errors,externalRequests:0},null,2))
 console.log(JSON.stringify({out,stats,errors}))
}finally{socket?.close();proc.kill();await vite.close()}
