// Shared manual excerpt card for both per-question and cross-attempt due review.
import {defineComponent,ref,watch,type PropType} from 'vue'
export type EssayCard={gid:string;recordGid?:string;questionGid?:string;sourceKind:string;kind:string;excerpt:string;note:string;queued:boolean;nextReviewAt:number;reviewCount:number;revision:number}
export type EssayCardAction='queue'|'known'|'again'|'note'
export default defineComponent({
 name:'EssayRecitationCard',
 props:{card:{type:Object as PropType<EssayCard>,required:true},serverNow:{type:Number,required:true},busy:Boolean,allowNoteEdit:{type:Boolean,default:true},
   onAction:{type:Function as PropType<(c:EssayCard,action:EssayCardAction,note?:string)=>void|Promise<void>>,required:true}},
 setup(p){
  const revealed=ref(false),editing=ref(false),note=ref(''),noteBase=ref<EssayCard|null>(null)
  watch(()=>p.card.gid,()=>{revealed.value=false;editing.value=false;noteBase.value=null})
  watch(()=>p.card.revision,()=>{revealed.value=false;if(editing.value&&p.card.note===note.value){editing.value=false;noteBase.value=null}})
  const start=()=>{note.value=p.card.note;noteBase.value={...p.card};editing.value=true}
  const save=()=>{if(noteBase.value)void p.onAction(noteBase.value,'note',note.value)}
  return()=>{const c=p.card, due=c.queued&&c.nextReviewAt<=p.serverNow,show=!due||revealed.value
   return <div class="essay-recitation-card spec-section">
    <b>{c.kind==='phrase'?'金句':'论点'}</b><small> · {c.sourceKind==='grading_report'?'批改建议':c.sourceKind==='confirmed_comment'?'人工评语':'冻结材料'} · v{c.revision}</small>
    {show?<p class="essay-material">{c.excerpt}</p>:<button class="ghost sm" onClick={()=>revealed.value=true}>显示摘录</button>}
    {show&&c.note?<p class="essay-material">{c.note}</p>:null}
    {editing.value?<><label>个人笔记<textarea class="field" maxlength={4000} rows={3} value={note.value} disabled={p.busy} onInput={e=>note.value=(e.target as HTMLTextAreaElement).value}/></label>
      {noteBase.value?.revision!==c.revision?<div role="alert"><p>另一端已更新：{c.note||'（空白）'}。本地笔记仍保留。</p><button class="ghost sm" disabled={p.busy} onClick={()=>noteBase.value={...c}}>核对并采用当前版本</button></div>:null}
      <div class="essay-study-actions"><button class="ghost sm" disabled={p.busy} onClick={()=>{editing.value=false;noteBase.value=null}}>取消笔记编辑</button><button class="primary sm" disabled={p.busy||noteBase.value?.revision!==c.revision||note.value===c.note} onClick={save}>保存笔记</button></div>
    </>:show&&p.allowNoteEdit?<button class="ghost sm" disabled={p.busy} onClick={start}>编辑个人笔记</button>:null}
    {!c.queued?<button class="ghost sm" disabled={p.busy||editing.value} onClick={()=>p.onAction(c,'queue')}>加入复习</button>:due?<div class="essay-study-actions">
       <button class="ghost sm" disabled={p.busy||!show||editing.value} onClick={()=>p.onAction(c,'again')}>再练一次</button>
       <button class="primary sm" disabled={p.busy||!show||editing.value} onClick={()=>p.onAction(c,'known')}>已记住</button>
    </div>:<p>已完成本轮 · 复习次数 {c.reviewCount} · 下次 {new Date(c.nextReviewAt).toLocaleString()}</p>}
   </div>
  }
 },
})
