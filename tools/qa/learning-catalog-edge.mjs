import { spawn } from 'node:child_process'
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const repo=resolve(fileURLToPath(new URL('../../',import.meta.url))), root=join(repo,'frontend')
const fixture=join(root,'tmp','catalog-progress-qa');mkdirSync(fixture,{recursive:true})
writeFileSync(join(fixture,'index.html'),'<!doctype html><html lang="zh"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><script type="module" src="./fixture.tsx"></script></html>')
writeFileSync(join(fixture,'fixture.tsx'),`import { createApp,h,nextTick } from 'vue'
import LearningLibrary from '../../src/components/learning/LearningLibrary'
import { learningApi } from '../../src/features/learning/learning-api'
import { state } from '../../src/features/editor/paper-store'
import { markClientEnd } from '../../src/shared/core/platform'
import '../../src/styles.scss'
import '../../src/features/learning/learning.scss'
import '../../src/features/learning/learning-redesign.scss'
const p=new URLSearchParams(location.search)
document.documentElement.dataset.ui='learner'
document.documentElement.dataset.theme=p.get('dark')==='1'?'dark':'light'
markClientEnd()
const requests:string[]=[], resumes:string[]=[]
window.fetch=async(input,init)=>{
 requests.push((init?.method??'GET')+' '+String(input))
 return new Response(JSON.stringify({ok:true,records:[],events:[],changes:[],cursor:'0'}),{headers:{'content-type':'application/json'}})
}
const paper=(id:number,name:string,questionCount:number)=>({id,name,questionCount,missingAnswers:0,serverGid:'p'+id,subjectiveCount:0,sourceKind:'real'})
const set=(id:number,parentId:number,title:string,papers:any[],archived=false)=>({id,parentId,title,papers,archived,source:'synthetic',paperCount:papers.length,questionCount:papers.reduce((n,p)=>n+p.questionCount,0),missingAnswers:0,editable:false})
state.sets=[set(1,0,'综合能力训练',[paper(1,'行测练习卷',30)]),set(2,1,'判断推理',[paper(2,'图形推理练习',20)]),set(3,0,'资料分析',[paper(3,'资料分析练习卷',50)]),set(4,1,'归档套卷',[paper(4,'归档练习',100)],true)] as any
;(learningApi as any).records=async()=>[{gid:'r1',paperGid:'p1',name:'合成记录',status:'ongoing',answered:7,total:30,updatedAt:1}]
createApp({render:()=>h('main',{class:'learning-home-v2'},[h(LearningLibrary,{initialTab:'papers',onStart:()=>{},onOpenRecord:()=>{},onResumeRecord:(r:any)=>resumes.push(r.gid)})])}).mount('#app')
await nextTick();(window as any).qa={requests,resumes}
`)
const port=5199,origin='http://127.0.0.1:'+port
const vite=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port',String(port),'--strictPort'],{cwd:root,windowsHide:true,stdio:'ignore'})
const edge=process.env.EDGE_BINARY||'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const dir=mkdtempSync(join(tmpdir(),'FenbiCatalog-')),profile=join(dir,'profile')
const proc=spawn(edge,['--headless=new','--no-first-run','--disable-background-networking','--disable-extensions','--disable-sync','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
let socket
try {
 for(let i=0;i<100;i++){try{if((await fetch(origin+'/web/tmp/catalog-progress-qa/')).ok)break}catch{}await sleep(100)}
 const portFile=join(profile,'DevToolsActivePort')
 for(let i=0;i<100&&!existsSync(portFile);i++)await sleep(100)
 const debug=Number(readFileSync(portFile,'utf8').split(/\r?\n/)[0])
 const tab=(await(await fetch('http://127.0.0.1:'+debug+'/json/list')).json()).find(x=>x.type==='page')
 socket=new WebSocket(tab.webSocketDebuggerUrl)
 await new Promise((r,j)=>{socket.onopen=r;socket.onerror=j})
 let id=0;const pending=new Map(),errors=[],network=[]
 socket.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id)}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);else if(m.method==='Network.requestWillBeSent')network.push(m.params.request.url)}
 const c=(method,params={})=>new Promise((r,j)=>{const key=++id;pending.set(key,m=>m.error?j(m.error):r(m.result));socket.send(JSON.stringify({id:key,method,params}))})
 const ev=async expression=>{const r=await c('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 await c('Page.enable');await c('Runtime.enable');await c('Network.enable')
 const ready=async sel=>{for(let i=0;i<120;i++){try{if(await ev('!!document.querySelector('+JSON.stringify(sel)+')'))return}catch{}await sleep(100)}throw Error('Not mounted '+sel)}
 const results=[]
 for(const width of [390,1440])for(const dark of [0,1]){
  await c('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false})
  await c('Page.navigate',{url:origin+'/web/tmp/catalog-progress-qa/?dark='+dark});await sleep(300)
  await ready('#ll-set-1 .ll-catalog-progress[data-answered="7"][data-total="50"]')
  const layout=await ev(`(()=>{const r=document.querySelector('#ll-set-1'),child=document.querySelector('#ll-set-2'),paper=document.querySelector('.ll-paper-card'),g=document.querySelector('.ll-catalog-progress-arcs'),gRect=g.getBoundingClientRect(),title=r.querySelector('b').getBoundingClientRect();return {groups:document.querySelectorAll('.ll-bank-group').length,papers:document.querySelectorAll('.ll-paper-card').length,groupBg:getComputedStyle(r).backgroundColor,paperBg:getComputedStyle(paper).backgroundColor,panelBg:getComputedStyle(document.querySelector('.ll-catalog-tree')).backgroundColor,segments:r.querySelectorAll('.ll-catalog-track').length,progressUnder:gRect.y>=title.bottom,childIndent:child.querySelector('.ll-catalog-toggle').getBoundingClientRect().x>r.querySelector('.ll-catalog-toggle').getBoundingClientRect().x,scroll:document.documentElement.scrollWidth,viewport:window.innerWidth}})()`)
  assert.equal(layout.groups,3);assert.equal(layout.papers,3);assert.equal(layout.groupBg,'rgba(0, 0, 0, 0)');assert.equal(layout.paperBg,'rgba(0, 0, 0, 0)');assert.equal(layout.segments,5);assert(await ev('document.querySelector("#ll-set-1 .ll-catalog-progress").textContent.includes("最近作答汇总 7/50")'));assert(layout.progressUnder&&layout.childIndent);assert(layout.scroll<=layout.viewport+1)
  assert(await ev('!!document.querySelector(".ll-paper-actions button[aria-label=\\"继续作答\\"]")'))
  assert(await ev('!!document.querySelector(".ll-paper-actions button[aria-label=\\"模拟考试\\"]")'))
  await ev('document.querySelector(".ll-paper-actions button[aria-label=\\"继续作答\\"]").click()')
  await sleep(100);assert.deepEqual(await ev('qa.resumes'),['r1'])
  await ev('document.querySelector("#ll-set-1").click()');await sleep(60)
  assert.equal(await ev('document.querySelectorAll(".ll-paper-card").length'),1)
  await ev('document.querySelector("#ll-set-1").click()');await sleep(60)
  assert.equal(await ev('document.querySelectorAll(".ll-paper-card").length'),3)
  const search='document.querySelector("input[aria-label=\\"搜索套卷或试卷\\"]")'
  await ev(`(()=>{const input=${search};input.value='图形';input.dispatchEvent(new Event('input',{bubbles:true}))})()`);await sleep(100)
  assert.equal(await ev('document.querySelectorAll(".ll-paper-card").length'),1)
  assert.equal(await ev('document.querySelectorAll(".ll-bank-group").length'),2)
  assert.deepEqual(await ev('qa.requests'),[])
  results.push({width,dark,...layout})
 }
 assert.deepEqual(errors,[])
 assert(network.every(url=>url.startsWith(origin)||url.startsWith('data:')||url==='about:blank'))
 console.log(JSON.stringify({scenarios:results.length,results,errors,externalRequests:0}))
}finally{socket?.close();proc.kill();vite.kill()}
