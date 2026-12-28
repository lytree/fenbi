// Isolated P0 sample; actual Edge engine, fresh profile, no server or user data.
// Usage: node tools/qa/visual-review-p0-edge.mjs
import { spawn } from 'node:child_process'
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms))
const repo=resolve(fileURLToPath(new URL('../../',import.meta.url)))
const file=pathToFileURL(join(repo,'tools','experiments','visual-review-p0','assets','visual-review-p0','index.html')).href
const edge=process.env.EDGE_BINARY||'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
assert(existsSync(edge),'Edge binary missing')
const dir=mkdtempSync(join(tmpdir(),'FenbiVisualP0Edge-'))
const profile=join(dir,'profile')
mkdirSync(profile)
const proc=spawn(edge,['--headless=new','--window-size=1280,900','--no-first-run',
 '--no-default-browser-check','--disable-extensions','--disable-sync','--disable-background-networking',
 '--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],
 {windowsHide:true,stdio:'ignore'})
let socket
try{
 const portFile=join(profile,'DevToolsActivePort')
 for(let i=0;i<100&&!existsSync(portFile);i++)await sleep(100)
 const port=Number(readFileSync(portFile,'utf8').split(/\r?\n/)[0])
 assert(port>0)
 const tabs=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()
 const tab=tabs.find(t=>t.type==='page');assert(tab)
 socket=new WebSocket(tab.webSocketDebuggerUrl)
 const pending=new Map();let id=0
 const errors=[],requests=[]
 socket.addEventListener('message',event=>{
  const msg=JSON.parse(event.data)
  if(msg.id){const op=pending.get(msg.id);if(op){pending.delete(msg.id);msg.error?op.reject(new Error(msg.error.message)):op.resolve(msg.result)}}
  if(msg.method==='Runtime.exceptionThrown')errors.push(msg.params.exceptionDetails.text)
  if(msg.method==='Network.requestWillBeSent')requests.push(msg.params.request.url)
 })
 await new Promise((ok,reject)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',reject,{once:true})})
 const cdp=(method,params={})=>new Promise((resolve,reject)=>{const key=++id;pending.set(key,{resolve,reject});socket.send(JSON.stringify({id:key,method,params}))})
 const ev=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 await cdp('Page.enable');await cdp('Network.enable');await cdp('Runtime.enable')
 const ready=async ()=>{
  for(let i=0;i<80;i++){try{if(await ev("document.querySelectorAll('#stage g[data-face]').length")===6)return}catch{}await sleep(75)}
  throw new Error('local fixture not ready: '+await ev('document.body?.innerText'))
 }
 const start=performance.now();await cdp('Page.navigate',{url:file});await ready();const firstMs=performance.now()-start
 assert.equal(await ev("FenbiVisualScene.validateScene(FenbiCubeFixture).ok"),true)
 const shot=async name=>{const png=await cdp('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,name),Buffer.from(png.data,'base64'))}
 await shot('unfolded.png')
 assert.equal(await ev("document.getElementById('close').click();document.getElementById('stage').dataset.progress"),'1')
 assert.equal(await ev("document.querySelector('#faces [data-face=F3]').click();document.getElementById('stage').dataset.selected"),'F3')
 const old=await ev("document.getElementById('stage').dataset.yaw")
 const rect=await ev("(()=>{const q=document.getElementById('stage').getBoundingClientRect();return {x:q.x+q.width/2,y:q.y+q.height/2}})()")
 await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x:rect.x,y:rect.y,button:'left',buttons:1,clickCount:1})
 await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:rect.x+85,y:rect.y+30,button:'left',buttons:1})
 await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:rect.x+85,y:rect.y+30,button:'left',buttons:0,clickCount:1})
 assert.notEqual(await ev("document.getElementById('stage').dataset.yaw"),old)
 await shot('folded.png')
 assert.equal(await ev("document.getElementById('reset').click();document.getElementById('stage').dataset.progress"),'0')
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true})
 assert(await ev("document.documentElement.scrollWidth <= innerWidth"))
 await shot('narrow.png')
 // 30 s continuous 60/120 Hz refresh sampling of local SVG; not WebGL performance.
 const perf=await ev(`new Promise(resolve=>{let frames=0,sec=0,count=0,samples=[],start=performance.now();const r=document.getElementById('fold');function frame(now){const t=now-start;const next=Math.floor(t/1000);if(next>sec){samples.push(count/(next-sec));count=0;sec=next}r.value=frames%101;r.dispatchEvent(new Event('input'));frames++;count++;if(t<30000)requestAnimationFrame(frame);else{samples.sort((a,b)=>a-b);resolve({elapsed:t,frames,mean:frames*1000/t,median:samples[Math.floor(samples.length/2)]})}}requestAnimationFrame(frame)})`)
 const times=[]
 for(let i=0;i<20;i++){
  const t=performance.now();await cdp('Page.navigate',{url:'about:blank'});
  for(let attempt=0;attempt<100;attempt++){
   const done=await ev("document.querySelector('#stage')===null").catch(()=>false)
   if(done)break;await sleep(30)
  }
  await cdp('Page.navigate',{url:file});await ready();times.push(performance.now()-t)
 }
 assert.equal(errors.length,0,errors.join('\n'))
 assert.equal(requests.filter(url=>/^https?:/.test(url)).length,0,'document made network requests')
 const metrics={firstMs,perf,reopenMs:times,reopenP95Ms:times.slice().sort((a,b)=>a-b)[18],externalRequests:0,screenshotDir:dir}
 writeFileSync(join(dir,'metrics.json'),JSON.stringify(metrics,null,2))
 console.log(JSON.stringify(metrics,null,2))
 await cdp('Browser.close').catch(()=>{})
}finally {socket?.close();if(!proc.killed)proc.kill()}
