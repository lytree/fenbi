// Private S5 QA only; no ordinary recitation or learning imports.
import { computed, defineComponent, ref, type PropType } from 'vue'
import { loadServerSession } from '../../shared/api/server-api'
import {essayRequest,type EssayAccess} from '../../features/learning/essay-client'
type Source={sourceKind:string;sourceRevision:number;materialGid?:string;paragraphId?:string;field?:string;index?:number;title:string;text:string}
type Card={gid:string;sourceKind:string;kind:string;excerpt:string;note:string;queued:boolean;nextReviewAt:number;reviewCount:number;revision:number}
type State={cards:Card[];sources:Source[];configRevision:number;serverNow:number}
export default defineComponent({
 name:'EssayRecitationPreview',props:{recordGid:{type:String,required:true},questionGid:{type:String,required:true},access:{type:String as PropType<EssayAccess>,default:"editor"}},
 setup(p){
  const state=ref<State|null>(null),selected=ref(0),kind=ref('phrase'),excerpt=ref(''),note=ref(''),error=ref(''),notice=ref(''),busy=ref(false)
  const revealed=ref<string[]>([])
  const source=computed(()=>state.value?.sources[selected.value])
  const api=<T,>(suffix='',method?:string,body?:unknown)=>{const s=loadServerSession();if(!s)throw Error('请先登录测试服务')
   return essayRequest<T>(s,p.access,'/'+encodeURIComponent(p.recordGid)+'/recitation/'+encodeURIComponent(p.questionGid)+suffix,
    method?{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)}:undefined)}
  const reload=async()=>{state.value=await api<State>();if(selected.value>=state.value.sources.length)selected.value=0}
  const run=async(fn:()=>Promise<void>)=>{if(busy.value)return;busy.value=true;error.value='';notice.value=''
   try{await fn()}catch(e){error.value=e instanceof Error?e.message:'操作失败'}finally{busy.value=false}}
  const save=()=>void run(async()=>{if(!source.value||!state.value||!excerpt.value.trim())return
   const {title,text,...origin}=source.value;await api('','POST',{schemaVersion:1,configRevision:state.value.configRevision,...origin,kind:kind.value,excerpt:excerpt.value,note:note.value})
   await reload();notice.value='摘录已保存，尚未自动加入复习。';excerpt.value='';note.value=''})
  const act=(c:Card,action:string)=>void run(async()=>{await api('/'+encodeURIComponent(c.gid)+'/action','POST',{schemaVersion:1,baseRev:c.revision,action})
   revealed.value=revealed.value.filter(x=>x!==c.gid);await reload();notice.value='复习状态已更新。'})
  return()=>{const s=state.value,src=source.value
   return <section class="essay-study-qa spec-section" aria-label="论点金句摘录">
    <b>论点金句与背诵复习{p.access==="editor"?" · 隔离验证":""}</b>
    <p class="mini-hint">只有交卷后的固定来源支持人工摘录；独立复习队列不自动写入公共背诵工作集。</p>
    {error.value?<p role="alert">{error.value}</p>:null}{notice.value?<p role="status">{notice.value}</p>:null}
    {!s?<button class="ghost sm" disabled={busy.value} onClick={()=>void run(reload)}>读取摘录来源</button>:<>
     <label>来源<select class="field" value={selected.value} onChange={e=>{selected.value=Number((e.target as HTMLSelectElement).value);excerpt.value=''}}>
      {s.sources.map((x,i)=><option value={i}>{x.title} · {i+1}</option>)}</select></label>
     {src?<><p class="essay-material">{src.text}</p><label>摘录类型<select class="field" value={kind.value} onChange={e=>kind.value=(e.target as HTMLSelectElement).value}><option value="phrase">金句</option><option value="argument">论点</option></select></label>
      <label>人工摘录（逐字引用）<textarea class="field" rows={2} value={excerpt.value} onInput={e=>excerpt.value=(e.target as HTMLTextAreaElement).value}/></label>
      <label>个人笔记（选填）<textarea class="field" rows={2} value={note.value} onInput={e=>note.value=(e.target as HTMLTextAreaElement).value}/></label>
      <button class="primary sm" disabled={busy.value||!excerpt.value.trim()||!src.text.includes(excerpt.value)} onClick={save}>保存摘录</button></>:null}
     <button class="ghost sm" disabled={busy.value} onClick={()=>void run(reload)}>重新加载</button>
     <h4>我的摘录（{s.cards.length}）</h4>
     {s.cards.map(c=>{const due=c.queued&&c.nextReviewAt<=s.serverNow,show=!due||revealed.value.includes(c.gid)
       return <div class="spec-section" key={c.gid}><b>{c.kind==='phrase'?'金句':'论点'}</b><small> · {c.sourceKind==='grading_report'?'批改建议':c.sourceKind==='confirmed_comment'?'人工评语':'冻结材料'} · v{c.revision}</small>
        {show?<p>{c.excerpt}</p>:<button class="ghost sm" onClick={()=>revealed.value=[...revealed.value,c.gid]}>显示摘录</button>}
        {show&&c.note?<p>{c.note}</p>:null}
        {!c.queued?<button class="ghost sm" disabled={busy.value} onClick={()=>act(c,'queue')}>加入复习</button>:due?<div>
          <button class="ghost sm" disabled={busy.value||!show} onClick={()=>act(c,'again')}>再练一次</button>
          <button class="primary sm" disabled={busy.value||!show} onClick={()=>act(c,'known')}>已记住</button></div>:<p>已完成本轮 · 复习次数 {c.reviewCount}</p>}
       </div>})}
    </>}
   </section>}
 },
})