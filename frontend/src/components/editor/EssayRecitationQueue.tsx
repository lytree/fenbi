import {defineComponent,onBeforeUnmount,ref,type PropType} from 'vue'
import {loadServerSession,ServerRequestError} from '../../shared/api/server-api'
import {essayRequest} from '../../features/learning/essay-client'
import EssayRecitationCard,{type EssayCard,type EssayCardAction} from './EssayRecitationCard'
type Entry={card:EssayCard&{recordGid:string;questionGid:string};paperName:string;mode:string;position:number}
type Page={schemaVersion:1;serverNow:number;totalDue:number;hasMore:boolean;next:{afterDue:number;afterGid:string}|null;entries:Entry[]}
export default defineComponent({
 name:'EssayRecitationQueue',props:{onOpenRecord:Function as PropType<(gid:string)=>void>},
 setup(p){
  const page=ref<Page|null>(null),entries=ref<Entry[]>([]),busy=ref(false),error=ref(''),notice=ref('')
  const bound=loadServerSession();let alive=true
  onBeforeUnmount(()=>{alive=false})
  const current=()=>alive&&bound&&loadServerSession()?.token===bound.token&&loadServerSession()?.baseUrl===bound.baseUrl&&loadServerSession()?.accountId===bound.accountId
  const api=async<T,>(suffix:string,init?:RequestInit)=>{if(!bound||!current())throw Error('学习空间已切换');const result=await essayRequest<T>(bound,'client',suffix,init);if(!current())throw Error('学习空间已切换');return result}
  const fetchPage=async(append=false)=>{
   const params=new URLSearchParams({limit:'30'})
   if(append&&page.value?.next){params.set('afterDue',String(page.value.next.afterDue));params.set('afterGid',page.value.next.afterGid)}
   const next=await api<Page>('/recitation-queue?'+params)
   if(next.schemaVersion!==1||!Array.isArray(next.entries)||next.entries.length>30)throw Error('复习队列版本不兼容')
   const combined=append?[...entries.value,...next.entries]:next.entries
   entries.value=[...new Map(combined.map(x=>[x.card.gid,x])).values()];page.value=next
  }
  const run=async(fn:()=>Promise<void>)=>{if(busy.value)return;busy.value=true;error.value='';notice.value='';try{await fn()}catch(e){
   if(e instanceof ServerRequestError&&[401,403,503].includes(e.status)){page.value=null;entries.value=[]}
   error.value=e instanceof Error?e.message:'复习操作失败'
  }finally{busy.value=false}}
  const act=(card:EssayCard,action:EssayCardAction,note='')=>run(async()=>{
   if(!card.recordGid||!card.questionGid)return
   try{await api('/'+encodeURIComponent(card.recordGid)+'/recitation/'+encodeURIComponent(card.questionGid)+'/'+encodeURIComponent(card.gid)+'/action',
    {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({schemaVersion:1,baseRev:card.revision,action,note})})
    await fetchPage();notice.value='专用复习状态已更新。'
   }catch(e){if(e instanceof ServerRequestError&&e.status===409){await fetchPage();notice.value='另一端已更新复习状态，请核对最新记录。'}throw e}
  })
  return()=> <section class="spec-section essay-review-queue" aria-label="申论到期复习">
   <b>申论论点金句 · 到期复习</b><p class="mini-hint">仅本人已交卷的摘录；与普通背诵工作集分开。</p>
   <button class="ghost sm" disabled={busy.value} onClick={()=>void run(()=>fetchPage())}>{page.value?'刷新到期复习':'读取到期复习'}</button>
   {error.value?<p role="alert">{error.value}</p>:null}{notice.value?<p role="status">{notice.value}</p>:null}
   {page.value?<><p>服务端到期 {page.value.totalDue} 张 · 已加载 {entries.value.length} 张</p>
     {entries.value.map(x=><article key={x.card.gid} class="essay-review-entry"><h4>{x.paperName||'申论答卷'} · {x.mode==='simulation'?'整卷':'专项'} · 第 {x.position+1} 题</h4>
       <EssayRecitationCard card={x.card} serverNow={page.value!.serverNow} busy={busy.value} allowNoteEdit={false} onAction={act}/>
       <button class="ghost sm" disabled={busy.value} onClick={()=>p.onOpenRecord?.(x.card.recordGid)}>查看来源答卷</button></article>)}
     {!entries.value.length?<p>当前没有到期摘录</p>:null}
     {page.value.hasMore&&page.value.next?<button class="ghost sm" disabled={busy.value} onClick={()=>void run(()=>fetchPage(true))}>加载更多到期摘录</button>:null}
   </>:null}
  </section>
 }
})
