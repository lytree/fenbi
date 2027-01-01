// Real browser component QA with localhost-only synthetic HTTP. No formal service or user data.
import {spawn} from 'node:child_process'
import {mkdtempSync,existsSync,readFileSync,writeFileSync,mkdirSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
const root=resolve(fileURLToPath(new URL('../../',import.meta.url))),frontend=join(root,'frontend')
const dir=mkdtempSync(join(tmpdir(),'FenbiEssayLayoutEdge-')),sleep=ms=>new Promise(r=>setTimeout(r,ms))
const ep=process.env.EDGE_BINARY||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';assert(existsSync(ep))
const slug='qa-essay-layout-'+Date.now(),fixture=join(frontend,slug+'.html'),script=join(frontend,slug+'.mjs')
const material=Array.from({length:90},(_,i)=>`Material paragraph ${i+1}. Reading and writing evidence.`).join('\n')
const questions=['summary','essay','application'].map((kind,i)=>({questionGid:'q'+(i+1),position:i,stem:'Synthetic question '+(i+1),material:material+'\n\n![blocked](https://outside.example/blocked.png)\n![local](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=)',kind,minWords:0,maxWords:300,fullCentipoints:2000,...(kind==='application'?{formatHint:'通知标题、正文、落款、日期'}:{})}))
let writes=0;const snapshot={attempt:{recordGid:'qa',revision:1,mode:'simulation',state:'active',deadlineAt:120000,serverNow:1000,canReceive:true,submitted:false},questions,drafts:[]}
writeFileSync(fixture,`<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div><script type="module" src="./${slug}.mjs"></script></html>`)
writeFileSync(script,`import {createApp,h} from 'vue';import EssayAttemptPreview from './src/components/editor/EssayAttemptPreview.tsx';import {saveServerSession} from './src/shared/api/server-api.ts';import './src/styles.scss';saveServerSession({baseUrl:location.origin,identifier:'qa',accountId:'owner',token:'synthetic',expiresAt:Date.now()+600000});createApp({setup:()=>()=>h(EssayAttemptPreview,{recordGid:'qa',access:'client'})}).mount('#app')`)
let vite,proc,socket
try {
 const {createServer}=await import(pathToFileURL(join(frontend,'node_modules','vite','dist','node','index.js')).href)
 vite=await createServer({root:frontend,server:{host:'127.0.0.1',port:0,strictPort:true},plugins:[{name:'qa-only',configureServer(server){server.middlewares.use((req,res,next)=>{if(!req.url.startsWith('/v1/'))return next();res.setHeader('Content-Type','application/json');if(req.method!=='GET'){writes++;res.statusCode=403;return res.end('{}')}if(req.url.endsWith('/drafts'))return res.end(JSON.stringify(snapshot));res.statusCode=404;return res.end('{}')})}}]});await vite.listen();const port=vite.httpServer.address().port
 const profile=join(dir,'profile');mkdirSync(profile);proc=spawn(ep,['--headless=new','--window-size=1440,900','--disable-background-networking','--disable-extensions','--disable-sync','--inprivate','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
 const pf=join(profile,'DevToolsActivePort');for(let i=0;i<100&&!existsSync(pf);i++)await sleep(100)
 const dp=Number(readFileSync(pf,'utf8').split(/\r?\n/)[0]);const tab=(await(await fetch('http://127.0.0.1:'+dp+'/json/list')).json()).find(x=>x.type==='page'&&x.url==='about:blank')
 socket=new WebSocket(tab.webSocketDebuggerUrl);let id=0;const pending=new Map(),errors=[],net=[]
 socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);if(m.method==='Network.requestWillBeSent')net.push(m.params.request.url);if(m.method==='Page.javascriptDialogOpening'&&m.params.type==='beforeunload')void cdp('Page.handleJavaScriptDialog',{accept:true})})
 await new Promise((ok,no)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',no,{once:true})})
 socket.addEventListener('close',()=>{for(const p of pending.values())p.reject(Error('QA CDP closed'));pending.clear()})
 const cdp=(method,params={})=>new Promise((resolve,reject)=>{const k=++id;pending.set(k,{resolve,reject});socket.send(JSON.stringify({id:k,method,params}))})
 const ev=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 const until=async x=>{for(let i=0;i<100;i++){if(await ev(x).catch(()=>false))return;await sleep(100)}throw Error('timed out '+x)}
 const click=async label=>{await ev(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`);await sleep(100)}
 const mode=()=>ev(`document.querySelector('.essay-attempt-grid').className`)
 const shot=async(name)=>writeFileSync(join(dir,name+'.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'))
 await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Network.enable');const url=`http://127.0.0.1:${port}/web/${slug}.html`
 const results=[]
 for(const [width,height] of [[390,844],[1440,900]])for(const dark of [false,true]){
  await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width===390});await cdp('Page.navigate',{url});await until("!!document.querySelector('.essay-layout-material')")
  await ev(`document.documentElement.dataset.theme=${JSON.stringify(dark?'dark':'light')}`);assert((await mode()).includes('essay-layout-split'))
  await ev(`(()=>{const t=document.querySelector('textarea');t.value='Synthetic typed answer';t.dispatchEvent(new Event('input',{bubbles:true}));t.setSelectionRange(2,5);document.querySelector('.essay-layout-material').scrollTop=185})()`)
  const scroll=await ev(`document.querySelector('.essay-layout-material').scrollTop`);assert(scroll>0)
  await click('专注作答');assert((await mode()).includes('essay-layout-answer'));await click('2');assert((await mode()).includes(width===390?'essay-layout-answer':'essay-layout-split'))
  await click('只看材料');await click('1');assert((await mode()).includes('essay-layout-answer'));assert.equal(await ev(`document.querySelector('textarea').value`),'Synthetic typed answer');assert.equal(await ev(`document.querySelector('textarea').selectionStart`),2)
  await click('材料与作答');assert.equal(await ev(`document.querySelector('.essay-layout-material').scrollTop`),scroll)
  if(width===1440){const initial=await ev(`Number(document.querySelector('[role=separator]').getAttribute('aria-valuenow'))`);assert.equal(initial,42);await ev(`document.querySelector('[role=separator]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))`);await until(`document.querySelector('[role=separator]').getAttribute('aria-valuenow')==='44'`);const dims=await ev(`(()=>{const h=document.querySelector('.essay-attempt-grid').getBoundingClientRect(),d=document.querySelector('[role=separator]').getBoundingClientRect();return {x:d.left+d.width/2,y:d.top+d.height/2,target:h.left+h.width*.52}})()`);await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x:dims.x,y:dims.y,button:'left',buttons:1,clickCount:1});await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:dims.target,y:dims.y,button:'left',buttons:1});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:dims.target,y:dims.y,button:'left',buttons:0,clickCount:1});await until(`Number(document.querySelector('[role=separator]').getAttribute('aria-valuenow'))>=50&&Number(document.querySelector('[role=separator]').getAttribute('aria-valuenow'))<=54`)}
  await click('2');assert((await mode()).includes('essay-layout-material'));await click('3');assert(await ev(`document.querySelector('.essay-format-hint').textContent.includes('落款')`));assert((await mode()).includes('essay-layout-split'))
  assert(await ev('document.documentElement.scrollWidth<=innerWidth+1'));await ev(`document.querySelector('.essay-layout-material img')?.click()`);await until(`document.querySelector('.essay-image-zoom').open`);await click('关闭图片');await until(`!document.querySelector('.essay-image-zoom').open`);await shot(`${width}-${dark?'dark':'light'}`);results.push({width,dark,scroll,passed:true})
 }
 assert.equal(writes,0);assert.equal(errors.length,0,errors.join('\n'));assert(net.every(u=>u.startsWith(`http://127.0.0.1:${port}/`)||u.startsWith('data:')||u==='about:blank'),net.join('\n'))
 writeFileSync(join(dir,'result.json'),JSON.stringify({results,writes,errors:0,external:0},null,2));console.log(dir,JSON.stringify(results));await cdp('Browser.close').catch(()=>{})
}finally{socket?.close();if(proc&&!proc.killed)proc.kill();await vite?.close();if(existsSync(fixture))unlinkSync(fixture);if(existsSync(script))unlinkSync(script)}