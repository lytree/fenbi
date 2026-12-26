// Actual opt-in vector preview component in independent Edge, synthetic same-origin API.
import {spawn} from 'node:child_process'
import {mkdtempSync,existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
const repo=resolve(fileURLToPath(new URL('../../',import.meta.url))),root=join(repo,'frontend')
const vite=await import(pathToFileURL(createRequire(join(root,'package.json')).resolve('vite')).href)
const {validateVectorScene}=await import(pathToFileURL(join(root,'src/features/learning/visual-vector.ts')).href)
const page='/web/visual-g2-qa.html',route='/v1/editor/questions/g2-q/scene/',apiCalls=[]
const server=await vite.createServer({root,configFile:join(root,'vite.config.ts'),server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'vector-g2-qa',configureServer(s){s.middlewares.use(async(req,res,next)=>{
   if(req.url?.startsWith(page)){res.setHeader('content-type','text/html;charset=utf-8');res.end(await s.transformIndexHtml(page,'<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/src/__tests__/fixtures/visual-g2-entry.ts"></script></body></html>'));return}
   if(req.url===route+'preview-info'&&req.method==='GET'){apiCalls.push('GET');res.setHeader('content-type','application/json');res.end(JSON.stringify({questionGid:'g2-q',questionRev:3,previewOnly:true}));return}
   if(req.url===route+'validate'&&req.method==='POST'){apiCalls.push('POST preflight');const chunks=[];for await(const c of req)chunks.push(c);const scene=JSON.parse(Buffer.concat(chunks).toString());const result=validateVectorScene(scene);assert.equal(scene.questionGid,'g2-q');assert.equal(scene.questionRev,3);res.setHeader('content-type','application/json');res.end(JSON.stringify({valid:!!result.scene,questionRev:3,previewOnly:true,readyToPublish:false,issues:result.issues.map(code=>({code,field:'scene'}))}));return}
   next()
 })}}]})
await server.listen()
const origin='http://127.0.0.1:'+server.httpServer.address().port
const dir=mkdtempSync(join(tmpdir(),'FenbiVisualG2Edge-'));const profile=join(dir,'profile');mkdirSync(profile)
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
 await cdp('Page.navigate',{url:origin+page+'?visualScenePreview=1'});await wait("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='矢量预检')")
 await click('切换未保存');assert(await ev("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='矢量预检').disabled"));assert.equal(apiCalls.length,0)
 await click('切换未保存');await click('矢量预检');await wait("document.querySelector('textarea')!==null")
 await click('＋线');await click('＋镜像步骤');await click('＋旋转步骤');await click('下一帧');await click('下一帧')
 assert.equal(await ev("document.querySelectorAll('.vector-preview-dialog svg polyline').length"),2);await shot('before-after')
 await click('服务端只读预检');await wait("document.body.innerText.includes('只读预检通过')")
 await ev("(()=>{let e=document.querySelector('textarea');let o=JSON.parse(e.value);o.script='alert(1)';e.value=JSON.stringify(o);e.dispatchEvent(new Event('input'))})()")
 await wait("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='服务端只读预检').disabled")
 assert.deepEqual(apiCalls,['GET','POST preflight']);await click('关闭');assert(!await ev("document.querySelector('textarea')!==null"))
 assert.equal(errors.length,0,errors.join('\n'));assert.equal(requests.filter(r=>/^https?:/.test(r.url)&&!r.url.startsWith(origin+'/')).length,0)
 const results={apiCalls,externalRequests:0,errors:0,dir};writeFileSync(join(dir,'metrics.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2))
 await cdp('Browser.close').catch(()=>{})
}finally{socket?.close();proc.kill();await server.close()}
