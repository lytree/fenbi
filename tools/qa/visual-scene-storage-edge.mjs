// Real independent Edge exercise; synthetic same-origin API. ASP.NET storage is separately dual-DB tested.
import {spawn} from 'node:child_process'
import {mkdtempSync,existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
const repo=resolve(fileURLToPath(new URL('../../',import.meta.url))),root=join(repo,'frontend')
const vite=await import(pathToFileURL(createRequire(join(root,'package.json')).resolve('vite')).href)
const page='/web/visual-storage-qa.html',route='/v1/editor/questions/qa-q/scene/',apiCalls=[]
const store=new Map();let questionRev=3
const server=await vite.createServer({root,configFile:join(root,'vite.config.ts'),server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'visual-storage-qa',configureServer(s){s.middlewares.use(async(req,res,next)=>{
   if(req.url?.startsWith(page)){res.setHeader('content-type','text/html;charset=utf-8');res.end(await s.transformIndexHtml(page,'<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/src/__tests__/fixtures/visual-scene-storage-entry.ts"></script></body></html>'));return}
   if(!req.url?.startsWith(route)){next();return}
   const [kind,action]=req.url.slice(route.length).split('/'),d=store.get(kind)||{draftRev:0,scene:null,publishedRevision:null}
   apiCalls.push(req.method+' '+kind+'/'+action)
   const reply=v=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(v))}
   if(req.method==='GET')return reply({kind,questionGid:'qa-q',questionRev,draftRev:d.draftRev,scene:d.scene,stale:!!d.scene&&d.scene.questionRev!==questionRev,readyToPublish:!!d.scene&&d.scene.questionRev===questionRev,publishedRevision:d.publishedRevision,publishedStale:false,learningEnabled:false})
   const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks).toString())
   assert.equal(body.baseQuestionRev,questionRev);assert.equal(body.baseDraftRev,d.draftRev)
   if(req.method==='PUT'){assert.equal(body.scene.questionRev,questionRev);assert.equal(body.scene.sceneRev,d.draftRev+1);d.scene=body.scene;d.draftRev++;store.set(kind,d);return reply({draftRev:d.draftRev,sceneHash:'qa-hash',readyToPublish:true,learningEnabled:false})}
   if(req.method==='POST'){d.publishedRevision=d.draftRev;return reply({publishedRevision:d.draftRev,snapshotHash:'qa-frozen-hash',learningEnabled:false})}
   res.statusCode=405;res.end()
 })}}]})
await server.listen()
const origin='http://127.0.0.1:'+server.httpServer.address().port
const dir=mkdtempSync(join(tmpdir(),'FenbiVisualStorageEdge-'));const profile=join(dir,'profile');mkdirSync(profile)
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
 await cdp('Page.navigate',{url:origin+page+'?visualSceneStorage=1'});await wait("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='场景草稿')")
 await click('切换未保存');assert(await ev("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='场景草稿').disabled"));assert.equal(apiCalls.length,0)
 await click('切换未保存');await click('场景草稿');await wait("document.querySelector('textarea')!==null")
 await ev("(()=>{let e=document.querySelector('textarea');let o=JSON.parse(e.value);o.elements=[{id:'line',kind:'line',layerId:'base',center:{x:.5,y:.5},points:[{x:.2,y:.3},{x:.7,y:.8}],allowedOperations:['rotate']}];e.value=JSON.stringify(o);e.dispatchEvent(new Event('input'))})()")
 await click('保存新修订');await wait("document.body.innerText.includes('已保存草稿 1')")
 await click('冻结 QA 版本');await wait("document.querySelector('[data-confirm-cancel]')!==null");await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await wait("document.querySelector('dialog').open");assert.equal(apiCalls.length,2);await click('冻结 QA 版本');await click('确认冻结');await wait("document.body.innerText.includes('已冻结；正式学习入口仍关闭')")
 await shot('frozen');await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await sleep(200);assert(await ev("document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth+1"));await shot('frozen-390')
 await click('关闭');await click('场景草稿');await wait("document.body.innerText.includes('已加载服务端草稿')")
 assert.equal(await ev("JSON.parse(document.querySelector('textarea').value).elements[0].id"),'line')
 questionRev=4;await click('重新加载');await wait("document.body.innerText.includes('历史配置保留')")
 assert(await ev("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='冻结 QA 版本').disabled"))
 await shot('stale')
 await click('关闭');assert.deepEqual(apiCalls,['GET vector2d/draft','PUT vector2d/draft','POST vector2d/publish','GET vector2d/draft','GET vector2d/draft'])
 assert.equal(errors.length,0,errors.join('\n'));assert.equal(requests.filter(r=>/^https?:/.test(r.url)&&!r.url.startsWith(origin+'/')).length,0)
 const results={apiCalls,externalRequests:0,errors:0,dir};writeFileSync(join(dir,'metrics.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2))
 await cdp('Browser.close').catch(()=>{})
}finally{socket?.close();proc.kill();await server.close()}