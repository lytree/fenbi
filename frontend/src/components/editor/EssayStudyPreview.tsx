// Dedicated essay study panel: versioned manual notes, explicit consent, no automatic external call or merge.
import { defineComponent, onBeforeUnmount, ref, type PropType } from 'vue'
import { loadServerSession, ServerRequestError } from '../../shared/api/server-api'
import {essayRequest,type EssayAccess} from '../../features/learning/essay-client'
import {askConfirm} from '../../features/editor/paper-store'
type Ref={materialGid:string;paragraphId:string}
type Selection={reference:Ref;tag:string;note:string}
type Outline={id:string;title:string;text:string;references:Ref[]}
type Document={selections:Selection[];outline:Outline[]}
type Material={gid:string;title:string;paragraphs:{id:string;text:string}[]}
type Loaded={revision:number;configRevision:number;document:Document;materials:Material[];suggestedMaterialGids:string[];aiDispatchEnabled?:boolean}
type Preview={targetService:string;model:string;configured:boolean;fingerprint:string;requiresExplicitConsent:boolean;dispatchEnabled:boolean;previewToken?:string;materialSelections?:Ref[];draftRev?:number}
const same=(a:Ref,b:Ref)=>a.materialGid===b.materialGid&&a.paragraphId===b.paragraphId
const val=(e:Event)=>(e.target as HTMLInputElement).value
export default defineComponent({
 name:'EssayStudyPreview',props:{recordGid:{type:String,required:true},questionGid:{type:String,required:true},access:{type:String as PropType<EssayAccess>,default:"editor"}},
 setup(p){
  const state=ref<Loaded|null>(null),dirty=ref(false),busy=ref(false),error=ref(''),notice=ref(''),preview=ref<Preview|null>(null)
  const remote=ref<Loaded|null>(null)
  const bound=loadServerSession()
  let alive=true
  onBeforeUnmount(()=>{alive=false})
  const current=()=>alive&&!!bound&&loadServerSession()?.token===bound.token&&loadServerSession()?.baseUrl===bound.baseUrl&&loadServerSession()?.accountId===bound.accountId
  const api=async <T,>(suffix='',method?:string,body?:unknown)=>{if(!bound||!current())throw Error('学习空间已切换')
   const result=await essayRequest<T>(bound,p.access,'/'+encodeURIComponent(p.recordGid)+'/study/'+encodeURIComponent(p.questionGid)+suffix,
    method?{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)}:undefined);if(!current())throw Error('学习空间已切换');return result}
  const op=async(fn:()=>Promise<void>)=>{if(busy.value)return;busy.value=true;error.value='';notice.value=''
   try{await fn()}catch(e){error.value=e instanceof Error?e.message:'操作失败'}finally{busy.value=false}}
  const suggestions=ref<string[]>([])
  const change=()=>{dirty.value=true;preview.value=null;suggestions.value=[]}
  const adopt=(next:Loaded)=>{state.value=next;dirty.value=false;remote.value=null;preview.value=null;suggestions.value=[]}
  const load=()=>void op(async()=>{
   if(dirty.value&&!await askConfirm('重载材料笔记','本地未保存内容将被放弃，仅加载服务器版本。','确认重载'))return
   adopt(await api<Loaded>())
  })
  const inspectRemote=()=>void op(async()=>{
   const next=await api<Loaded>(),s=state.value
   if(!s||!dirty.value){adopt(next);return}
   if(next.revision===s.revision&&next.configRevision===s.configRevision){notice.value='服务器版本未改变。';return}
   remote.value=next;preview.value=null;suggestions.value=[];notice.value='服务器已有其他版本，本地草稿保持不变。'
  })
  const rebase=()=>void op(async()=>{
   const s=state.value,r=remote.value;if(!s||!r||!dirty.value)return
   if(s.configRevision!==r.configRevision){error.value='冻结配置不同，不能覆盖';return}
   if(!await askConfirm('核对材料笔记','确认保留本地内容，基于所显示的服务器版本重新保存？不会自动写入。','保留本地'))return
   const latest=await api<Loaded>()
   if(latest.revision!==r.revision||latest.configRevision!==r.configRevision){remote.value=latest;notice.value='服务器版本再次变化，请重新核对。';return}
   s.revision=latest.revision;remote.value=null;preview.value=null;notice.value='已重新绑定服务器版本，请再次明确保存。'
  })
  const save=()=>void op(async()=>{const s=state.value;if(!s||remote.value)return
   const base=s.revision,doc=JSON.parse(JSON.stringify(s.document)) as Document
   try{const result=await api<{revision:number}>('','PUT',{schemaVersion:1,configRevision:s.configRevision,baseRev:base,document:doc})
    s.revision=result.revision;dirty.value=false;remote.value=null;preview.value=null;notice.value='人工材料笔记已保存。'
   }catch(e){if(e instanceof ServerRequestError&&e.status===409){
     const next=await api<Loaded>()
     if(next.configRevision===s.configRevision&&next.revision===base+1&&JSON.stringify(next.document)===JSON.stringify(doc)){adopt(next);notice.value='服务器已核对收到相同笔记。';return}
     remote.value=next;preview.value=null;suggestions.value=[]
    }throw e}
  })
  const requestPreview=()=>void op(async()=>{const s=state.value;if(!s||dirty.value||remote.value||s.revision<1)return
   preview.value=await api<Preview>('/ai-preview','POST',{schemaVersion:1,configRevision:s.configRevision,baseRev:s.revision,action:'outline_review'})})
  const dispatch=()=>void op(async()=>{
   const s=state.value,v=preview.value;if(!s||dirty.value||remote.value||!v?.dispatchEnabled||!v.previewToken)return
   const revision=s.revision,configRevision=s.configRevision
   if(!await askConfirm('确认获取材料建议','仅将所列材料段落、人工笔记和提纲发送至 '+v.targetService+' / '+v.model+'，不含作答或评分参考。','确认发送'))return
   if(!current()||preview.value!==v||state.value!==s||dirty.value||remote.value||s.revision!==revision||s.configRevision!==configRevision)return
   preview.value=null
   const result=await api<{suggestions:string[];draftRev:number}>('/ai-dispatch','POST',{schemaVersion:1,configRevision,baseRev:revision,action:'outline_review',previewToken:v.previewToken,confirmed:true})
   const latest=await api<Loaded>()
   if(!current()||dirty.value||state.value!==s||result.draftRev!==revision||latest.revision!==revision||latest.configRevision!==configRevision){
    suggestions.value=[];if(dirty.value)remote.value=latest;else adopt(latest);notice.value='笔记版本已变化，迟到建议未采用。';return
   }
   suggestions.value=result.suggestions
  })
  const toggle=(id:Ref)=>{const s=state.value;if(!s||busy.value)return;const i=s.document.selections.findIndex(x=>same(x.reference,id))
   if(i>=0){s.document.selections.splice(i,1);for(const n of s.document.outline)n.references=n.references.filter(r=>!same(r,id))}
   else s.document.selections.push({reference:id,tag:'',note:''});change()}
  const move=(i:number,step:number)=>{const a=state.value?.document.selections;if(busy.value||!a||i+step<0||i+step>=a.length)return;const prev=a[i];a[i]=a[i+step];a[i+step]=prev;change()}
  return()=>{const s=state.value
   return <section class="essay-study-qa spec-section" aria-label="人工材料拆解">
   <b>人工材料拆解与提纲{p.access==="editor"?" · 隔离验证":""}</b>
   <p class="mini-hint">严格整卷模拟交卷前服务器拒绝；练习按已冻结材料操作，笔记不计分。</p>
   {error.value?<p role="alert">{error.value}</p>:null}{notice.value?<p role="status">{notice.value}</p>:null}
   {!s?<button class="ghost sm" disabled={busy.value} onClick={load}>读取材料</button>:<>
    <div>已保存 v{s.revision}{dirty.value?' · 未保存':''}</div>
    {remote.value?<div class="essay-conflict" role="alert"><b>另一端已更新至 v{remote.value.revision}</b><p>服务器选段及笔记（本地内容仍保留）</p>
      {remote.value.document.selections.map((x,i)=><p key={i}>{x.reference.materialGid} / {x.reference.paragraphId}：{x.tag} {x.note}</p>)}
      {remote.value.document.outline.map(x=><p key={x.id}>{x.title}：{x.text}</p>)}<button class="ghost sm" disabled={busy.value} onClick={rebase}>核对后保留本地版本</button></div>:null}
    <div class="essay-study-grid">
     <section><b>材料段落</b>{s.materials.map(m=><div class="spec-section" key={m.gid}>
      <b>{m.title}{s.suggestedMaterialGids.includes(m.gid)?'（预选）':''}</b>
      {m.paragraphs.map((para,i)=><div key={para.id}><p>{i+1}. {para.text}</p>
       <button class="ghost sm" aria-pressed={s.document.selections.some(x=>same(x.reference,{materialGid:m.gid,paragraphId:para.id}))}
        disabled={busy.value} onClick={()=>toggle({materialGid:m.gid,paragraphId:para.id})}>{s.document.selections.some(x=>same(x.reference,{materialGid:m.gid,paragraphId:para.id}))?'取消选择':'选择段落'}</button>
      </div>)}
     </div>)}</section>
     <section><b>人工选段与笔记</b>
      {s.document.selections.map((sel,i)=><div class="spec-section" key={sel.reference.materialGid+':'+sel.reference.paragraphId}>
       <p>{s.materials.find(m=>m.gid===sel.reference.materialGid)?.paragraphs.find(x=>x.id===sel.reference.paragraphId)?.text}</p>
       <label>标签（选填）<input class="field" disabled={busy.value} value={sel.tag} onInput={e=>{sel.tag=val(e);change()}} /></label>
       <label>拆解笔记<textarea class="field" disabled={busy.value} rows={2} value={sel.note} onInput={e=>{sel.note=val(e);change()}} /></label>
       <div><button class="ghost sm" disabled={busy.value||i===0} onClick={()=>move(i,-1)}>上移</button><button class="ghost sm" disabled={busy.value||i===s.document.selections.length-1} onClick={()=>move(i,1)}>下移</button></div>
      </div>)}
      <b>提纲</b>{s.document.outline.map((n,i)=><div class="spec-section" key={n.id}>
       <label>标题<input class="field" disabled={busy.value} value={n.title} onInput={e=>{n.title=val(e);change()}} /></label>
       <label>内容<textarea class="field" disabled={busy.value} rows={3} value={n.text} onInput={e=>{n.text=val(e);change()}} /></label>
       <span>引用已选段落</span>{s.document.selections.map((sel,j)=><label key={j}><input type="checkbox" disabled={busy.value} checked={n.references.some(r=>same(r,sel.reference))}
        onChange={e=>{if((e.target as HTMLInputElement).checked)n.references.push({...sel.reference});else n.references=n.references.filter(r=>!same(r,sel.reference));change()}} />第 {j+1} 个选段</label>)}
       <button class="ghost sm" disabled={busy.value} onClick={()=>{s.document.outline.splice(i,1);change()}}>删除提纲</button>
      </div>)}
      <button class="ghost sm" disabled={busy.value} onClick={()=>{s.document.outline.push({id:crypto.randomUUID(),title:'',text:'',references:[]});change()}}>添加提纲项</button>
     </section>
    </div>
    <div class="essay-study-actions"><button class="ghost sm" disabled={busy.value} onClick={inspectRemote}>核对服务器版本</button><button class="ghost sm" disabled={busy.value} onClick={load}>{dirty.value?'放弃未保存并重载':'重新加载'}</button>
     <button class="primary sm" disabled={busy.value||!dirty.value||!!remote.value} onClick={save}>保存人工提纲</button>
     <button class="ghost sm" disabled={busy.value||dirty.value||!!remote.value||s.revision<1} onClick={requestPreview}>按需 AI 预检</button></div>
    {preview.value?<div><p role="status">目标：{preview.value.targetService||'未配置'} · {preview.value.model||'未配置模型'}。仅预检，未发送任何材料；后续需逐次授权。</p>
      {!!preview.value.dispatchEnabled?<><p>发送范围：{preview.value.materialSelections?.length??0} 个已引用段落、当前人工笔记及提纲；不发送作答、参考答案或量表。建议不会自动保存。</p>
       <button class="ghost sm" disabled={busy.value||dirty.value} onClick={dispatch}>确认发送并获取建议</button></>:null}</div>:null}
    {suggestions.value.length?<div role="status"><b>AI 建议（未保存、不评分）</b><ul>{suggestions.value.map(s=><li>{s}</li>)}</ul></div>:null}
   </>}
   </section>}
 },
})