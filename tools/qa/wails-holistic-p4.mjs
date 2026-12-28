// Windows-only production-shell integration regression. Build QBank.Desktop with its
// real web-dist first, then run:
//   node tools/qa/wails-holistic-p4.mjs <absolute isolated build/QBank.Desktop.exe>
// The actual Wails.exe is always launched with a fresh explicit temp data directory.
// The test supplies only a loopback synthetic AI model and authenticates using the
// desktop's local auto-session, not an injected token. Never opens a center, 8787,
// production SQLite or PG. Only the PID(s) spawned here are terminated on cleanup.
// CDP viewport 1280x920 and non-activating offscreen screenshot are evidence only;
// all state assertions use the real WebView2 UI + its embedded API/SQLite.
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtempSync,existsSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join,dirname,resolve,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {deflateSync,inflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const exe=resolve(process.argv[2]||'');
assert.equal(basename(exe),'QBank.Desktop.exe','Supply a built real QBank.Desktop.exe');
assert(existsSync(exe),exe);
const dir=mkdtempSync(join(tmpdir(),'FenbiWailsHolistic-'));
const data=join(dir,'local-data');
mkdirSync(data);
console.log('QA_DIR',dir);
const modelKey='synthetic-desktop-p4-not-real-key';
let calls=0,images=0,modelImageHash='',badRequests=0;
const model=createServer(async(req,res)=>{
 try {
  assert.equal(req.method,'POST');assert.equal(req.url,'/chat/completions');
  assert.equal(req.headers.authorization,'Bearer '+modelKey);
  let body='';for await(const x of req) body+=x;const p=JSON.parse(body);
  assert.equal(p.model,'desktop-p4-synthetic');
  const parts=p.messages[1].content;
  const pic=Array.isArray(parts)?parts.filter(x=>x.type==='image_url'):[];
  assert.equal(pic.length,1);assert(pic[0].image_url.url.startsWith('data:image/png;base64,'));
  modelImageHash=createHash('sha256').update(Buffer.from(pic[0].image_url.url.split(',')[1],'base64')).digest('hex');
  calls++;images+=pic.length;
  const result={schemaVersion:3,kind:'holistic',suggestedScore:16,reason:'合成评分理由：论证可完善',overallEvaluation:'合成综合评价',scoringBasis:['逻辑清楚'],deductionReasons:['缺少例证'],improvementSuggestions:['增加例证'],sampleAnswer:'合成示范答案',evidenceReferences:['page:1']};
  res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
 } catch(e) {badRequests++;res.statusCode=400;res.end('{}');console.error('synthetic model request rejected',String(e));}
});
await new Promise((ok,no)=>{model.once('error',no);model.listen(0,'127.0.0.1',ok)});
const modelOrigin='http://127.0.0.1:'+model.address().port;
const freeport=async()=>{const s=createServer();await new Promise((ok,no)=>{s.once('error',no);s.listen(0,'127.0.0.1',ok)});const p=s.address().port;await new Promise(ok=>s.close(ok));return p};
let proc,origin,session,dialogAccept=false,cdpState;
const jsErrors=[],requests=[],dialogs=[];
function envFor(dp,useModel=true){
 const env={...process.env};for(const k of Object.keys(env)){if(/^(AI__|QBANK_AI_|Training__|WEBVIEW2_)/i.test(k))delete env[k]}
 Object.assign(env,{Training__EnablePrivateAnswerPages:'true',Training__EnablePrivateAnswerPackages:'true',
  AI__Grading__Local__BaseUrl:useModel?modelOrigin:'http://127.0.0.1:1', AI__Grading__Local__ApiKey:modelKey,
  AI__Grading__Local__Model:'desktop-p4-synthetic',AI__Grading__Local__SupportsImages:'true',
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+dp+' --disable-background-networking --disable-sync --disable-extensions'});
 return env;
}
async function waitFor(get,label,ms=30000){
 const deadline=Date.now()+ms;let val;while(Date.now()<deadline){try{val=await get();if(val)return val}catch{}await sleep(200)}throw Error('timeout: '+label);
}
async function start(label,useModel=true) {
 const dp=await freeport();
 const log=join(dir,label+'.log');
 proc=spawn(exe,['--desktop-data-dir',data,'--qa-hidden'],{cwd:dirname(exe),env:envFor(dp,useModel),windowsHide:true,stdio:['ignore','pipe','pipe']});
 const pid=proc.pid;console.log('wails pid',pid,'debug',dp,'model',useModel?'synthetic':'offline');
 const append=buf=>{try{writeFileSync(log,buf,{flag:'a'})}catch{}};
 proc.stdout.on('data',append);proc.stderr.on('data',append);
 proc.on('exit',(code)=>console.log('wails exited',pid,code));
 const tab=await waitFor(async()=>{
  assert(proc.exitCode===null,'Wails shell stopped');
  const list=await(await fetch('http://127.0.0.1:'+dp+'/json/list')).json();
  return list.find(t=>t.type==='page'&&/^http:\/\/127\.0\.0\.1:879[0-9]\/client\//.test(t.url));
 },'actual Wails WebView2 /client/ tab');
 origin=new URL(tab.url).origin;console.log('wails local embedded origin',origin);
 const socket=new WebSocket(tab.webSocketDebuggerUrl);
 const waiting=new Map();let count=0;
 socket.addEventListener('message',event=>{
   const m=JSON.parse(event.data);
   if(m.id){const p=waiting.get(m.id);if(p){waiting.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}}
   if(m.method==='Runtime.exceptionThrown')jsErrors.push(m.params.exceptionDetails.exception?.description??m.params.exceptionDetails.text);
   if(m.method==='Network.requestWillBeSent')requests.push({url:m.params.request.url,method:m.params.request.method});
   if(m.method==='Page.javascriptDialogOpening'){dialogs.push(m.params.message);void cdp('Page.handleJavaScriptDialog',{accept:dialogAccept})}
 });
 await new Promise((ok,no)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',no,{once:true})});
 const cdp=(method,params={})=>new Promise((resolve,reject)=>{const k=++count;const timer=setTimeout(()=>{waiting.delete(k);reject(Error('CDP timeout '+method))},method==='Page.captureScreenshot'?6000:20000);waiting.set(k,{resolve,reject,timer});socket.send(JSON.stringify({id:k,method,params}))});
 const ev=async(expression)=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value};
 const until=async expression=>{try{await waitFor(()=>ev(expression),expression,20000)}catch(e){console.log('DOM',await ev('document.body?.innerText').catch(()=>''));throw e}};
 const click=async(label)=>{const expr=`Array.from(document.querySelectorAll('button,a')).find(x=>x.textContent.trim()===${JSON.stringify(label)}&&!x.disabled)`;await until('!!('+expr+')');await ev('('+expr+').click()')};
 const select=async(label,value)=>{const expr=`document.querySelector('select[aria-label='+CSS.escape(${JSON.stringify(label)})+']')`;await until('!!('+expr+')');await ev(`(()=>{const n=${expr};n.value=${JSON.stringify(value)};n.dispatchEvent(new Event('change',{bubbles:true}))})()`)};
 const shot=async(name)=>{try{const x=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',join(dirname(process.argv[1]),'wails-holistic-p4-offscreen.ps1'),String(proc.pid)],{encoding:'utf8',windowsHide:true,timeout:9000});console.log('offscreen',x.trim());await cdp('Page.setWebLifecycleState',{state:'active'}).catch(()=>{});await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:920,deviceScaleFactor:1,mobile:false}).catch(()=>{});await sleep(350)}catch(e){console.log('offscreen screenshot guard',e.message)};for(const fromSurface of [true,false]){try{const b=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,fromSurface});const png=Buffer.from(b.data,'base64');if(!nonBlankPng(png))throw Error('uniform/invalid frame rejected');writeFileSync(join(dir,name+'.png'),png);console.log('screenshot',name);return}catch(e){console.log('hidden screenshot retry',name,fromSurface,String(e))}}};
 await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Network.enable');await cdp('DOM.enable');await cdp('Emulation.setFocusEmulationEnabled',{enabled:true}).catch(()=>{});
 cdpState={socket,cdp,ev,until,click,select,shot};
 await until("(async()=>{const token=JSON.parse(localStorage.getItem('qbank-server-session')||'null')?.token;return !!token&&(await fetch('/v1/me',{headers:{authorization:'Bearer '+token}})).ok})()");
 assert(existsSync(join(data,'local-webview-profile','EBWebView')),'QA profile was not isolated'); console.log('PASS actual WebView2 profile exists in isolated desktop data directory'); session=await ev("JSON.parse(localStorage.getItem('qbank-server-session'))");assert(session.token);assert.equal(session.identifier,'local');assert.equal(session.baseUrl,origin);
 console.log('PASS real Wails application auto-login local account; no injected browser session',await ev('({width:innerWidth,height:innerHeight})'));
 return cdpState;
}
async function stop(){
 cdpState?.socket.close();cdpState=null;
 if(proc&&proc.exitCode===null){const pid=proc.pid;
   // Kill only this exact QA-owned process tree; no desktop process name matching.
   const tree=spawn('taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
   await new Promise(ok=>tree.once('exit',ok));await waitFor(()=>proc.exitCode!==null,'QA Wails process exit',5000).catch(()=>{});
 }
 proc=null;await sleep(600);
}
async function api(path,method='GET',body){
 assert(/^http:\/\/127\.0\.0\.1:879[0-9]$/.test(origin));assert(path.startsWith('/v1/'));
 const r=await fetch(origin+path,{method,headers:{authorization:'Bearer '+session.token,...(body!==undefined?{'content-type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body),redirect:'error'});
 const text=await r.text();if(!r.ok)throw Error(method+' '+path+' '+r.status+' '+text);return text?JSON.parse(text):null;
}

// A hidden/static Wails surface can return a uniform black/white PNG. Reject
// these rather than treating a screenshot file's existence as UI evidence.
function nonBlankPng(bytes){
  if(bytes.length<64||bytes.readUInt32BE(0)!==0x89504e47)return false;
  const w=bytes.readUInt32BE(16),h=bytes.readUInt32BE(20),depth=bytes[24],type=bytes[25],interlace=bytes[28];
  if(!w||!h||w*h>16000000||depth!==8||![2,6].includes(type)||interlace!==0)return false;
  const parts=[];let i=8;
  while(i+12<=bytes.length){const n=bytes.readUInt32BE(i),kind=bytes.toString('ascii',i+4,i+8);if(i+n+12>bytes.length)return false;if(kind==='IDAT')parts.push(bytes.subarray(i+8,i+8+n));i+=n+12;}
  const bpp=type===2?3:4,stride=w*bpp,raw=inflateSync(Buffer.concat(parts),{maxOutputLength:(stride+1)*h});
  if(raw.length!==(stride+1)*h)return false;
  const prev=Buffer.alloc(stride),row=Buffer.alloc(stride),colors=new Set();
  const paeth=(a,b,c)=>{const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c};
  let off=0;
  for(let y=0;y<h;y++){
    const f=raw[off++];if(f>4)return false;
    for(let x=0;x<stride;x++){const a=x>=bpp?row[x-bpp]:0,b=prev[x],c=x>=bpp?prev[x-bpp]:0;row[x]=(raw[off++]+(f===1?a:f===2?b:f===3?(a+b)>>1:f===4?paeth(a,b,c):0))&255;}
    if(y%Math.max(1,Math.floor(h/100))===0)for(let x=0;x<w;x+=Math.max(1,Math.floor(w/100))){const p=x*bpp;colors.add((row[p]<<16)|(row[p+1]<<8)|row[p+2]);if(colors.size>=16)return true;}
    row.copy(prev);
  }
  return false;
}

const pngPath=join(dir,'synthetic-answer.png');
function makePng(){
 const width=200,height=100,raw=Buffer.alloc((width*3+1)*height,255);
 for(let y=0;y<height;y++){raw[y*(width*3+1)]=0;for(let x=0;x<width;x++){if((y>22&&y<27&&x>20&&x<150)||(y>52&&y<57&&x>20&&x<130)){raw.fill(0,y*(width*3+1)+1+x*3,y*(width*3+1)+1+x*3+3)}}}
 function crc32(b){let c=0xffffffff;for(const x of b){c^=x;for(let i=0;i<8;i++)c=c&1?0xedb88320^(c>>>1):c>>>1}return(c^0xffffffff)>>>0}
 function chunk(t,d){const tb=Buffer.from(t),len=Buffer.alloc(4),crc=Buffer.alloc(4);len.writeUInt32BE(d.length);crc.writeUInt32BE(crc32(Buffer.concat([tb,d])));return Buffer.concat([len,tb,d,crc])}
 const h=Buffer.alloc(13);h.writeUInt32BE(width);h.writeUInt32BE(height,4);h[8]=8;h[9]=2;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',h),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
writeFileSync(pngPath,makePng());
const imageHash=createHash('sha256').update(readFileSync(pngPath)).digest('hex');
try {
 let {ev,until,click,select,shot,cdp}=await start('start');
 const info=await api('/v1/me');console.log('verified isolated identity',info.identifier??'local');
 assert((await api('/v1/private-answer-pages/status')).enabled);
 const library=await api('/v1/editor/libraries','POST',{name:'合成桌面专用题库'});
 const imp=await api('/v1/editor/imports','POST',{fileName:'synthetic.csv',text:'题型,题干,科目,分值\n主观题,请说明一个合成建设案例的原则,申论,20'});
 assert.equal(imp.status,'ready',JSON.stringify(imp));
 const commit=await api('/v1/editor/imports/'+imp.importId+'/commit','POST',{target:{paperName:'合成桌面主观题',libraryGid:library.gid},questions:[{tempId:'qa1',type:'subjective',stem:'请说明一个合成建设案例的原则',subject:'申论',answer:'',options:[],analysis:'',score:20,selected:true}]});
 console.log('seed paper',commit.targetPaperGid);
 const paperGid=commit.targetPaperGid;
 const p=await api('/v1/editor/papers/'+paperGid);
 console.log('paper fields',Object.keys(p),p.rev,p.published);
 const pub=await api('/v1/editor/papers/'+paperGid+'/config','PUT',{baseRev:p.rev,payload:{published:true,allowDownload:true}});
 console.log('publish',pub);
 const question=commit.results[0].questionGid??commit.results[0].gid;
 console.log('question',question);
 await cdp('Page.reload',{ignoreCache:true});
 await until("document.body.innerText.includes('学习中心')");
 await click('练习');
 await until("document.body.innerText.includes('合成桌面主观题')");
 console.log('practice UI',await ev('document.body.innerText'));
 await click('主观题批改设置');
 await select('默认报告模式','simple');
 await click('保存设置');
 await until("document.body.innerText.includes('已保存到账户')");
 await click('主观题批改设置');
 await click('纸质答卷练习（不限时）');
 await until("!!document.querySelector('input[type=file][aria-label=选择纸质答卷图片]:not(:disabled)')&&!document.body.innerText.includes('正在读取已确认控时检查点')");
 console.log('actual practice entry',await ev('document.body.innerText'));
 const dom=await cdp('DOM.getDocument');
 const input=await cdp('DOM.querySelector',{nodeId:dom.root.nodeId,selector:'input[type=file][aria-label=选择纸质答卷图片]'});
 assert(input.nodeId); await cdp('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[pngPath]});
 await until("document.body.innerText.includes('已接收 1 / 1 页')");
 const historyBefore=(await api('/v1/records?paperGid='+paperGid)).records;
 assert.equal(historyBefore.length,1);
 const gid=historyBefore[0].gid;assert.equal(historyBefore[0].status,'ongoing');
 const route='/v1/records/'+gid+'/questions/'+question+'/private-pages';
 let manifest=await api(route);
 assert.equal(manifest.pages.length,1);assert.equal(manifest.pages[0].sha256,imageHash);assert.equal(manifest.frozenAt,0);
 console.log('PASS actual Wails private-page upload, SHA verified, record',gid);
 await ev("document.querySelector('[aria-label=纸质答卷上传]')?.scrollIntoView({block:'center'})");
 await shot('private-upload');

 // Stop/restart the genuine Wails process before handing in a received pure-image attempt.
 // Keep exactly the same disposable SQLite/profile; no second record is created.
 await stop();({ev,until,click,select,shot,cdp}=await start('resume-received',true));
 await click('练习');
 await until("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='继续作答')");
 await click('继续作答');
 await until("document.body.innerText.includes('已接收 1 / 1 页')");
 let recoveredPending=(await api('/v1/records?paperGid='+paperGid)).records;
 assert.equal(recoveredPending.length,1);assert.equal(recoveredPending[0].gid,gid);assert.equal(recoveredPending[0].status,'ongoing');
 assert.equal((await api(route)).pages[0].sha256,imageHash);assert.equal(calls,0);
 await ev("document.querySelector('[aria-label=纸质答卷上传]')?.scrollIntoView({block:'center'})");
 await shot('private-resumed');
 console.log('PASS process restart before hand-in: acknowledged original resumed exactly once from ongoing record and same SHA');

 await click('交卷');
 // Pure image contributes answered count, no blank-confirm dialog should be shown.
 if(await ev("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='仍然交卷')"))throw Error('pure photo incorrectly counted blank');
 await until("document.body.innerText.includes('批改本题')");
 let rec=(await api('/v1/records/'+gid));
 console.log('record shape',Object.keys(rec),'answers',rec.answers?.map(a=>({gid:a.questionGid,rev:a.rev,earned:a.earned,pendingReview:a.pendingReview})));
 const summary=()=>api('/v1/records?paperGid='+paperGid);
 let hist=(await summary()).records;assert.equal(hist.length,1);assert.equal(hist[0].status,'done');assert.equal(hist[0].answered,1);assert.equal(hist[0].score,0);assert.equal(hist[0].pendingReviewCount,1);
 manifest=await api(route);
 assert(manifest.frozenAt>0);assert(manifest.frozenAnswerRev>0);assert.equal(manifest.pages[0].sha256,imageHash);
 console.log('PASS pure image frozen and counted as one answered pending, score zero until review');
 const recordAnswer=()=>api('/v1/records/'+gid).then(r=>r.answers.find(a=>a.questionGid===question));
 const previewRoute='/v1/records/'+gid+'/questions/'+question+'/ai-suggestion/preview';
 const pre=async(mode)=>{const a=await recordAnswer();return api(previewRoute,'POST',{baseRev:a.rev,...(mode?{reportMode:mode}:{}),includeMaterial:false})};
 let preview=await pre();assert.equal(preview.reportMode,'simple');assert.equal(preview.imageCount??preview.pageCount,1);
 console.log('PASS global simple inherited on actual frozen record');
 const setPrefs=async(scope,target,mode)=>{
  await click('练习');await until("document.body.innerText.includes('主观题批改设置')");
  await click('主观题批改设置');await select('报告默认范围',scope);
  await select(scope==='subject'?'选择科目':'选择题库',target);
  await select('默认报告模式',mode);await click('保存设置');await until("document.body.innerText.includes('已保存到账户')");await click('主观题批改设置');
 };
 const openReport=async()=>{
  await click('成绩');
  await until("Array.from(document.querySelectorAll('button')).some(x=>x.textContent.includes('合成桌面主观题'))");
  const expr="Array.from(document.querySelectorAll('button')).find(x=>x.textContent.includes('合成桌面主观题'))";
  await ev('('+expr+').click()');
  await until("document.body.innerText.includes('私有答卷图片')");
 };
 await setPrefs('subject','申论','standard');
 preview=await pre();assert.equal(preview.reportMode,'standard');console.log('PASS subject standard overrides global simple');
 await setPrefs('library',library.gid,'deep');
 preview=await pre();assert.equal(preview.reportMode,'deep');console.log('PASS library deep overrides subject standard');
 preview=await pre('simple');assert.equal(preview.reportMode,'simple');assert.equal(calls,0);console.log('PASS explicit temporary simple overrides library without dispatch');
 await openReport();
 await click('读取原稿清单');await until("document.body.innerText.includes('已接收 1 / 1 页')");
 await click('第 1 页');
 await until("!!document.querySelector('img.ge-private-image')&&document.querySelector('img.ge-private-image').naturalWidth===200");

 const resolveConfirmation=async(accept,okText,expectedLabel,trigger)=>{
  const before=dialogs.length;dialogAccept=accept;
  await ev(`(()=>{const b=Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()===${JSON.stringify(trigger)}&&!x.disabled);if(!b)throw Error('trigger missing');b.focus();b.click()})()`);
  await waitFor(async()=>dialogs.length>before||await ev("!!document.querySelector('.modal[aria-modal=true]')"),'confirmation for '+trigger,20000);
  if(dialogs.length>before)return dialogs.at(-1);
  // Current design reuses the accessible ClientModalHost instead of native confirm.
  const modalText=await ev("document.querySelector('.modal[aria-modal=true]').innerText");
  assert(modalText.includes(expectedLabel),modalText);
  await until("!!document.activeElement?.matches('[data-confirm-cancel]')");
  const press=async(key,modifiers=0)=>{await cdp('Input.dispatchKeyEvent',{type:'keyDown',key,code:key==='Escape'?'Escape':key==='Tab'?'Tab':'Enter',windowsVirtualKeyCode:key==='Escape'?27:key==='Tab'?9:13,modifiers,...(key==='Enter'?{text:'\r',unmodifiedText:'\r'}:{})});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key,code:key==='Escape'?'Escape':key==='Tab'?'Tab':'Enter',windowsVirtualKeyCode:key==='Escape'?27:key==='Tab'?9:13,modifiers});};
  if(!accept){
    await press('Tab');await until("document.activeElement?.textContent.trim()==='授权本次'");
    await press('Tab');await until("document.activeElement?.id==='client-confirm-message'");
    await press('Escape');await until("!document.querySelector('.modal[aria-modal=true]')");
    await until(`document.activeElement?.textContent.trim()===${JSON.stringify(trigger)}`);
    console.log('PASS accessible modal initial cancel focus, Tab wraps, Escape cancels and focus returns');
  }else{
    await ev(`Array.from(document.querySelectorAll('.modal[aria-modal=true] button')).find(x=>x.textContent.trim()===${JSON.stringify(okText)}).focus()`);
    await press('Enter');await sleep(500);if(await ev("!!document.querySelector('.modal[aria-modal=true]')")){console.log('CDP Enter did not activate native focused button; use explicit focused button click');await ev("document.activeElement.click()")}else console.log('PASS accessible modal positive Enter activated');await until("!document.querySelector('.modal[aria-modal=true]')");
  }
  return modalText;
 };

 await select('单题报告模式','simple');
 const canceledPrompt=await resolveConfirmation(false,'授权本次','简洁','批改本题');await until("Array.from(document.querySelectorAll('button')).some(x=>x.textContent.trim()==='批改本题'&&!x.disabled)");
 assert.equal(calls,0);assert(canceledPrompt.includes('简洁'));assert(canceledPrompt.includes('desktop-p4-synthetic'));
 console.log('PASS Wails explicit preview canceled without dispatch');
 await select('单题报告模式','');const acceptedPrompt=await resolveConfirmation(true,'授权本次','深度','批改本题');
 await until("document.body.innerText.includes('16 / 20')");
 assert.equal(calls,1);assert.equal(images,1);assert.equal(modelImageHash,imageHash);assert(acceptedPrompt.includes('深度'));assert.equal(badRequests,0);
 let a=await recordAnswer();console.log('suggested',a.aiSuggestionJson, 'earned',a.earned, 'rev',a.rev);
 assert.equal(a.earned,0);assert(a.pendingReview===true||a.pendingReview===1);
 await click('采用到评分草稿');await ev("(()=>{const x=document.querySelector('input[aria-label=整题得分]');x.value='18';x.dispatchEvent(new Event('input',{bubbles:true}))})()");
 await resolveConfirmation(true,'确认成绩','18 / 20','确认最终成绩');await until("document.body.innerText.includes('18 / 20')");
 a=await recordAnswer();assert.equal(a.earned,18);assert(a.pendingReview===false||a.pendingReview===0);assert.equal(calls,1);
 hist=(await summary()).records;assert.equal(hist.length,1);assert.equal(hist[0].score,18);assert.equal(hist[0].pendingReviewCount,0);
 await ev("document.querySelector('.ge-learning')?.scrollIntoView({block:'center'})"); await shot('report-confirmed');
 console.log('PASS actual Wails AI advice 16 and official manual score 18, single record, one model call');
 const sameGid=gid,sameRev=a.rev;
 const backup=await fetch(origin+'/v1/private-answer-packages/export/'+gid+'/'+question,{method:'POST',headers:{authorization:'Bearer '+session.token},redirect:'error'});
 assert(backup.ok, 'private ZIP status '+backup.status);
 const zip=Buffer.from(await backup.arrayBuffer()),zipHash=createHash('sha256').update(zip).digest('hex');
 assert.equal(backup.headers.get('x-private-package-sha256'),zipHash);writeFileSync(join(dir,'private-answer.zip'),zip);
 const zipHeaders={authorization:'Bearer '+session.token,'content-type':'application/zip'};
 const preZip=await fetch(origin+'/v1/private-answer-packages/preview',{method:'POST',headers:zipHeaders,body:zip,redirect:'error'});
 assert(preZip.ok);console.log('private backup preview',await preZip.json());
 const importZip=await fetch(origin+'/v1/private-answer-packages/import',{method:'POST',headers:{...zipHeaders,'X-Private-Package-Sha256':zipHash},body:zip,redirect:'error'});
 assert(importZip.ok);console.log('private backup duplicate import',await importZip.json());
 assert.equal((await recordAnswer()).rev,sameRev);assert.equal((await recordAnswer()).earned,18);
 console.log('PASS private ZIP export and explicit hash-confirmed duplicate restore did not modify human-confirmed history');
 // Reopen the actual Wails host against the same independent DB/profile. Model is intentionally offline.
 await stop();({ev,until,click,select,shot,cdp}=await start('restart-offline-model',false));
 await openReport();await until("document.body.innerText.includes('18 / 20')&&document.body.innerText.includes('16 / 20')");
 await click('读取原稿清单');await click('第 1 页');await until("!!document.querySelector('img.ge-private-image')&&document.querySelector('img.ge-private-image').naturalWidth===200");
 const after=(await api('/v1/records?paperGid='+paperGid)).records;
 assert.equal(after.length,1);assert.equal(after[0].gid,sameGid);assert.equal(after[0].score,18);assert.equal((await recordAnswer()).rev,sameRev);
 const afterManifest=await api(route);assert.equal(afterManifest.pages[0].sha256,imageHash);assert.equal(calls,1);
 await ev("document.querySelector('.ge-learning')?.scrollIntoView({block:'center'})"); await shot('report-reopened-offline-model');console.log('PASS real Wails process restart with model unavailable: single unchanged record, 16 advisory/18 official, original SHA preserved, no more model calls');
 assert.equal(jsErrors.length,0);assert(requests.every(x=>x.url.startsWith('http://127.0.0.1:879')||x.url.startsWith('blob:')||x.url.startsWith('data:')||x.url.startsWith('about:')||x.url.startsWith('wails:')),'unexpected external request');
 console.log('ALL DESKTOP P4 CHECKS PASSED');
} finally {
 console.log('qa model calls',calls,images,'bad',badRequests,'js',jsErrors,'dialogs',dialogs,'requests',requests.length,'hash',modelImageHash);
 await stop();await new Promise(ok=>model.close(ok));console.log('QA_DIR',dir);
}
