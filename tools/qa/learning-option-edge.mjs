import { spawn } from 'node:child_process'
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const repo=resolve(fileURLToPath(new URL('../../',import.meta.url))), root=join(repo,'frontend')
const fixture=join(root,'tmp','option-palette-qa');mkdirSync(fixture,{recursive:true})
writeFileSync(join(fixture,'index.html'),'<!doctype html><html lang="zh"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><script type="module" src="./fixture.tsx"></script></html>')
writeFileSync(join(fixture,'fixture.tsx'),"import { createApp, nextTick } from 'vue'\nimport LearningExam from '../../src/components/learning/LearningExam'\nimport LearningReport from '../../src/components/learning/LearningReport'\nimport { learningApi } from '../../src/features/learning/learning-api'\nimport { closeExam,startExam,setAutoNext } from '../../src/features/exam/exam'\nimport { blankQuestion,stopDraftAutoSave } from '../../src/store'\nimport { markClientEnd } from '../../src/shared/core/platform'\nimport '../../src/styles.scss'\nimport '../../src/features/learning/learning.scss'\nimport '../../src/features/learning/learning-redesign.scss'\nconst p=new URLSearchParams(location.search)\ndocument.documentElement.dataset.ui='learner'\ndocument.documentElement.dataset.theme=p.get('dark')==='1'?'dark':'light'\nmarkClientEnd()\nconst requests:string[]=[]\nwindow.fetch=async(input,init)=>{\n requests.push((init?.method??'GET')+' '+String(input))\n return new Response(JSON.stringify({ok:true,changes:[],cursor:'0',note:'',records:[],events:[],favoriteGids:[],masteredGids:[]}),{headers:{'content-type':'application/json'}})\n}\nconst options=[{key:'A',text:'甲'},{key:'B',text:'乙 正常选项正文'},{key:'C',text:'丙'},{key:'D',text:'丁'}]\nconst q=blankQuestion('single');Object.assign(q,{_uid:1,id:1,stem:'合成单选题',material:'合成材料',answer:'B',options,serverGid:'q1'})\nconst q2=blankQuestion('multi');Object.assign(q2,{_uid:2,id:2,stem:'合成多选题',material:'合成材料',answer:'A,C',options,serverGid:'q2'})\nif(p.get('mode')==='review'){\n const a={gid:'q1',position:0,no:1,type:'single',subject:'合成',stem:'合成解析题',material:'合成材料',options,answer:'B',analysis:'合成解析',knowledge:'',note:'',userAnswer:'A',correct:false,partial:false,pending:false,pendingReview:false,reviewStatus:'graded',earned:0,full:1,rev:1,gradingSource:'server_auto',gradingVersion:'v1',gradedAt:1,comment:'',rubric:[],hasSnapshot:true,snapshotFingerprint:''}\n ;(learningApi as any).record=async()=>({gid:'qa-record',clientSessionId:'qa-session',paperGid:'qa-paper',paperName:'合成卷',name:'合成成绩',mode:'exam',status:'submitted',scope:'paper',gradingStatus:'complete',gradingSource:'server_auto',gradingVersion:'v1',gradedAt:1,startedAt:1,submittedAt:2,durationSec:60,score:0,fullScore:1,correctRate:0,rev:1,updatedAt:1,contentFingerprint:'',answers:[a]})\n createApp(LearningReport,{initialGid:'qa-record',initialPosition:0,onBack:()=>{},onPractice:()=>{}}).mount('#app')\n}else{\n closeExam(false);setAutoNext(false);startExam([q,q2],'合成练习',{preset:'paper_exam'})\n createApp(LearningExam,{onExit:()=>{},onSubmitted:()=>{}}).mount('#app')\n}\nawait nextTick();stopDraftAutoSave();(window as any).qa={requests}\n")
const vite=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5198','--strictPort'],{cwd:root,windowsHide:true,stdio:'ignore'})
const origin='http://127.0.0.1:5198'
const edge=process.env.EDGE_BINARY||'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const dir=mkdtempSync(join(tmpdir(),'FenbiOptionPalette-')),profile=join(dir,'profile')
const proc=spawn(edge,['--headless=new','--no-first-run','--disable-background-networking','--disable-extensions','--disable-sync','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
let socket
try {
 for(let i=0;i<100;i++){try{if((await fetch(origin+'/web/tmp/option-palette-qa/')).ok)break}catch{}await sleep(100)}
 const portFile=join(profile,'DevToolsActivePort')
 for(let i=0;i<100&&!existsSync(portFile);i++)await sleep(100)
 const port=Number(readFileSync(portFile,'utf8').split(/\r?\n/)[0])
 const tab=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page')
 socket=new WebSocket(tab.webSocketDebuggerUrl)
 await new Promise((r,j)=>{socket.onopen=r;socket.onerror=j})
 let id=0;const pending=new Map(),errors=[],network=[]
 socket.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id)}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);else if(m.method==='Network.requestWillBeSent')network.push(m.params.request.url)}
 const c=(method,params={})=>new Promise((r,j)=>{const key=++id;pending.set(key,m=>m.error?j(m.error):r(m.result));socket.send(JSON.stringify({id:key,method,params}))})
 const ev=async expression=>{const r=await c('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 await c('Page.enable');await c('Runtime.enable');await c('Network.enable')
 const ready=async sel=>{for(let i=0;i<120;i++){try{if(await ev('!!document.querySelector('+JSON.stringify(sel)+')'))return}catch{}await sleep(100)}throw Error('Not mounted '+sel)}
 const measure=(selector,badge,body)=>ev('Array.from(document.querySelectorAll('+JSON.stringify(selector)+')).slice(0,4).map(e=>{const b=e.querySelector('+JSON.stringify(badge)+'),s=getComputedStyle(e),k=getComputedStyle(b);return {row:s.backgroundColor,text:getComputedStyle(e.querySelector('+JSON.stringify(body)+')).color,fill:k.backgroundColor,fg:k.color,border:k.borderColor,width:b.getBoundingClientRect().width,height:e.getBoundingClientRect().height,after:getComputedStyle(e,"::after").content,cl:e.className,label:b.getAttribute("aria-label")}})')
 const blank='rgba(0, 0, 0, 0)'
 const stats=[]
 for(const dark of [false,true])for(const width of [1440,390]){
  await c('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false})
  await c('Storage.clearDataForOrigin',{origin,storageTypes:'all'});await c('Page.navigate',{url:origin+'/web/tmp/option-palette-qa/?mode=exam&dark='+Number(dark)})
  await ready('.le-option');await sleep(200)
  const before=await measure('.le-option','.le-option-key','.le-option-text')
  assert(before.every(x=>x.row===blank&&x.fill===blank&&x.width===34&&x.height>=44),JSON.stringify({width,dark,before}))
  await ev('document.querySelectorAll(".le-option")[1].click()');await sleep(200)
  const selected=await measure('.le-option','.le-option-key','.le-option-text')
  assert(selected[1].cl.includes('is-selected')&&selected[1].fill!==blank)
  assert(selected.every((x,i)=>x.row===before[i].row&&x.text===before[i].text&&x.after==='none'))
  assert(await ev('document.documentElement.scrollWidth<=innerWidth+1'))
  await c('Page.navigate',{url:origin+'/web/tmp/option-palette-qa/?mode=review&dark='+Number(dark)})
  await ready('.lr-revealed-options .pv-opt');await sleep(250)
  const review=await measure('.lr-revealed-options .pv-opt','.pv-key','.pv-text')
  assert.equal(review.length,4)
  assert(review.every(x=>x.row===blank&&x.text===review[0].text&&x.width===34&&x.after==='none'))
  assert.equal(review[0].fill,dark?'rgb(160, 62, 73)':'rgb(193, 62, 78)')
  assert.equal(review[1].fill,dark?'rgb(40, 110, 97)':'rgb(8, 123, 105)')
  assert(review[0].label.includes('错误答案')&&review[1].label.includes('正确答案'))
  assert(review.slice(2).every(x=>x.fill===blank))
  assert(await ev('document.documentElement.scrollWidth<=innerWidth+1'))
  stats.push({dark,width})
 }
 assert.deepEqual(errors,[])
 assert(network.every(x=>x.startsWith(origin)||x.startsWith('data:')||x.startsWith('blob:')))
 console.log(JSON.stringify({checks:stats.length*2,stats,errors:errors.length}))
} finally{socket?.close();proc.kill();vite.kill()}
