import {computed,defineComponent,onBeforeUnmount,onMounted,ref,nextTick} from 'vue'
import katex from 'katex'
import {loadServerSession} from '../../shared/api/server-api'
import {renderStem} from '../../shared/render/markdown'
import {mathCall,mathCapability,sameMathSession,type MathAttempt,type MathCatalog} from '../../features/learning/math-receipt'
import EssayDraftPagesPanel from '../editor/EssayDraftPagesPanel'
import '../editor/essay-attempt-preview.scss'
import './math-timed-workspace.scss'

type Edit={text:string;baseRev:number}
export default defineComponent({name:'MathTimedWorkspace',props:{onBack:{type:Function,required:true}},setup(p){
 const bound=loadServerSession(),enabled=ref(false),catalog=ref<MathCatalog|null>(null),attempt=ref<MathAttempt|null>(null),qid=ref(''),busy=ref(false),error=ref(''),notice=ref(''),pendingPage=ref(false),remaining=ref(0)
 const edits=ref<Record<string,Edit>>({}),textBox=ref<HTMLTextAreaElement|null>(null),startTicket=ref<{paperGid:string;contentRev:number;clientStartId:string}|null>(null)
 let active=true,polling=false,pollEpoch=0,anchor=0,timer:number|undefined,ticks:number|undefined
 const current=computed(()=>attempt.value?.questions.find(q=>q.questionGid===qid.value))
 const canWrite=computed(()=>enabled.value&&!!attempt.value?.canReceive&&remaining.value>0&&!attempt.value?.submittedAt)
 const pending=computed(()=>Object.keys(edits.value).length>0||pendingPage.value)
 const call=<T,>(path:string,method='GET',body?:unknown)=>{if(!bound)throw Error('请登录学习服务');return mathCall<T>(bound,path,method,body)}
 const setView=(v:MathAttempt)=>{if(!active)return;attempt.value=v;anchor=performance.now();tick();qid.value=v.questions.some(x=>x.questionGid===qid.value)?qid.value:v.questions[0]?.questionGid??''
  for(const q of v.questions){const local=edits.value[q.questionGid];if(local&&q.revision===local.baseRev+1&&q.text===local.text){delete edits.value[q.questionGid];notice.value='已核对精确文字收件。'}}}
 const tick=()=>{const a=attempt.value;remaining.value=a?Math.max(0,a.deadlineAt-a.serverNow-(performance.now()-anchor)):0}
 const refresh=async()=>{if(!active||busy.value||polling||!attempt.value)return;polling=true;const epoch=++pollEpoch;try{const next=await call<MathAttempt>('/'+encodeURIComponent(attempt.value.recordGid));if(epoch===pollEpoch)setView(next)}catch(e){if(epoch===pollEpoch)error.value=e instanceof Error?e.message:'读取收件失败'}finally{if(epoch===pollEpoch)polling=false}}
 const run=async(fn:()=>Promise<void>)=>{if(!active||busy.value)return;if(polling){pollEpoch++;polling=false};busy.value=true;error.value='';notice.value='';try{await fn()}catch(e){error.value=e instanceof Error?e.message:'数学答卷操作失败'}finally{busy.value=false}}
 const load=()=>run(async()=>{if(!bound||!await mathCapability(bound))throw Error('当前中心未开放数学限时收件');enabled.value=true;catalog.value=await call<MathCatalog>('/catalog')})
 const open=(id:string)=>run(async()=>{if(!pending.value)setView(await call<MathAttempt>('/'+encodeURIComponent(id)))})
 const confirmStart=async()=>{if(!startTicket.value)return;setView(await call<MathAttempt>('/','POST',startTicket.value));startTicket.value=null}
 const start=(paper:MathCatalog['papers'][number])=>run(async()=>{if(startTicket.value&&startTicket.value.paperGid!==paper.gid)throw Error('请先重试未确认的启动请求');if(!startTicket.value){if(catalog.value?.newStartsEnabled===false)throw Error('中心已暂停新增数学限时作答');startTicket.value={paperGid:paper.gid,contentRev:paper.contentRev,clientStartId:crypto.randomUUID()}}await confirmStart()})
 const value=()=>{const q=current.value;return q?(edits.value[q.questionGid]?.text??q.text):''}
 const change=(text:string)=>{const q=current.value;if(q&&canWrite.value)edits.value[q.questionGid]={baseRev:edits.value[q.questionGid]?.baseRev??q.revision,text}}
 const save=()=>run(async()=>{const q=current.value,a=attempt.value;if(!q||!a)return;const e=edits.value[q.questionGid];if(!e)return;
  const receipt=await call<{revision:number;receivedAt:number}>('/'+encodeURIComponent(a.recordGid)+'/answers/'+encodeURIComponent(q.questionGid),'PUT',e)
  if(receipt.revision!==e.baseRev+1||receipt.receivedAt<a.startedAt||receipt.receivedAt>=a.deadlineAt)throw Error('返回文字回执不符');
  setView(await call<MathAttempt>('/'+encodeURIComponent(a.recordGid)));notice.value='中心确认文字收件。'})
 const addFormula=(source:string)=>{if(!canWrite.value||!textBox.value)return;const t=textBox.value,v=value(),from=t.selectionStart??v.length,to=t.selectionEnd??from;const part='$'+source+'$';change(v.slice(0,from)+part+v.slice(to));void nextTick(()=>{textBox.value?.focus();textBox.value?.setSelectionRange(from+part.length,from+part.length)})}
 const formulaPreview=computed(()=>Array.from((attempt.value?.submittedAt?current.value?.text??"":value()).matchAll(/\$([^$\n]{1,2048})\$/g),m=>{try{return katex.renderToString(m[1]!,{throwOnError:false,trust:false,maxExpand:100,maxSize:10})}catch{return ''}}).filter(Boolean).slice(0,30))
 const submit=()=>run(async()=>{const a=attempt.value;if(!a||pending.value)return;setView(await call<MathAttempt>('/'+encodeURIComponent(a.recordGid)+'/submit','POST',{}));notice.value='已按中心收件冻结。'})
 const back=()=>{if(pending.value||busy.value){error.value='有未确认文字或原稿，请先核对或明确放弃；不会自动计入答卷。';return}if(attempt.value){attempt.value=null;void load()}else p.onBack()}
 const beforeUnload=(e:BeforeUnloadEvent)=>{if(pending.value){e.preventDefault();e.returnValue=''}}
 onMounted(()=>{window.addEventListener('beforeunload',beforeUnload);void load();timer=window.setInterval(()=>void refresh(),2500);ticks=window.setInterval(()=>{tick();if(bound&&!sameMathSession(bound)){enabled.value=false;attempt.value=null;edits.value={};error.value='学习空间已切换'}},250)})
 onBeforeUnmount(()=>{active=false;window.removeEventListener('beforeunload',beforeUnload);clearInterval(timer);clearInterval(ticks)})
 return()=> <main class="math-timed-workspace essay-attempt-preview"><header><button class="ghost" onClick={back}>‹ 返回</button><h2>数学 · 限时正式作答</h2>{attempt.value?<strong role="status">{attempt.value.submittedAt?'已交卷':`剩余 ${Math.ceil(remaining.value/1000)} 秒`}</strong>:null}</header>
  {error.value?<p class="essay-conflict" role="alert">{error.value}</p>:null}{notice.value?<p role="status">{notice.value}</p>:null}
  {!attempt.value?<section><p>正式收件以中心时钟为准；断网未收件不能补写。仅支持已发布数学试卷中的填空与主观题。</p>{catalog.value?.newStartsEnabled===false?<p role="status">新增会话已暂停，已开考答卷仍可继续及复盘。</p>:null}{startTicket.value&&!catalog.value?.papers.some(x=>x.gid===startTicket.value?.paperGid)?<button class="ghost" disabled={busy.value} onClick={()=>void run(confirmStart)}>核对未确认的启动回执</button>:null}{(catalog.value?.newStartsEnabled===false?[]:catalog.value?.papers)?.map(x=><article key={x.gid}><b>{x.name} · {x.durationMin} 分钟</b><button class="primary" disabled={busy.value||!!startTicket.value&&startTicket.value.paperGid!==x.gid} onClick={()=>void start(x)}>{startTicket.value?.paperGid===x.gid?'核对启动回执':'开始限时作答'}</button></article>)}{catalog.value?.attempts.map(a=><article key={a.recordGid}><span>{a.name} · {a.submittedAt?'已交卷':'继续 / 核对截止'}</span><button class="ghost" disabled={busy.value} onClick={()=>void open(a.recordGid)}>打开</button></article>)}</section>:<>
   <nav class="essay-question-nav" aria-label="题号">{attempt.value.questions.map(q=><button class="ghost" disabled={busy.value||pendingPage.value} aria-pressed={qid.value===q.questionGid} onClick={()=>qid.value=q.questionGid}>{q.position+1}</button>)}</nav>
   {current.value?<section><h3>第 {current.value.position+1} 题 · {current.value.full} 分</h3><div class="math-timed-question" innerHTML={renderStem(current.value.material)}/><div class="math-timed-question" innerHTML={renderStem(current.value.stem)}/>
    {current.value.type==='subjective'?<><div class="math-formula-actions" aria-label="数学公式输入">{[['平方','x^2'],['分式','\\frac{a}{b}'],['根式','\\sqrt{x}'],['求和','\\sum_{i=1}^{n}x_i']].map(([name,source])=><button class="ghost sm" title={name} disabled={!canWrite.value||busy.value} onClick={()=>addFormula(source!)}>{name}</button>)}</div><textarea ref={textBox} aria-label="正式数学步骤文字与公式" class="field" rows={8} value={attempt.value.submittedAt?current.value.text:value()} disabled={!canWrite.value||busy.value} onInput={e=>change((e.target as HTMLTextAreaElement).value)}/><div aria-label="公式预览" class="math-formula-preview">{formulaPreview.value.map((h,i)=><span key={i} innerHTML={h}/>)}</div>
     <EssayDraftPagesPanel label="数学纸质原稿" key={current.value.questionGid} recordGid={attempt.value.recordGid} questionGid={current.value.questionGid} canReceive={canWrite.value} onPendingChange={v=>pendingPage.value=v}/></>:<input class="field" aria-label="数学数值答案" inputmode="decimal" placeholder="输入数值（可带单位）" value={attempt.value.submittedAt?current.value.text:value()} disabled={!canWrite.value||busy.value} onInput={e=>change((e.target as HTMLInputElement).value)}/>}
    {edits.value[current.value.questionGid]?<div class="essay-conflict"><p>本机文字未获中心收件。</p>{attempt.value.submittedAt?<pre>{value()}</pre>:null}<button class="ghost" disabled={busy.value} onClick={()=>void save()}>{canWrite.value?'发送正式答案':'核对精确收件'}</button><button class="ghost" disabled={busy.value} onClick={()=>{delete edits.value[current.value!.questionGid]}}>放弃未收文字</button></div>:<p role="status">{current.value.receivedAt?'中心已收到文字 v'+current.value.revision:'尚未收到文字'}</p>}
    {current.value.result?<section><p>{current.value.result.pendingReview?'待人工评分':`得分 ${current.value.result.earned}/${current.value.full}`}</p><b>参考答案</b><div innerHTML={renderStem(current.value.result.answer)}/><b>解析</b><div innerHTML={renderStem(current.value.result.analysis)}/></section>:null}
   </section>:null}
   <footer><button class="ghost" disabled={busy.value} onClick={()=>void refresh()}>核对中心状态</button>{!attempt.value.submittedAt?<button class="primary" disabled={busy.value||pending.value} onClick={()=>void submit()}>交卷冻结</button>:null}</footer>
  </>}
 </main>
}})
