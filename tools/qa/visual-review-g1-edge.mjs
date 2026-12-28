// G1 actual LearningReport fixture in an isolated Edge/CDP profile; no formal service, user records or writes.
import {spawn} from 'node:child_process'
import {createRequire} from 'node:module'
import {mkdtempSync,existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const repo=resolve(fileURLToPath(new URL('../../',import.meta.url))),frontend=join(repo,'frontend')
const require=createRequire(join(frontend,'package.json'))
const vite=await import(pathToFileURL(require.resolve('vite')).href)
const pagePath='/web/visual-g1-qa.html'
const server=await vite.createServer({root:frontend,configFile:join(frontend,'vite.config.ts'),server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'visual-g1-qa',configureServer(s){s.middlewares.use(async(req,res,next)=>{
   if(req.url!==pagePath)return next()
   const html=await s.transformIndexHtml(pagePath,'<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="/src/__tests__/fixtures/visual-g1-entry.ts"></script></body></html>')
   res.setHeader('content-type','text/html;charset=utf-8');res.end(html)
 })}}]})
await server.listen()
const port=server.httpServer.address().port,origin='http://127.0.0.1:'+port,url=origin+pagePath
const dir=mkdtempSync(join(tmpdir(),'FenbiVisualG1Edge-'));console.log('QA_URL='+url+'\nQA_DIR='+dir)
const edge=process.env.EDGE_BINARY||'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const profile=join(dir,'profile');mkdirSync(profile)
const proc=spawn(edge,['--headless=new','--window-size=1280,900','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync','--disable-extensions','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
let socket
try{
 const portFile=join(profile,'DevToolsActivePort');for(let i=0;i<100&&!existsSync(portFile);i++)await sleep(100)
 const webPort=Number(readFileSync(portFile,'utf8').split(/\r?\n/)[0])
 const tab=(await(await fetch('http://127.0.0.1:'+webPort+'/json/list')).json()).find(t=>t.type==='page')
 socket=new WebSocket(tab.webSocketDebuggerUrl)
 const pending=new Map(),errors=[],requests=[];let id=0
 socket.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const op=pending.get(m.id);pending.delete(m.id);m.error?op?.reject(new Error(m.error.message)):op?.resolve(m.result)}
   if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text+': '+(m.params.exceptionDetails.exception?.description||''))
   if(m.method==='Network.requestWillBeSent')requests.push({url:m.params.request.url,method:m.params.request.method})})
 await new Promise((ok,bad)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',bad,{once:true})})
 const cdp=(method,params={})=>new Promise((resolve,reject)=>{const key=++id;pending.set(key,{resolve,reject});socket.send(JSON.stringify({id:key,method,params}))})
 const ev=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 const wait=async(expression)=>{for(let i=0;i<140;i++){try{if(await ev(expression))return}catch{}await sleep(100)}throw Error('Timeout '+expression+' body='+await ev('document.body?.innerText')+'\n'+errors.join('\n'))}
 const click=async(label,scope='document')=>{await ev('Array.from('+scope+'.querySelectorAll("button")).find(b=>b.textContent.trim()==='+JSON.stringify(label)+').click()');await sleep(120)}
 const shot=async(name)=>{const png=await cdp('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,name+'.png'),Buffer.from(png.data,'base64'))}
 const d='document.querySelector(".visual-review-dialog")'
 const data=()=>ev(d+'.querySelector("canvas").toDataURL()')
 const drag=async(x1,y1,x2,y2)=>{
  const r=await ev('(()=>{const r='+d+'.querySelector("canvas").getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()')
  const p=(x,y)=>({x:r[0]+r[2]*x,y:r[1]+r[3]*y})
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...p(x1,y1),button:'left',buttons:1,clickCount:1})
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...p(x2,y2),button:'left',buttons:1})
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...p(x2,y2),button:'left',buttons:0,clickCount:1})
 }
 await cdp('Page.enable');await cdp('Network.enable');await cdp('Runtime.enable')
 await cdp('Page.navigate',{url})
 await wait("document.querySelectorAll('.lr-question').length===2")
 assert(await ev("Array.from(document.querySelectorAll('.lr-question button')).some(b=>b.textContent.includes('未验证历史快照')&&b.disabled)"))
 await click('原图复盘');await wait(d+'?.querySelector("canvas")?.hidden===false')
 const base=await data();await shot('original')
 assert.equal(await ev(d+'.querySelector("canvas").width'),320)
 await click('旋转 90°',d);assert.equal(await ev(d+'.querySelector("canvas").width'),180);assert.notEqual(await data(),base)
 await click('左右翻转',d);await shot('rotated')
 await click('框选裁剪',d);await drag(.2,.2,.8,.8);assert(await ev(d+'.querySelector("canvas").width')<180)
 await click('自由标记',d);await drag(.25,.25,.75,.75);const marked=await data()
 await click('撤销',d);assert.notEqual(await data(),marked)
 await click('重做',d);assert.equal(await data(),marked)
 await click('直线',d);await drag(.15,.7,.85,.3);assert.notEqual(await data(),marked);await shot('cropped-marked')
 await ev(d+'.querySelectorAll("select")[1].value="1";'+d+'.querySelectorAll("select")[1].dispatchEvent(new Event("change"))')
 await wait(d+'?.querySelector("input[type=range]")!==null');await click('移右',d);await shot('overlay')
 await click('复位',d);assert.equal(await data(),base)
 await click('关闭',d);await wait(d+'===null')
 assert(await ev('window.g1Fixture.before===window.g1Fixture.current()'))
 await click('原图复盘');await wait(d+'?.querySelector("canvas")?.hidden===false');assert.equal(await data(),base)
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true})
 await shot('narrow');assert(await ev("document.querySelector('.visual-review-dialog').scrollWidth<=document.querySelector('.visual-review-dialog').clientWidth+2"))
 await click('关闭',d)
 assert(!errors.length,errors.join('\n'))
 const writes=requests.filter(r=>['POST','PUT','PATCH','DELETE'].includes(r.method));assert.equal(writes.length,0,JSON.stringify(writes))
 const external=requests.filter(r=>/^https?:/.test(r.url)&&!r.url.startsWith(origin+'/'));assert.equal(external.length,0,JSON.stringify(external))
 const result={recordUnchanged:true,externalRequests:external.length,writeRequests:writes.length,errors:errors.length,dir}
 writeFileSync(join(dir,'metrics.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2))
 // Optional stay-alive for independent WebView2 runner, no user browser.
 if(process.env.G1_DESKTOP_WAIT==='true'){console.log('DESKTOP_READY '+url);await sleep(120000)}
 await cdp('Browser.close').catch(()=>{})
}finally{socket?.close();proc.kill();await server.close()}
