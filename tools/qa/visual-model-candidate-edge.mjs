// Actual editor QA model-candidate workflow in independent Edge. Synthetic same-origin fake API; no model network.
import {spawn} from 'node:child_process'
import {mkdtempSync,existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
const repo=resolve(fileURLToPath(new URL('../../',import.meta.url))),root=join(repo,'frontend')
const vite=await import(pathToFileURL(createRequire(join(root,'package.json')).resolve('vite')).href)
const page='/web/visual-model-qa.html',api='/v1/editor/questions/qa-q/scene/model/',calls=[]
const meta={schemaVersion:1,questionGid:'qa-q',questionRev:3,questionFingerprint:'a'.repeat(64),endpoint:'http://127.0.0.1:18080/v1/chat/completions',model:'synthetic-visual',syntheticOnly:true,questionContentIncluded:false,candidateOnly:true,publishAllowed:false}
const server=await vite.createServer({root,configFile:join(root,'vite.config.ts'),server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'visual-model-qa',configureServer(s){s.middlewares.use(async(req,res,next)=>{
   if(req.url?.startsWith(page)){res.setHeader('content-type','text/html;charset=utf-8');res.end(await s.transformIndexHtml(page,'<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/src/__tests__/fixtures/visual-model-entry.ts"></script></body></html>'));return}
   if(!req.url?.startsWith(api)){next();return}
   const action=req.url.slice(api.length);calls.push(action)
   const reply=v=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(v))}
   if(action==='info')return reply(meta)
   const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks).toString())
   const p={schemaVersion:1,questionRev:3,solidKind:'tetrahedron',scale:1}
   if(action==='preview'){assert.deepEqual(body,p);return reply({...meta,solidKind:p.solidKind,scale:p.scale,authorizationToken:'b'.repeat(64),scope:'visual-model-candidate-v1'})}
   assert.equal(action,'dispatch');assert.deepEqual(body,{...p,authorized:true,authorizationToken:'b'.repeat(64)})
   return reply({schemaVersion:1,kind:'static-mesh-candidate',questionGid:'qa-q',questionRev:3,questionFingerprint:meta.questionFingerprint,solidKind:p.solidKind,scale:p.scale,candidateOnly:true,publishAllowed:false,requiresHumanReview:true,source:'local-visual-model',mesh:{vertices:[[0,0,0],[1,0,0],[0,1,0]],triangles:[[0,1,2]]}})
 })}}]})
await server.listen()
const origin='http://127.0.0.1:'+server.httpServer.address().port
const dir=mkdtempSync(join(tmpdir(),'FenbiVisualModelEdge-'));const profile=join(dir,'profile');mkdirSync(profile)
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
 await cdp('Page.navigate',{url:origin+page+'?visualModelQA=1'})
 await wait("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='模型工具（QA）')")
 await click('模型工具（QA）');await click('静态网格导入')
 await click('预检并申请候选');await wait("document.querySelector('[data-confirm-cancel]')!==null")
 assert(await ev("document.body.innerText.includes('synthetic-visual') && document.body.innerText.includes('不包含题面、答案、资料或账号')"))
 await shot('authorization')
 assert.deepEqual(calls,['info','preview'])
 await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27})
 await wait("document.body.innerText.includes('已取消，未向模型派发')")
 assert.deepEqual(calls,['info','preview'])
 await click('预检并申请候选');await wait("document.querySelector('[data-confirm-cancel]')!==null")
 await sleep(200);await ev("Array.from(document.querySelectorAll('.mfoot button')).find(b=>b.textContent.trim()==='授权生成一次').focus()");assert(await ev("document.activeElement.textContent.trim()==='授权生成一次'"))
 await cdp('Input.dispatchKeyEvent',{type:'rawKeyDown',key:' ',code:'Space',windowsVirtualKeyCode:32,nativeVirtualKeyCode:32});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32,nativeVirtualKeyCode:32})
 await wait("document.body.innerText.includes('已收到本地模型候选')")
 assert.deepEqual(calls,['info','preview','info','preview','dispatch'])
 const candidate=await ev("JSON.parse(document.querySelector('[aria-label=不可发布候选]').value)")
 assert.equal(candidate.source,'local-visual-model');assert.equal(candidate.publishAllowed,false);assert.equal(candidate.humanReviewed,false);await shot('candidate-model')
 await ev("(()=>{let e=document.querySelector('[aria-label=候选几何编辑]');let o=JSON.parse(e.value);o.script='bad';e.value=JSON.stringify(o);e.dispatchEvent(new Event('input'))})()")
 await click('校验并确认人工校正');await wait("document.body.innerText.includes('CANDIDATE_FIELDS')")
 assert(!await ev("document.querySelector('[aria-label=不可发布候选]')!==null"))
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await sleep(200)
 assert(await ev("document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth+1"))
 await shot('model-390')
 await click('关闭');await wait("document.querySelector('dialog')===null");assert(await ev("document.activeElement.textContent.trim()==='模型工具（QA）'"))
 assert.equal(errors.length,0,errors.join('\n'));assert.equal(requests.filter(r=>/^https?:/.test(r.url)&&!r.url.startsWith(origin+'/')).length,0)
 const results={calls,dispatch:1,cancelDispatch:0,scriptRejected:true,externalRequests:0,errors:0,dir};writeFileSync(join(dir,'metrics.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2))
 await cdp('Browser.close').catch(()=>{})
}finally{socket?.close();proc.kill();await server.close()}