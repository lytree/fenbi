import './materialEvidence.scss'
import { defineComponent, nextTick, ref, computed } from 'vue'
import { evidenceStatus } from '../../shared/domain/materialEvidence'

/** Only invoked by immutable record review, never by active AnswerBlock. */
export default defineComponent({
  name:'MaterialEvidenceReview',
  props:{material:{type:String,required:true},grading:{required:false},snapshot:{type:Boolean,required:true}},
  setup(p){
    const dialog=ref<HTMLDialogElement>(),mark=ref<HTMLElement>()
    const state=computed(()=>p.snapshot?evidenceStatus(p.grading,p.material):{state:'none' as const,anchor:undefined})
    const locate=()=>{if(state.value.state!=='linked')return;dialog.value?.showModal();void nextTick(()=>mark.value?.scrollIntoView?.({block:'center'}))}
    return ()=>state.value.state==='linked'&&state.value.anchor?<section class="material-evidence-review">
      <b>出题人标注的依据</b><p>{state.value.anchor.quote}</p><button type="button" class="ghost" onClick={locate}>定位材料原文</button>
      <dialog ref={dialog} class="material-evidence-dialog" aria-label="材料依据原文"><header><b>材料原文 · 标注位置</b><button type="button" onClick={()=>dialog.value?.close()}>关闭</button></header>
        <div class="material-evidence-source">{p.material.slice(0,state.value.anchor.start)}<mark ref={mark}>{state.value.anchor.quote}</mark>{p.material.slice(state.value.anchor.end)}</div>
      </dialog>
    </section>:null
  }
})

