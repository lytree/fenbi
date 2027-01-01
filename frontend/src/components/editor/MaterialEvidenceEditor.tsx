import '../learning/materialEvidence.scss'
import { computed, defineComponent, ref, type PropType } from 'vue'
import type { Question } from '../../types'
import { setQuestionSpec } from '../../store'
import { gradingSpecOf, specObject } from '../../shared/domain/spec'
import { buildEvidence, evidenceRefs, evidenceV2, type EvidenceRef } from '../../shared/domain/materialEvidence'

export default defineComponent({
  name:'MaterialEvidenceEditor',
  props:{question:{type:Object as PropType<Question>,required:true}},
  setup(p){
    const editor=ref<HTMLTextAreaElement>(), open=ref(false), error=ref(''), target=ref<string|null>(null)
    const refs=computed(()=>evidenceRefs(gradingSpecOf(p.question),p.question.material))
    const patch=(next:EvidenceRef[])=>{
      const previous=specObject(gradingSpecOf(p.question))
      if(!previous){error.value='请先修正评分规格 JSON，再编辑依据';return}
      setQuestionSpec(p.question,'gradingSpec',{...previous,materialEvidence:evidenceV2(next)})
      error.value='';open.value=false;target.value=null
    }
    function begin(id:string|null){target.value=id;open.value=true;error.value=''}
    function selected(){
      const el=editor.value
      const material=p.question.material
      if(!el||el.value!==material.replace(/\r\n?/g,'\n')){error.value='材料已变化，请重新打开后标注';return}
      const offsets=[0]
      for(let i=0;i<material.length;i++){
        if(material[i]==='\r'&&material[i+1]==='\n')i++
        offsets.push(i+1)
      }
      const anchor=buildEvidence(material,offsets[el.selectionStart]!,offsets[el.selectionEnd]!)
      if(anchor?.state!=='linked'){error.value='请选中 1–2000 字的有效原文，材料最长支持 100000 字';return}
      // Avoid duplicate live references to exactly the same range on this question.
      if(refs.value.some(r=>r.id!==target.value&&r.state==='linked'&&r.start===anchor.start&&r.end===anchor.end)){
        error.value='此片段已标注';return
      }
      const {version,...value}=anchor
      const id=target.value??('ref-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,12))
      const next:EvidenceRef={id,...value}
      if(target.value){if(!refs.value.some(r=>r.id===id)){error.value='此依据已变化，请重试';return}
        patch(refs.value.map(r=>r.id===id?next:r))}
      else {if(refs.value.length>=64){error.value='每题最多 64 处依据';return};patch([...refs.value,next])}
    }
    function release(id:string){patch(refs.value.map(r=>r.id===id?{id,state:'pending'}:r))}
    return ()=>p.question.material.trim()||refs.value.length?<section class="material-evidence-editor" aria-label="材料依据" data-field="material-evidence" tabindex={-1}>
      <b>材料依据（仅复盘显示）</b>
      {refs.value.length?<p role="status">{refs.value.filter(r=>r.state==='linked').length} 处有效 · {refs.value.filter(r=>r.state==='stale').length} 处失效 · {refs.value.filter(r=>r.state==='pending').length} 处待补</p>:<p>可选；按原文选中需要在复盘定位的片段。</p>}
      {refs.value.map((r,i)=><div key={r.id} class="material-evidence-entry" data-evidence-id={r.id} data-evidence-state={r.state}>
        <b>依据 {i+1} · {r.state==='linked'?'有效':r.state==='stale'?'材料依据已失效，不会定位到其他段落':'材料依据待补'}</b>
        {r.state!=='pending'?<p>{r.quote}</p>:null}
        <button type="button" onClick={()=>begin(r.id)} disabled={!p.question.material.trim()}>{r.state==='pending'?'补录此处依据':'重新标注此处依据'}</button>
        {r.state!=='pending'?<button type="button" onClick={()=>release(r.id)}>解除此处依据（待补）</button>:null}
      </div>)}
      <div class="v2-line">
        <button type="button" onClick={()=>begin(null)} disabled={!p.question.material.trim()||refs.value.length>=64}>标注材料依据</button>
        {refs.value.some(r=>r.state==='stale')?<button type="button" onClick={()=>patch(refs.value.map(r=>r.state==='stale'?{id:r.id,state:'pending'}:r))}>解除本题全部失效依据</button>:null}
      </div>
      {open.value?<div><label>选取原文片段<textarea ref={editor} aria-label="材料原文（选取依据）" readonly rows={6} value={p.question.material}/></label><button type="button" onClick={selected}>保存选中依据</button><button type="button" onClick={()=>{open.value=false;target.value=null}}>取消</button></div>:null}
      {error.value?<p role="alert">{error.value}</p>:null}
    </section>:null
  }
})