// Real independent Edge local geometry QA, no APIs or user data.
import {spawn} from 'node:child_process'
import {mkdtempSync,existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
const repo=resolve(fileURLToPath(new URL('../../',import.meta.url))),root=join(repo,'frontend')
const vite=await import(pathToFileURL(createRequire(join(root,'package.json')).resolve('vite')).href)
const page='/web/visual-geometry-lab-qa.html'
const server=await vite.createServer({root,configFile:join(root,'vite.config.ts'),server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'visual-geometry-lab-qa',configureServer(s){s.middlewares.use(async(req,res,next)=>{
   if(req.url?.startsWith(page)){res.setHeader('content-type','text/html;charset=utf-8');res.end(await s.transformIndexHtml(page,'<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/src/__tests__/fixtures/visual-geometry-lab-entry.ts"></script></body></html>'));return}
   next()
 })}}]})
await server.listen()
const origin='http://127.0.0.1:'+server.httpServer.address().port
const dir=mkdtempSync(join(tmpdir(),'FenbiVisualLabEdge-'));const profile=join(dir,'profile');mkdirSync(profile)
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

 await cdp('Page.enable');await cdp('Network.enable');await cdp('Runtime.enable');await cdp('DOM.enable')
 await cdp('Page.navigate',{url:origin+page+'?visualModelQA=1'})
 await wait("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='模型工具（QA）')")
 await click('切换未保存');assert(await ev("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='模型工具（QA）').disabled"))
 await click('切换未保存');await click('模型工具（QA）');await wait("document.body.innerText.includes('截面 3 边')");await shot('oblique-tetrahedron');await click('积木与三视图');await wait("document.body.innerText.includes('4 个积木 · 18 个外露面')");await click('绕 X 转 90°');assert(await ev("document.querySelectorAll('.visual-orthographic-view svg').length===3"));await shot('three-views');await click('截面与拼合');await wait("document.body.innerText.includes('面积 3 · 周长 8')")
 assert(await ev("document.body.innerText.includes('占用完全匹配')"));await shot('section')
 await ev("(()=>{const e=document.querySelector('textarea');const o=JSON.parse(e.value);o.pieces[1].offset=[0,0,0];e.value=JSON.stringify(o);e.dispatchEvent(new Event('input'))})()")
 await wait("document.body.innerText.includes('OVERLAP')")
 await click('静态网格导入')
 const valid=join(dir,'valid.obj'),invalid=join(dir,'invalid.obj');writeFileSync(valid,'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');writeFileSync(invalid,'mtllib https://example.invalid/x.mtl\n')
 const choose=async path=>{const {root}=await cdp('DOM.getDocument');const {nodeId}=await cdp('DOM.querySelector',{nodeId:root.nodeId,selector:'input[type=file]'});await cdp('DOM.setFileInputFiles',{nodeId,files:[path]})}
 await choose(valid);await wait("document.body.innerText.includes('3 顶点 / 1 三角面')")
 await click('生成本地未发布候选');await wait("document.querySelector('[data-confirm-cancel]')!==null")
 await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27})
 await wait("document.querySelector('dialog').open");assert(!await ev("document.querySelector('[aria-label=不可发布候选]')!==null"))
 await click('生成本地未发布候选');await click('创建本地候选')
 await wait("document.querySelector('[aria-label=不可发布候选]')!==null")
 const c=await ev("JSON.parse(document.querySelector('[aria-label=不可发布候选]').value)");assert.equal(c.candidateOnly,true);assert.equal(c.publishAllowed,false);assert.equal(c.requiresHumanReview,true)
 await ev("(()=>{let e=document.querySelector('[aria-label=候选几何编辑]');let m=JSON.parse(e.value);m.vertices[1][0]=2;e.value=JSON.stringify(m);e.dispatchEvent(new Event('input'))})()")
 assert(!await ev("document.querySelector('[aria-label=不可发布候选]')!==null"))
 await click('校验并确认人工校正');await click('确认人工校正')
 await wait("document.body.innerText.includes('人工校正已确认')")
 assert(await ev("JSON.parse(document.querySelector('[aria-label=不可发布候选]').value).humanReviewed"))
 await shot('candidate')
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await sleep(200)
 assert(await ev("document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth+1"))
 await shot('candidate-390')
 await choose(invalid);await wait("document.body.innerText.includes('OBJ_UNSUPPORTED_DIRECTIVE')");assert(!await ev("document.querySelector('svg')!==null"))
 await click('关闭');assert(!await ev("document.querySelector('dialog')!==null"))
 assert.equal(errors.length,0,errors.join('\n'));assert.equal(requests.filter(r=>/^https?:/.test(r.url)&&!r.url.startsWith(origin+'/')).length,0);assert.equal(requests.filter(r=>r.url.includes('/v1/')).length,0)
 const results={sectionArea:3,sectionPerimeter:8,overlapRejected:true,localObj:true,externalDirectiveRejected:true,candidateOnly:true,businessRequests:0,externalRequests:0,errors:0,dir};writeFileSync(join(dir,'metrics.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2))
 await cdp('Browser.close').catch(()=>{})
}finally{socket?.close();proc.kill();await server.close()}