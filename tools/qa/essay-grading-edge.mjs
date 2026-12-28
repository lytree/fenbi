// Actual Edge browser with production Vue components and synthetic local HTTP API.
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
const qaRoot=resolve(process.argv[2]||'');assert(qaRoot.includes('FenbiEssayGradingHost-'));const {baseUrl,token}=JSON.parse(readFileSync(join(qaRoot,'info.json'),'utf8'));assert.equal(baseUrl,'http://127.0.0.1:38622');const recordGid=readFileSync(join(qaRoot,'record.txt'),'utf8');assert(recordGid)
const slug='qa-essay-grading-'+Date.now(),fixture=join(frontend,slug+'.html'),script=join(frontend,slug+'.mjs'); const session={baseUrl,identifier:'qa-essay',accountId:'qa-owner',token,expiresAt:Date.now()+600000}
writeFileSync(fixture,'<!DOCTYPE html><html lang="zh-CN"><meta charset="UTF-8"><title>QA S4</title><div id="app"></div><script type="module" src="./'+slug+'.mjs"></script></html>')
writeFileSync(script,`import {createApp,h} from 'vue';import EssayGradingPreview from './src/components/editor/EssayGradingPreview.tsx';import {saveServerSession} from './src/shared/api/server-api.ts';import './src/styles.scss';saveServerSession(${JSON.stringify(session)});createApp({setup:()=>()=>h('main',[h(EssayGradingPreview,{recordGid:${JSON.stringify(recordGid)},questionGid:'q1',questionGids:['q1','q2']})])}).mount('#app')`)
let vite,proc,socket
try{
 const {createServer}=await import(pathToFileURL(join(frontend,'node_modules','vite','dist','node','index.js')).href);vite=await createServer({root:frontend,server:{host:'127.0.0.1',port:0,strictPort:true}});await vite.listen();const port=vite.httpServer.address().port;const profile=join(dir,'profile');mkdirSync(profile)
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
 await cdp('Page.navigate',{url:'http://127.0.0.1:'+port+'/web/'+slug+'.html'});await until("document.body.innerText.includes('\u9884\u89c8\u5e76\u6279\u6539\u672c\u9898')");await ev("(()=>{const s=document.querySelector('select');s.value='deep';s.dispatchEvent(new Event('change',{bubbles:true}))})()");
 const evidence=()=>fetch(baseUrl+'/__qa/evidence').then(r=>r.json());const baseline=(await evidence()).calls;const detail=q=>fetch(baseUrl+'/v1/editor/essay-attempts/'+recordGid+'/questions/'+q+'/grading',{headers:{Authorization:'Bearer '+token}}).then(r=>r.json());
 await click('\u9884\u89c8\u5e76\u6279\u6539\u672c\u9898');await until("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='\u9884\u89c8\u5e76\u6279\u6539\u672c\u9898'&&!b.disabled)");assert.equal((await evidence()).calls,baseline);assert(dialogs[0].includes('synthetic-local-preview'));assert(dialogs[0].includes('m1'));console.log('cancelled single zero model');
 dialogAccept=true;await click('\u9884\u89c8\u5e76\u6279\u6539\u672c\u9898');await until("document.body.innerText.includes('16 / 20')");assert.equal((await evidence()).calls,baseline+1);assert.equal((await detail('q1')).answer.earned,0);
 await click('\u91c7\u7528\u5efa\u8bae\u5230\u8349\u7a3f');await ev("(()=>{const x=document.querySelector('input[type=number]');x.value='18';x.dispatchEvent(new Event('input',{bubbles:true}))})()");await click('\u786e\u8ba4\u6b63\u5f0f\u6210\u7ee9');await until("document.body.innerText.includes('18 / 20')");assert.equal((await detail('q1')).answer.earned,18);assert.equal((await detail('q1')).answer.aiSuggestionJson.suggestedScore,16);console.log('single 16 advisory / 18 manual');
 dialogAccept=false;await click('\u9884\u89c8\u6279\u91cf\u6279\u6539');await until("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='\u9884\u89c8\u6279\u91cf\u6279\u6539'&&!b.disabled)");assert.equal((await evidence()).calls,baseline+1);console.log('cancelled batch zero additional model');
 dialogAccept=true;await click('\u9884\u89c8\u6279\u91cf\u6279\u6539');await until("document.body.innerText.includes('queued')||document.body.innerText.includes('running')||document.body.innerText.includes('success')");for(let i=0;i<20&&(await evidence()).calls<baseline+2;i++)await sleep(300);await click('\u5237\u65b0 QA \u6279\u91cf\u4efb\u52a1');await until("document.body.innerText.includes('q2')&&document.body.innerText.includes('success')");const d2=await detail('q2');assert.equal(d2.answer.aiSuggestionJson.suggestedScore,16);assert.equal(d2.answer.earned,0);assert.equal((await evidence()).calls,baseline+2);assert.equal(errors.length,0,errors.join('\n'));assert(net.every(url=>url.startsWith('http://127.0.0.1:'+port+'/')||url.startsWith(baseUrl+'/')||url.startsWith('data:')||url.startsWith('blob:')||url==='about:blank'),net.join('\n'));console.log('batch query success, q1 not resent, q2 advisory only, total 2 synthetic calls and no external/JS errors');writeFileSync(join(dir,'essay-s4.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));console.log('screenshot',join(dir,'essay-s4.png'));await cdp('Browser.close').catch(()=>{})
}finally{socket?.close();if(proc&&!proc.killed)proc.kill();await vite?.close();unlinkSync(fixture);unlinkSync(script)}