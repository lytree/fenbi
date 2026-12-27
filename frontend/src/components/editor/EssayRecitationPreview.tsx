// Private S5 excerpts shared across gated dedicated essay surfaces.
import { computed, defineComponent, onBeforeUnmount, ref, type PropType } from 'vue'
import { loadServerSession,ServerRequestError } from '../../shared/api/server-api'
import {essayRequest,type EssayAccess} from '../../features/learning/essay-client'
import {askConfirm} from '../../features/editor/paper-store'
type Source={sourceKind:string;sourceRevision:number;materialGid?:string;paragraphId?:string;field?:string;index?:number;title:string;text:string}
import EssayRecitationCard,{type EssayCard as Card,type EssayCardAction} from './EssayRecitationCard'
type State={cards:Card[];sources:Source[];configRevision:number;serverNow:number}
const sourceKey=(x:Source)=>JSON.stringify([x.sourceKind,x.sourceRevision,x.materialGid??'',x.paragraphId??'',x.field??'',x.index??-1])
export default defineComponent({
 name:'EssayRecitationPreview',props:{recordGid:{type:String,required:true},questionGid:{type:String,required:true},access:{type:String as PropType<EssayAccess>,default:"editor"}},
 setup(p){
  const state=ref<State|null>(null),selected=ref(""),kind=ref('phrase'),excerpt=ref(''),note=ref(''),error=ref(''),notice=ref(''),busy=ref(false)
  const source=computed(()=>state.value?.sources.find(x=>sourceKey(x)===selected.value))
  const bound=loadServerSession();let alive=true
  onBeforeUnmount(()=>{alive=false})
  const current=()=>alive&&!!bound&&loadServerSession()?.token===bound.token&&loadServerSession()?.baseUrl===bound.baseUrl&&loadServerSession()?.accountId===bound.accountId
  const api=async<T,>(suffix='',method?:string,body?:unknown)=>{if(!bound||!current())throw Error('学习空间已切换')
   const result=await essayRequest<T>(bound,p.access,'/'+encodeURIComponent(p.recordGid)+'/recitation/'+encodeURIComponent(p.questionGid)+suffix,
    method?{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)}:undefined);if(!current())throw Error('学习空间已切换');return result}
  const reload=async()=>{state.value=await api<State>();if(!selected.value&&!excerpt.value&&!note.value&&state.value.sources.length)selected.value=sourceKey(state.value.sources[0]);if(selected.value&&!source.value)notice.value='原来源版本已变化，请核对新来源；本地摘录仍保留。'}
  const chooseSource=async(e:Event)=>{const el=e.target as HTMLSelectElement,newKey=el.value;if(newKey===selected.value||busy.value)return;if((excerpt.value||note.value)&&!await askConfirm('切换摘录来源','本地尚未保存的摘录和笔记将保留，必须重新核对新来源。','核对新来源')){el.value=selected.value;return}selected.value=newKey;}
  const run=async(fn:()=>Promise<void>)=>{if(busy.value)return;busy.value=true;error.value='';notice.value=''
   try{await fn()}catch(e){if(e instanceof ServerRequestError&&[401,403,404,503].includes(e.status))state.value=null;error.value=e instanceof Error?e.message:'操作失败'}finally{busy.value=false}}
  const save=()=>void run(async()=>{if(!source.value||!state.value||!excerpt.value.trim())return
   const {title,text,...origin}=source.value;try{await api('','POST',{schemaVersion:1,configRevision:state.value.configRevision,...origin,kind:kind.value,excerpt:excerpt.value,note:note.value})}catch(e){if(e instanceof ServerRequestError&&e.status===409)await reload();throw e}
   await reload();notice.value='摘录已保存，尚未自动加入复习。';excerpt.value='';note.value=''})
  const act=(c:Card,action:EssayCardAction,note='')=>void run(async()=>{try{await api('/'+encodeURIComponent(c.gid)+'/action','POST',{schemaVersion:1,baseRev:c.revision,action,note});await reload();notice.value='复习状态已更新。'}catch(e){if(e instanceof ServerRequestError&&e.status===409)await reload();throw e}})
  return()=>{const s=state.value,src=source.value
   return <section class="essay-study-qa spec-section" aria-label="论点金句摘录">
    <b>论点金句与背诵复习{p.access==="editor"?" · 隔离验证":""}</b>
    <p class="mini-hint">只有交卷后的固定来源支持人工摘录；独立复习队列不自动写入公共背诵工作集。</p>
    {error.value?<p role="alert">{error.value}</p>:null}{notice.value?<p role="status">{notice.value}</p>:null}
    {!s?<button class="ghost sm" disabled={busy.value} onClick={()=>void run(reload)}>读取摘录来源</button>:<>
     <label>来源<select class="field" disabled={busy.value} value={selected.value} onChange={e=>void chooseSource(e)}>
      {!source.value?<option value="" disabled>原来源已变化，请选择并核对</option>:null}{s.sources.map((x,i)=><option value={sourceKey(x)}>{x.title} · {i+1}</option>)}</select></label>
     {src?<><p class="essay-material">{src.text}</p><label>摘录类型<select class="field" disabled={busy.value} value={kind.value} onChange={e=>kind.value=(e.target as HTMLSelectElement).value}><option value="phrase">金句</option><option value="argument">论点</option></select></label>
      <label>人工摘录（逐字引用）<textarea class="field" disabled={busy.value} rows={2} value={excerpt.value} onInput={e=>excerpt.value=(e.target as HTMLTextAreaElement).value}/></label>
      <label>个人笔记（选填）<textarea class="field" disabled={busy.value} rows={2} value={note.value} onInput={e=>note.value=(e.target as HTMLTextAreaElement).value}/></label>
      <button class="primary sm" disabled={busy.value||!excerpt.value.trim()||!src.text.includes(excerpt.value)} onClick={save}>保存摘录</button></>:excerpt.value||note.value?<div role="alert"><p>本地摘录未保存，需重新选择来源。</p><pre>{excerpt.value}</pre><pre>{note.value}</pre></div>:null}
     <button class="ghost sm" disabled={busy.value} onClick={()=>void run(reload)}>重新加载</button>
     <h4>我的摘录（{s.cards.length}）</h4>
     {s.cards.map(c=><EssayRecitationCard key={c.gid} card={c} serverNow={s.serverNow} busy={busy.value} onAction={act}/>)}
    </>}
   </section>}
 },
})