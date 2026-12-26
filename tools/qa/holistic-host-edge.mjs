// Actual Edge browser with production static client and isolated holistic-host synthetic center.
// Requires a pending one-page synthetic answer in the QA host; never run against formal service.
// No formal service or real AI requests. Usage: node tools/qa/holistic-grading-edge.mjs
import {spawn} from 'node:child_process'
import {mkdtempSync,existsSync,readFileSync,writeFileSync,mkdirSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
const root=resolve(fileURLToPath(new URL('../../',import.meta.url)))
const frontend=join(root,'frontend')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const dir=mkdtempSync(join(tmpdir(),'FenbiHolisticEdge-'))
const ep=process.env.EDGE_BINARY||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
assert(existsSync(ep))
const origin=process.env.QBANK_HOLISTIC_QA_ORIGIN||'http://127.0.0.1:38620'; assert(/^http:\/\/127\.0\.0\.1:(?!8787(?:$|\/))\d+$/.test(origin),'Only isolated non-8787 loopback allowed'); const login=await (await fetch(origin+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'qa-holistic',password:'qa-holistic-private-2026!'})})).json(); const session={...login,token:login.accessToken,baseUrl:origin,identifier:'qa-holistic'}; console.log('login fields',Object.keys(login));assert(session.token);const profile=join(dir,'profile');mkdirSync(profile);if(existsSync(join(profile,'DevToolsActivePort')))unlinkSync(join(profile,'DevToolsActivePort'));let proc,socket;try{
 proc=spawn(ep,['--headless=new','--window-size=1280,900','--no-first-run','--no-default-browser-check','--disable-extensions','--disable-sync','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
 const pf=join(profile,'DevToolsActivePort');for(let i=0;i<100&&!existsSync(pf);i++)await sleep(100)
 const dp=Number(readFileSync(pf,'utf8').split(/\r?\n/)[0])
 const tab=(await(await fetch('http://127.0.0.1:'+dp+'/json/list')).json()).find(x=>x.type==='page')
 socket=new WebSocket(tab.webSocketDebuggerUrl)
 let id=0,dialogAccept=false;const pending=new Map(),errors=[],net=[],dialogs=[]
 socket.addEventListener('message',event=>{
   const m=JSON.parse(event.data)
   if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}}
   if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text)
   if(m.method==='Network.requestWillBeSent')net.push(m.params.request.url)
   if(m.method==='Page.javascriptDialogOpening'){dialogs.push(m.params.message);void cdp('Page.handleJavaScriptDialog',{accept:dialogAccept})}
 })
 await new Promise((ok,no)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',no,{once:true})})
 const cdp=(method,params={})=>new Promise((resolve,reject)=>{const k=++id;pending.set(k,{resolve,reject});socket.send(JSON.stringify({id:k,method,params}))})
 const ev=async(expression)=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 const until=async (x)=>{for(let i=0;i<200;i++){if(await ev(x).catch(()=>false))return;await sleep(80)}throw Error('timed out: '+x+' / '+await ev('document.body?.innerText'))}
 const click=async label=>ev(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`)
 await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Network.enable')
 await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`if(location.origin===${JSON.stringify(origin)})localStorage.setItem('qbank-server-session',${JSON.stringify(JSON.stringify(session))})`});await cdp('Page.navigate',{url:origin+'/client/'});await sleep(3000); console.log(await ev('document.body.innerText'));console.log(await ev('location.href')); await ev("Array.from(document.querySelectorAll('button,a')).find(x=>x.textContent.trim()==='\u6210\u7ee9').click()");await sleep(1800);console.log(await ev('document.body.innerText')); await ev("Array.from(document.querySelectorAll('button')).find(x=>x.textContent.includes('\u5408\u6210\u4e3b\u89c2\u9898')&&x.textContent.includes('\u7ec3\u4e60')).click()");await until("document.body.innerText.includes('\u6279\u6539\u672c\u9898')");await click('\u8bfb\u53d6\u539f\u7a3f\u6e05\u5355');await sleep(1000);console.log(await ev('document.body.innerText'));await ev("(()=>{const s=Array.from(document.querySelectorAll('select')).filter(s=>Array.from(s.options).some(o=>o.value==='deep')).at(-1);s.value='deep';s.dispatchEvent(new Event('change',{bubbles:true}))})()");await click('\u6279\u6539\u672c\u9898');await sleep(1500);assert.equal((await (await fetch(origin+'/__qa/evidence')).json()).calls,0);console.log('declined',dialogs);dialogAccept=true;await click('\u6279\u6539\u672c\u9898');await until("document.body.innerText.includes('16 / 20')");console.log(await ev('document.body.innerText'));await click('\u91c7\u7528\u5230\u8bc4\u5206\u8349\u7a3f');await ev("(()=>{const x=document.querySelector('input[aria-label=\u6574\u9898\u5f97\u5206]');x.value='18';x.dispatchEvent(new Event('input',{bubbles:true}))})()");await click('\u786e\u8ba4\u6700\u7ec8\u6210\u7ee9');await until("document.body.innerText.includes('18 / 20')");console.log('final',await ev('document.body.innerText'));console.log('calls',await(await fetch(origin+'/__qa/evidence')).json(),'errors',errors,'dialogs',dialogs);writeFileSync(join(dir,'final.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));console.log('screenshot',join(dir,'final.png'));await cdp('Browser.close').catch(()=>{})
}finally{socket?.close();if(proc&&!proc.killed)proc.kill()}