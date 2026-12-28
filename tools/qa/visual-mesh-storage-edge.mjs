// Actual Vue editor mesh draft/review/freeze QA via synthetic same-origin state.
// SQLite/PG actual HTTP authorization is separately tested. No real model.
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
const page='/web/visual-mesh-storage-qa.html',route='/v1/editor/questions/qa-q/scene/',calls=[]
let rev=3,fp='a'.repeat(64),mesh=null,draftRev=0,publishedRevision=null,publishedScene=null
const hash=raw=>createHash('sha256').update(raw).digest('hex')
const server=await vite.createServer({root,configFile:join(root,'vite.config.ts'),server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'mesh-storage-qa',configureServer(s){s.middlewares.use(async(req,res,next)=>{
  if(req.url?.startsWith(page)){res.setHeader('content-type','text/html;charset=utf-8');res.end(await s.transformIndexHtml(page,'<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/src/__tests__/fixtures/visual-scene-storage-entry.ts"></script></body></html>'));return}
  if(!req.url?.startsWith(route)){next();return}
  const [kind,action]=req.url.slice(route.length).split('/');calls.push(req.method+' '+kind+'/'+action)
  const reply=v=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(v))}
  if(req.method==='GET'){
   const displayed=kind==='static-mesh'?mesh:null,stale=!!displayed&&displayed.questionRev!==rev
   return reply({kind,questionGid:'qa-q',questionRev:rev,questionFingerprint:fp,draftRev:kind==='static-mesh'?draftRev:0,stale,scene:displayed,
    readyToPublish:!!displayed?.humanReview&&!stale,publishedRevision:kind==='static-mesh'?publishedRevision:null,publishedStale:stale,humanReviewed:!!displayed?.humanReview,
    meshHash:displayed?.meshHash??null,learningEnabled:false})
  }
  const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks).toString())
  assert.equal(kind,'static-mesh');assert.equal(body.baseQuestionRev,rev);assert.equal(body.baseQuestionFingerprint,fp);assert.equal(body.baseDraftRev,draftRev)
  if(req.method==='PUT'){assert.equal(body.scene.sceneRev,draftRev+1);assert.equal(body.scene.meshHash,hash(body.scene.meshJson));assert.equal(body.scene.humanReview,null)
   mesh=body.scene;draftRev++;return reply({draftRev,sceneHash:hash(JSON.stringify(mesh)),meshHash:mesh.meshHash,humanReviewed:false,readyToPublish:false,learningEnabled:false})}
  if(action==='review'){assert.equal(body.confirmed,true);assert.equal(body.meshHash,mesh.meshHash);assert.equal(body.reviewNote,'人工核对顶点和方向');draftRev++;mesh={...mesh,sceneRev:draftRev,humanReview:{meshHash:mesh.meshHash,reviewedAt:1000,note:body.reviewNote}}
   return reply({draftRev,sceneHash:hash(JSON.stringify(mesh)),meshHash:mesh.meshHash,humanReviewed:true,readyToPublish:true,learningEnabled:false})}
  if(action==='publish'){assert(mesh.humanReview);publishedScene=JSON.stringify(mesh);publishedRevision=draftRev;return reply({publishedRevision,snapshotHash:hash(publishedScene),learningEnabled:false})}
  res.statusCode=405;res.end()
 })}}]})
await server.listen()
const origin='http://127.0.0.1:'+server.httpServer.address().port
const dir=mkdtempSync(join(tmpdir(),'FenbiVisualMeshEdge-'));const profile=join(dir,'profile');mkdirSync(profile)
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
 await click('场景草稿');await wait("document.querySelector('textarea')!==null")
 await ev("(()=>{const e=document.querySelector('[aria-label=场景类型]');e.value='static-mesh';e.dispatchEvent(new Event('change'))})()")
 await wait("document.body.innerText.includes('未复核，不能冻结')")
 const original={vertices:[[0,0,0],[1,0,0],[0,1,0]],triangles:[[0,1,2]]}
 async function input(selector,val){await ev("(()=>{const e=document.querySelector("+JSON.stringify(selector)+");e.value="+JSON.stringify(val)+";e.dispatchEvent(new Event('input'))})()")}
 await input('[aria-label=场景草稿内容]',JSON.stringify(original));await click('保存新修订');await wait("document.body.innerText.includes('已保存网格修订 1')")
 const freezeDisabled=()=>ev("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='冻结 QA 版本').disabled")
 assert(await freezeDisabled());await input('[aria-label=人工复核说明]','人工核对顶点和方向')
 await click('人工复核');await wait("document.querySelector('[data-confirm-cancel]')!==null")
 await cdp('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27})
 await wait("document.querySelector('dialog').open");assert(!calls.includes('POST static-mesh/review'));assert(await freezeDisabled())
 await click('人工复核');await click('确认人工复核');await wait("document.body.innerText.includes('人工复核已确认')")
 assert(!await freezeDisabled());await click('冻结 QA 版本');await click('确认冻结');await wait("document.body.innerText.includes('QA 版本 2 已冻结')")
 await shot('mesh-frozen');const frozen=publishedScene
 await click('关闭');await click('场景草稿');await wait("document.body.innerText.includes('当前修订已人工复核')")
 assert.equal(await ev("document.querySelector('[aria-label=场景草稿内容]').value"),JSON.stringify(original))
 original.vertices[1][0]=2;await input('[aria-label=场景草稿内容]',JSON.stringify(original));assert(await freezeDisabled())
 await click('保存新修订');await wait("document.body.innerText.includes('已保存网格修订 3')");assert(await freezeDisabled());assert.equal(publishedScene,frozen)
 rev=4;fp='b'.repeat(64);await click('重新加载');await wait("document.body.innerText.includes('旧题面')");assert(await freezeDisabled())
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await sleep(200)
 assert(await ev("document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth+1"));await shot('mesh-stale-390')
 await click('关闭')
 assert.deepEqual(calls,['GET vector2d/draft','GET static-mesh/draft','PUT static-mesh/draft','POST static-mesh/review','POST static-mesh/publish','GET static-mesh/draft','PUT static-mesh/draft','GET static-mesh/draft'])
 assert.equal(errors.length,0,errors.join('\n'));assert.equal(requests.filter(r=>/^https?:/.test(r.url)&&!r.url.startsWith(origin+'/')).length,0)
 const results={calls,cancelReview:0,reviewAndPublish:true,editedNeedsReview:true,oldPublishedUnchanged:true,staleDenied:true,externalRequests:0,errors:0,dir};writeFileSync(join(dir,'metrics.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2))
 await cdp('Browser.close').catch(()=>{})
}finally{socket?.close();proc.kill();await server.close()}