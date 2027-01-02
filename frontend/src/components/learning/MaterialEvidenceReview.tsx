import './materialEvidence.scss'
import { defineComponent, nextTick, ref, computed } from 'vue'
import { verifiedEvidence } from '../../shared/domain/materialEvidence'

/** Only invoked by immutable record review, never by active AnswerBlock. */
export default defineComponent({
  name:'MaterialEvidenceReview',
  props:{material:{type:String,required:true},grading:{required:false},snapshot:{type:Boolean,required:true}},
  setup(p){
    const dialog=ref<HTMLDialogElement>(),mark=ref<HTMLElement>(),active=ref('')
    const valid=computed(()=>p.snapshot?verifiedEvidence(p.grading,p.material):[])
    const selected=computed(()=>valid.value.find(r=>r.id===active.value)??valid.value[0])
    const locate=(id:string)=>{if(!valid.value.some(r=>r.id===id))return;active.value=id;dialog.value?.showModal();void nextTick(()=>mark.value?.scrollIntoView?.({block:'center'}))}
    return ()=>valid.value.length&&selected.value?<section class="material-evidence-review">
      <b>出题人标注的依据</b>
      {valid.value.map(r=><div key={r.id}><p>{r.quote}</p><button type="button" class="ghost" onClick={()=>locate(r.id)}>定位材料原文</button></div>)}
      <dialog ref={dialog} class="material-evidence-dialog" aria-label="材料依据原文"><header><b>材料原文 · 标注位置</b><button type="button" onClick={()=>dialog.value?.close()}>关闭</button></header>
        <div class="material-evidence-source">{p.material.slice(0,selected.value.start)}<mark ref={mark}>{selected.value.quote}</mark>{p.material.slice(selected.value.end)}</div>
      </dialog>
    </section>:null
  }
})