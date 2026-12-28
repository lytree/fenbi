// Actual LearningReport static mesh playback in isolated Edge/Chromium, synthetic API; real ASP.NET gate tested separately.
import {spawn} from 'node:child_process'
import {mkdtempSync,existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const repo=resolve(fileURLToPath(new URL('../../',import.meta.url))),root=join(repo,'frontend')
const vite=await import(pathToFileURL(createRequire(join(root,'package.json')).resolve('vite')).href)
const meshJson=JSON.stringify({vertices:[[0,0,0],[2,0,0],[2,1,0],[1,1,0],[1,2,0],[0,2,0],[0,0,1]],triangles:[[0,1,2],[0,2,3],[0,3,4],[0,4,5],[0,5,6],[0,1,6]]})
const fingerprint=createHash('sha256').update('type=SINGLE\nstem=合成图形推理\nmaterial=\noption=A:甲\noption=B:乙\nanswer=A\nanalysis=合成解析\nkeywords=\nresponse=\ngrading=\n').digest('hex')
const meshHash=createHash('sha256').update(meshJson).digest('hex')
const fixture={schemaVersion:1,kind:'static-mesh',sceneId:'mesh-qa',questionGid:'g4-q-0',questionRev:3,sceneRev:1,assetHashes:[],meshJson,meshHash,humanReview:{meshHash,reviewedAt:1,note:'synthetic checked'}}
const sceneJson=JSON.stringify(fixture),hash=createHash('sha256').update(sceneJson).digest('hex')
const solidMeshJson=JSON.stringify({vertices:[[0,0,0],[2,0,0],[2,3,0],[0,3,0],[0,0,4],[2,0,4],[2,3,4],[0,3,4]],triangles:[[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]})
const solidMeshHash=createHash('sha256').update(solidMeshJson).digest('hex')
const solidSceneJson=JSON.stringify({...fixture,meshJson:solidMeshJson,meshHash:solidMeshHash,humanReview:{...fixture.humanReview,meshHash:solidMeshHash}}),solidHash=createHash('sha256').update(solidSceneJson).digest('hex')
const prismRing=[[0,0],[4,0],[4,4],[3,4],[3,1],[1,1],[1,4],[0,4]]
const prismCap=[[0,1,4],[1,2,3],[1,3,4],[0,4,5],[0,5,7],[5,6,7]]
const prismTri=[...prismCap.map(([a,b,c])=>[a,c,b]),...prismCap.map(f=>f.map(i=>i+8))]
for(let i=0;i<8;i++){const j=(i+1)%8;prismTri.push([i,j,j+8],[i,j+8,i+8])}
const prismJson=JSON.stringify({vertices:[0,2].flatMap(z=>prismRing.map(([x,y])=>[x,y,z])),triangles:prismTri})
const prismHash=createHash('sha256').update(prismJson).digest('hex')
const prismScene=JSON.stringify({...fixture,meshJson:prismJson,meshHash:prismHash,humanReview:{...fixture.humanReview,meshHash:prismHash}}),prismSceneHash=createHash('sha256').update(prismScene).digest('hex')
const prismVariant=(ring)=>{
 const meshJson=JSON.stringify({vertices:[0,2].flatMap(z=>ring.map(([x,y])=>[x,y,z])),triangles:prismTri})
 const meshHash=createHash('sha256').update(meshJson).digest('hex')
 const sceneJson=JSON.stringify({...fixture,meshJson,meshHash,humanReview:{...fixture.humanReview,meshHash}})
 return {sceneJson,snapshotHash:createHash('sha256').update(sceneJson).digest('hex')}
}
const nonorthogonal=prismVariant(prismRing.map(([x,y])=>[x+.75*y,y+.5*x]))
const unsafePrism=prismVariant([[0,0],[4,0],[4,4],[1.00000001,3.5],[3,1],[1,1],[1,4],[0,4]])
const page='/web/visual-mesh-review-qa.html',route='/v1/records/g4-record/questions/g4-q-0/visual-scene/static-mesh'
let calls=0,mode='valid',cap=false,statusCalls=0
const server=await vite.createServer({root,configFile:join(root,'vite.config.ts'),server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'visual-g4-qa',configureServer(s){s.middlewares.use(async(req,res,next)=>{
   if(req.url?.startsWith(page)){res.setHeader('content-type','text/html;charset=utf-8');res.end(await s.transformIndexHtml(page,'<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="app"></div><script type="module" src="/src/__tests__/fixtures/visual-mesh-review-entry.ts"></script></body></html>'));return}
   if(req.url==='/v1/visual-scene-review/status'){statusCalls++;assert.equal(req.method,'GET');res.setHeader('content-type','application/json');res.end(JSON.stringify({enabled:true,schemaVersion:1,kinds:cap?['cube-net','static-mesh']:['cube-net']}));return}
   if(req.url===route){calls++;assert.equal(req.method,'GET');res.setHeader('content-type','application/json');res.end(JSON.stringify({schemaVersion:1,kind:'static-mesh',recordGid:'g4-record',questionGid:'g4-q-0',position:0,questionRev:3,questionFingerprint:fingerprint,sceneRevision:1,publishedAt:1,snapshotHash:mode==='hash'?'f'.repeat(64):mode==='solid'?solidHash:mode==='prism'?prismSceneHash:mode==='nonorthogonal'?nonorthogonal.snapshotHash:mode==='unsafe-prism'?unsafePrism.snapshotHash:hash,sceneJson:mode==='solid'?solidSceneJson:mode==='prism'?prismScene:mode==='nonorthogonal'?nonorthogonal.sceneJson:mode==='unsafe-prism'?unsafePrism.sceneJson:sceneJson,recordSubmittedAt:2,snapshotFrozenAt:mode==='late'?3:1,snapshotSchemaVersion:1,answerEditable:false}));return}
   next()
 })}}]})
await server.listen()
const origin='http://127.0.0.1:'+server.httpServer.address().port
if(process.argv.includes('--serve-only')){cap=true;console.log(origin+page);await new Promise(()=>{})}
const dir=mkdtempSync(join(tmpdir(),'FenbiVisualMeshReviewQA-'));const profile=join(dir,'profile');mkdirSync(profile)
const proc=spawn(process.env.EDGE_BINARY||(process.platform==='linux'?'/usr/bin/chromium':'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'),['--headless=new',...(process.platform==='linux'?['--no-sandbox']:[]),'--window-size=1280,900','--no-first-run','--disable-extensions','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let socket
try{
 const p=join(profile,'DevToolsActivePort');for(let i=0;i<100&&!existsSync(p);i++)await sleep(100)
 const port=Number(readFileSync(p,'utf8').split(/\r?\n/)[0]);const tab=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page')
 socket=new WebSocket(tab.webSocketDebuggerUrl);const pending=new Map(),errors=[],requests=[];let id=0
 socket.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const o=pending.get(m.id);pending.delete(m.id);m.error?o?.reject(new Error(m.error.message)):o?.resolve(m.result)}
   if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text+': '+(m.params.exceptionDetails.exception?.description||''))
   if(m.method==='Network.requestWillBeSent')requests.push(m.params.request)})
 await new Promise((ok,bad)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',bad,{once:true})})
 const cdp=(method,params={})=>new Promise((resolve,reject)=>{const key=++id;pending.set(key,{resolve,reject});socket.send(JSON.stringify({id:key,method,params}))})
 const ev=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 const wait=async q=>{for(let i=0;i<150;i++){try{if(await ev(q))return}catch{}await sleep(100)}throw Error(q+' '+await ev('document.body?.innerText')+' '+errors.join('\n'))}
 const click=async label=>{await ev('Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()==='+JSON.stringify(label)+').click()');await sleep(100)}
 const shot=async name=>{const png=await cdp('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,name+'.png'),Buffer.from(png.data,'base64'))}

 await cdp('Page.enable');await cdp('Network.enable');await cdp('Runtime.enable')
 const visible="Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='空间网格复盘')"
 await cdp('Page.navigate',{url:origin+page});await wait("window.g4Fixture!==undefined");await sleep(400)
 assert.equal(await ev(visible),false);assert.equal(calls,0)
 cap=true
 await cdp('Page.navigate',{url:origin+page+'?cap=1'});await wait(visible)
 const before=await ev('window.g4Fixture.before')
 await click('空间网格复盘');const svg="document.querySelector('svg[aria-label=历史网格线框]')"
 await wait(svg+'!==null')
 assert.equal(await ev("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='实体消隐')"),false)
 const initialScene=await ev(svg+'.innerHTML')
 await shot('reviewed-mesh')
 await cdp('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0})
 await click('主视图');const front=await ev(svg+'.innerHTML');assert.notEqual(front,initialScene)
 await click('俯视图');assert.notEqual(await ev(svg+'.innerHTML'),front)
 await click('左视图');assert.notEqual(await ev(svg+'.innerHTML'),front)
 await click('旋转');await ev("Object.assign(document.querySelector('input[aria-label=水平视角]'),{value:'70'}).dispatchEvent(new Event('input',{bubbles:true}))");await sleep(100)
 assert.notEqual(await ev(svg+'.innerHTML'),initialScene)
 await click('复位');assert.equal(await ev(svg+'.innerHTML'),initialScene)
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true})
 await sleep(100);assert.equal(await ev('innerWidth'),390);assert(await ev('document.documentElement.scrollWidth<=innerWidth'))
 await shot('offline-mobile')
 assert.equal(calls,1);assert.equal(await ev('window.g4Fixture.current()'),before)
 await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await wait("!document.querySelector('dialog[aria-label=历史空间网格复盘]')")
 await cdp('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1})
 for(const m of ['hash','late']){mode=m;await click('空间网格复盘');await wait("document.body.innerText.includes('没有与历史题版匹配')");assert(!await ev(svg+'!==null'));await click('关闭')}
 assert.equal(calls,3)
 mode='solid';await click('空间网格复盘');await wait(svg+'!==null')
 assert.equal(await ev(svg+'.querySelectorAll("polygon").length'),12)
 const solid="document.querySelector('svg[aria-label=历史凸实体消隐视图]')"
 await cdp('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0})
 await click('实体消隐');await wait(solid+'!==null')
 assert.equal(await ev(solid+'.querySelectorAll("polygon").length'),3)
 await shot('convex-solid-mobile')
 for(const label of ['主视图','俯视图','左视图']){
  await click(label);assert.equal(await ev(solid+'.querySelectorAll("polygon").length'),1)
  assert.equal(await ev(solid+'.querySelector("polygon").getAttribute("points").split(" ").length'),4)
 }
 await click('线框');assert.equal(await ev(svg+'.querySelectorAll("polygon").length'),12)
 await click('实体消隐');await click('复位');assert.equal(await ev(solid+'.querySelectorAll("polygon").length'),3)
 assert(await ev('document.documentElement.scrollWidth<=innerWidth'))
 await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await wait("!document.querySelector('dialog[aria-label=历史空间网格复盘]')")
 assert.equal(calls,4);assert.equal(await ev('window.g4Fixture.current()'),before)
 await cdp('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1})
 mode='prism';await click('空间网格复盘');await wait(svg+'!==null')
 assert.equal(await ev(svg+'.querySelectorAll("polygon").length'),28)
 await cdp('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0})
 await click('实体消隐')
 const prism="document.querySelector('svg[aria-label=历史凹正交柱实体消隐视图]')"
 await wait(prism+'!==null')
 assert.equal(await ev('innerWidth'),390);assert(await ev('document.documentElement.scrollWidth<=innerWidth'))
 await shot('concave-prism-mobile')
 await click('主视图');assert.equal(await ev(prism+'.querySelectorAll("polygon").length'),1)
 assert.equal(await ev(prism+'.querySelector("polygon").getAttribute("points").split(" ").length'),8)
 await shot('concave-prism-front')
 await click('左视图');assert.equal(await ev(prism+'.querySelectorAll("polygon").length'),2)
 assert(await ev('(()=>{const p=Array.from('+prism+'.querySelectorAll("polygon"));const height=q=>{const y=q.getAttribute("points").split(" ").map(k=>Number(k.split(",")[1]));return Math.max(...y)-Math.min(...y)};return height(p[0])<height(p[1])})()'))
 await click('俯视图');assert.equal(await ev(prism+'.querySelectorAll("polygon").length'),3)
 await click('复位');const initialPrism=await ev(prism+'.innerHTML')
 await ev("Object.assign(document.querySelector('input[aria-label=水平视角]'),{value:'70'}).dispatchEvent(new Event('input',{bubbles:true}))");await sleep(100)
 assert.notEqual(await ev(prism+'.innerHTML'),initialPrism)
 await click('复位');assert.equal(await ev(prism+'.innerHTML'),initialPrism)
 await click('线框');assert.equal(await ev(svg+'.querySelectorAll("polygon").length'),28)
 await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await wait("!document.querySelector('dialog[aria-label=历史空间网格复盘]')")
 assert.equal(calls,5);assert.equal(await ev('window.g4Fixture.current()'),before)
 await cdp('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1})
 mode='nonorthogonal';await click('空间网格复盘');await wait(svg+'!==null')
 assert.equal(await ev(svg+'.querySelectorAll("polygon").length'),28)
 await cdp('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0})
 await click('实体消隐')
 const diagonal="document.querySelector('svg[aria-label=历史非正交凹直柱实体消隐视图]')"
 await wait(diagonal+'!==null')
 assert.equal(await ev('innerWidth'),390);assert(await ev('document.documentElement.scrollWidth<=innerWidth'))
 await shot('nonorthogonal-prism-mobile')
 await click('主视图')
 assert.equal(await ev(diagonal+'.querySelectorAll("polygon").length'),1)
 assert.equal(await ev(diagonal+'.querySelector("polygon").getAttribute("points").split(" ").length'),8)
 await shot('nonorthogonal-prism-front')
 for(const label of ['左视图','俯视图','旋转']){
  await click(label)
  const count=await ev(diagonal+'.querySelectorAll("polygon").length');assert(count>0&&count<28)
 }
 await click('复位');const initialDiagonal=await ev(diagonal+'.innerHTML')
 await ev("Object.assign(document.querySelector('input[aria-label=水平视角]'),{value:'70'}).dispatchEvent(new Event('input',{bubbles:true}))");await sleep(100)
 assert.notEqual(await ev(diagonal+'.innerHTML'),initialDiagonal)
 await click('复位');assert.equal(await ev(diagonal+'.innerHTML'),initialDiagonal)
 await click('线框');assert.equal(await ev(svg+'.querySelectorAll("polygon").length'),28)
 await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await wait("!document.querySelector('dialog[aria-label=历史空间网格复盘]')")
 assert.equal(calls,6);assert.equal(await ev('window.g4Fixture.current()'),before)
 await cdp('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1})
 mode='unsafe-prism';await click('空间网格复盘');await wait(svg+'!==null')
 assert.equal(await ev(svg+'.querySelectorAll("polygon").length'),28)
 assert.equal(await ev("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='实体消隐')"),false)
 await click('关闭')
 assert.equal(calls,7);assert.equal(await ev('window.g4Fixture.current()'),before)
 assert.equal(errors.length,0,errors.join('\n'));assert.equal(requests.filter(r=>/^https?:/.test(r.url)&&!r.url.startsWith(origin+'/')).length,0)
 assert.equal(requests.filter(r=>r.method==='POST'||r.method==='PUT'||r.method==='DELETE').length,0)
 const results={calls,statusCalls,capDefaultHidden:true,openMeshFallback:true,convexSolidProjection:true,concavePrismDepthOrdering:true,nonorthogonalPrism:true,unsafePrismFallback:true,offlineNonorthogonalPrism:true,offlinePrism:true,offlineSolid:true,offlinePlayback:true,hashMismatchRejected:true,lateSnapshotRejected:true,externalRequests:0,errors:0,recordUnchanged:true,dir};writeFileSync(join(dir,'metrics.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2))
 await cdp('Browser.close').catch(()=>{})
}finally{socket?.close();proc.kill();await server.close()}