// QA-only standalone catalog. Unimported by production editor and learning entry.
import { computed, defineComponent, onMounted, ref } from 'vue'
import { loadServerSession, request } from '../../shared/api/server-api'
import EssayAttemptPreview from './EssayAttemptPreview'
type Paper={paperGid:string;name:string;publishedRevision:number;durationMinutes:number;questions:{questionGid:string;position:number;kind:string;fullCentipoints:number}[]}
type Attempt={recordGid:string;paperGid:string;name:string;mode:string;state:string;startedAt:number;deadlineAt:number;revision:number}
type Catalog={papers:Paper[];attempts:Attempt[];serverNow:number}
type Start={paperGid:string;publishedRevision:number;clientStartId:string;mode:string;questionGids:string[]}
export default defineComponent({
 name:'EssayCatalogPreview',
 setup(){
  const catalog=ref<Catalog|null>(null),selected=ref(''),mode=ref('simulation'),ids=ref<string[]>([]),record=ref(''),busy=ref(false),error=ref(''),pending=ref<Start|null>(null)
  const paper=computed(()=>catalog.value?.papers.find(p=>p.paperGid===selected.value))
  const session=()=>{const s=loadServerSession();if(!s)throw Error('请先登录测试服务');return s}
  const key=()=>{const s=session();return 'fenbi-essay-preview-start:'+JSON.stringify([s.baseUrl,s.accountId||s.identifier])}
  const api=<T,>(path:string,body?:Start)=>request<T>(session(),'/v1/editor/essay-attempts'+path,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:undefined)
  const run=async(fn:()=>Promise<void>)=>{if(busy.value)return;busy.value=true;error.value=''
   try{await fn()}catch(e){error.value=e instanceof Error?e.message:'操作失败'}finally{busy.value=false}}
  const reload=async()=>{catalog.value=await api<Catalog>('/catalog');if(!paper.value&&!pending.value){selected.value=catalog.value.papers[0]?.paperGid??'';ids.value=[]}}
  onMounted(()=>void run(async()=>{try{const x=sessionStorage.getItem(key());if(x)pending.value=JSON.parse(x) as Start}catch{}await reload()}))
  const start=()=>void run(async()=>{
   if(!pending.value){const p=paper.value;if(!p||(mode.value==='practice'&&!ids.value.length))return
    pending.value={paperGid:p.paperGid,publishedRevision:p.publishedRevision,clientStartId:crypto.randomUUID(),mode:mode.value,questionGids:mode.value==='simulation'?[]:[...ids.value]}
    // Retry the exact same id+request after refresh/lost receipt; no answer or reference content stored.
    sessionStorage.setItem(key(),JSON.stringify(pending.value))
   }
   const result=await api<{recordGid:string}>('',pending.value)
   sessionStorage.removeItem(key());pending.value=null;record.value=result.recordGid
  })
  return()=>record.value?<main class="essay-attempt-preview"><button class="ghost sm" onClick={()=>{record.value='';void run(reload)}}>返回专用申论目录</button><EssayAttemptPreview key={record.value} recordGid={record.value}/></main>:
   <main class="essay-attempt-preview"><header><b>申论 · 专用隔离目录</b><small>正式入口未开放</small></header>
    {error.value?<p role="alert">{error.value}</p>:null}
    <button class="ghost sm" disabled={busy.value} onClick={()=>void run(reload)}>刷新目录</button>
    {catalog.value?<><section class="spec-section"><b>选择已发布配置</b>
      <select class="field" aria-label="申论试卷" disabled={!!pending.value} value={selected.value} onChange={e=>{selected.value=(e.target as HTMLSelectElement).value;ids.value=[]}}>
       {catalog.value.papers.map(p=><option value={p.paperGid}>{p.name} · 配置 v{p.publishedRevision}</option>)}</select>
      <label>训练方式<select class="field" disabled={!!pending.value} value={mode.value} onChange={e=>mode.value=(e.target as HTMLSelectElement).value}>
       <option value="simulation">整卷模拟（严格限时）</option><option value="practice">专项练习（自选题目）</option></select></label>
      {paper.value?<p>{paper.value.questions.length} 题 · 模拟 {paper.value.durationMinutes} 分钟</p>:null}
      {mode.value==='practice'?paper.value?.questions.map(q=><label key={q.questionGid}><input type="checkbox" disabled={!!pending.value} checked={ids.value.includes(q.questionGid)}
       onChange={e=>{ids.value=(e.target as HTMLInputElement).checked?[...ids.value,q.questionGid]:ids.value.filter(x=>x!==q.questionGid)}}/>第 {q.position+1} 题 · {q.kind} · {q.fullCentipoints/100} 分</label>):null}
      {pending.value?<p>上一启动请求未确认；只允许重发同一请求，避免创建重复答卷。</p>:null}
      <button class="primary sm" disabled={busy.value||(!pending.value&&(!paper.value||mode.value==='practice'&&!ids.value.length))} onClick={start}>{pending.value?'重试同一开考请求':'开始训练'}</button>
     </section><section class="spec-section"><b>继续作答 / 历史提交</b>
      {catalog.value.attempts.length?catalog.value.attempts.map(a=><div class="spec-section" key={a.recordGid}>
       <b>{a.name}</b><p>{a.mode==='simulation'?'整卷模拟':'专项练习'} · {new Date(a.startedAt).toLocaleString()} · {a.state==='submitted'?'已交卷':a.deadlineAt&&a.deadlineAt<=catalog.value!.serverNow?'待服务端冻结确认':a.state==='locked'?'已锁定':'继续作答'}</p>
       <button class="ghost sm" onClick={()=>record.value=a.recordGid}>{a.state==='submitted'?'查看答卷':'恢复尝试'}</button></div>):<p>暂无申论尝试</p>}
     </section></>:null}
   </main>
 },
})