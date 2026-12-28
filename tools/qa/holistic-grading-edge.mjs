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
const slug='qa-holistic-'+Date.now()
const fixture=join(frontend,slug+'.html'),script=join(frontend,slug+'.mjs')
const reports={schemaVersion:3,kind:'holistic',advisoryOnly:true,reportMode:'deep',suggestedScore:16,fullScore:20,reason:'合成评分理由',overallEvaluation:'合成综合评价',scoringBasis:['方法正确'],deductionReasons:['论证不足'],improvementSuggestions:['加入示例'],sampleAnswer:'原创合成示范',evidenceReferences:['原文定位'],model:'qa-local-fixture'}
const requests=[],previews=[]
const fake={
  name:'isolated-holistic-http',
  configureServer(server){server.middlewares.use(async(req,res,next)=>{
    if(!req.url?.startsWith('/v1/records/'))return next()
    const body=JSON.parse(await new Promise(ok=>{let data='';req.on('data',b=>data+=b);req.on('end',()=>ok(data||'{}'))}))
    requests.push({url:req.url,body})
    res.setHeader('Content-Type','application/json')
    if(req.url.endsWith('/preview')){
      previews.push(body);res.end(JSON.stringify({previewToken:'fixture-'+previews.length,targetService:'http://127.0.0.1/qa-local-model',model:'qa-local-fixture',reportMode:body.reportMode??'standard',recordGid:'r1',questionGid:'q1',baseRev:body.baseRev,expiresAt:Date.now()+60000,imageCount:0}));return
    }
    if(req.url.endsWith('/ai-suggestion')){
      assert.equal(body.previewToken,'fixture-'+previews.length)
      res.end(JSON.stringify({answer:{rev:2,aiSuggestionJson:reports}}));return
    }
    if(req.url.endsWith('/self-grade')){res.end(JSON.stringify({answer:{rev:3,earned:body.score,reviewStatus:'confirmed'}}));return}
    res.writeHead(404);res.end('{}')
  })}
}
writeFileSync(fixture,'<!DOCTYPE html><html lang="zh-CN"><meta charset="UTF-8"><title>合成主观题验证</title><div id="app"></div><script type="module" src="./'+slug+'.mjs"></script></html>')
writeFileSync(script,`import {createApp,h,ref} from 'vue'
import LearningGrading from './src/components/learning/LearningGrading.tsx'
import {saveServerSession} from './src/shared/api/server-api.ts'
import './src/styles.scss'
saveServerSession({baseUrl:location.origin,identifier:'isolated',token:'synthetic',expiresAt:Date.now()+60000})
const answer=ref({gid:'q1',position:0,no:1,type:'subjective',userAnswer:'合成答卷内容',material:'合成材料',full:20,rev:1,pendingReview:true,reviewStatus:'pending_review',rubric:[]})
let refreshes=0
const report=${JSON.stringify(reports)}
const update=async()=>{refreshes++;answer.value=refreshes===1?{...answer.value,rev:2,aiSuggestion:report}:{...answer.value,rev:3,earned:18,pendingReview:false,reviewStatus:'confirmed'}}
createApp({setup(){return ()=>h('main',[h('h1','主观题批改'),h(LearningGrading,{answer:answer.value,recordGid:'r1',onRefresh:update,onRetry:()=>{}}),h('output',String(answer.value.earned??0))])}}).mount('#app')
`)
let vite,proc,socket
try{
 const {createServer}=await import(pathToFileURL(join(frontend,'node_modules','vite','dist','node','index.js')).href)
 vite=await createServer({root:frontend,plugins:[fake],server:{host:'127.0.0.1',port:0,strictPort:true}})
 await vite.listen()
 const port=vite.httpServer.address().port
 const profile=join(dir,'profile');mkdirSync(profile)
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
 await cdp('Page.navigate',{url:'http://127.0.0.1:'+port+'/web/'+slug+'.html'})
 await until("document.body.innerText.includes('批改本题')")
 await ev("(()=>{const s=document.querySelector('[aria-label=单题报告模式]');s.value='deep';s.dispatchEvent(new Event('change',{bubbles:true}))})()")
 await click('批改本题');await until("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='批改本题'&&!b.disabled)")
 assert.equal(requests.length,1);assert(dialogs[0].includes('qa-local-fixture'));assert(dialogs[0].includes('深度'))
 dialogAccept=true;await click('批改本题');await until("document.body.innerText.includes('16 / 20')")
 assert.equal(requests.length,3);assert.equal(requests[2].body.reportMode,'deep')
 writeFileSync(join(dir,'report.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'))
 await click('采用到评分草稿')
 await ev("(()=>{const x=document.querySelector('[aria-label=整题得分]');x.value='18';x.dispatchEvent(new Event('input',{bubbles:true}))})()")
 await click('确认最终成绩');await until("document.querySelector('output')?.textContent==='18'")
 assert.deepEqual(requests.at(-1).body,{score:18,comment:'合成评分理由',baseRev:2})
 assert.equal(errors.length,0,errors.join('\n'))
 assert(net.every(url=>url.startsWith('http://127.0.0.1:'+port+'/')||url.startsWith('data:')||url==='about:blank'),net.join('\n'))
 console.log(JSON.stringify({pass:true,requests:requests.map(x=>x.url),dialogs:dialogs.length,screenshot:join(dir,'report.png'),externalRequests:0}))
 await cdp('Browser.close').catch(()=>{})
}finally{socket?.close();if(proc&&!proc.killed)proc.kill();await vite?.close();unlinkSync(fixture);unlinkSync(script)}
