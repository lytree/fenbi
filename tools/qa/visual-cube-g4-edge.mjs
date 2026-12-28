// Actual LearningReport cube playback in isolated Edge, synthetic API; real ASP.NET gate tested separately.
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
const fixture=JSON.parse(readFileSync(join(repo,'tools/contracts/visual-cube-net-vectors.json'),'utf8')).scene
fixture.questionGid='g4-q-0';fixture.questionRev=3
const sceneJson=JSON.stringify(fixture),hash=createHash('sha256').update(sceneJson).digest('hex')
const page='/web/visual-g4-qa.html',route='/v1/records/g4-record/questions/g4-q-0/visual-scene/cube-net'
let calls=0,bad=false,fingerprint=''
const server=await vite.createServer({root,configFile:join(root,'vite.config.ts'),server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'visual-g4-qa',configureServer(s){s.middlewares.use(async(req,res,next)=>{
   if(req.url?.startsWith(page)){res.setHeader('content-type','text/html;charset=utf-8');res.end(await s.transformIndexHtml(page,'<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/src/__tests__/fixtures/visual-g4-entry.ts"></script></body></html>'));return}
   if(req.url==='/v1/visual-scene-review/status'){res.setHeader('content-type','application/json');res.end(JSON.stringify({enabled:true,schemaVersion:1,kinds:['cube-net']}));return}
   if(req.url===route){calls++;assert.equal(req.method,'GET');res.setHeader('content-type','application/json');res.end(JSON.stringify({schemaVersion:1,kind:'cube-net',recordGid:'g4-record',questionGid:'g4-q-0',position:0,questionRev:3,questionFingerprint:fingerprint,sceneRevision:1,publishedAt:1,snapshotHash:bad?'f'.repeat(64):hash,sceneJson,answerEditable:false}));return}
   next()
 })}}]})
await server.listen()
const origin='http://127.0.0.1:'+server.httpServer.address().port
const dir=mkdtempSync(join(tmpdir(),'FenbiVisualG4Edge-'));const profile=join(dir,'profile');mkdirSync(profile)
const proc=spawn(process.env.EDGE_BINARY||'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--window-size=1280,900','--no-first-run','--disable-extensions','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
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
 await cdp('Page.navigate',{url:origin+page+'?visualSceneReview=1'})
 await wait("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='折纸盒复盘')")
 const before=await ev('window.g4Fixture.before')
 fingerprint=JSON.parse(before).answers[0].snapshotFingerprint
 assert.match(fingerprint,/^[a-f0-9]{64}$/)
 await shot('report')
 await click('折纸盒复盘');await wait("document.querySelector('svg[aria-label=折纸盒空间场景]')!==null")
 const initialScene=await ev("document.querySelector('svg[aria-label=折纸盒空间场景]').innerHTML")
 await shot('unfolded')
 // Browser offline: after initial validation the geometry is completely local.
 await cdp('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0})
 await click('折起');assert.notEqual(await ev("document.querySelector('svg[aria-label=折纸盒空间场景]').innerHTML"),initialScene)
 await shot('folded-offline');await click('复位');assert.equal(await ev("document.querySelector('svg[aria-label=折纸盒空间场景]').innerHTML"),initialScene)
 assert.equal(calls,1);assert.equal(await ev('window.g4Fixture.current()'),before)
 await click('关闭');await cdp('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1})
 bad=true;await click('折纸盒复盘');await wait("document.body.innerText.includes('没有与历史题面匹配')")
 assert(!await ev("document.querySelector('svg[aria-label=折纸盒空间场景]')!==null"))
 assert.equal(calls,2);assert.equal(await ev('window.g4Fixture.current()'),before)
 assert.equal(errors.length,0,errors.join('\n'));assert.equal(requests.filter(r=>/^https?:/.test(r.url)&&!r.url.startsWith(origin+'/')).length,0)
 const results={calls,offlinePlayback:true,hashMismatchRejected:true,externalRequests:0,errors:0,recordUnchanged:true,dir};writeFileSync(join(dir,'metrics.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2))
 await cdp('Browser.close').catch(()=>{})
}finally{socket?.close();proc.kill();await server.close()}
