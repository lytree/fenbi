import '../learning/materialEvidence.scss'
import { computed, defineComponent, ref, type PropType } from 'vue'
import type { Question } from '../../types'
import { setQuestionSpec } from '../../store'
import { gradingSpecOf, specObject } from '../../shared/domain/spec'
import { buildEvidence, evidenceStatus, type MaterialEvidence } from '../../shared/domain/materialEvidence'

export default defineComponent({
  name:'MaterialEvidenceEditor',
  props:{question:{type:Object as PropType<Question>,required:true}},
  setup(p){
    const editor=ref<HTMLTextAreaElement>(), open=ref(false), error=ref('')
    const status=computed(()=>evidenceStatus(gradingSpecOf(p.question),p.question.material))
    const patch=(anchor:MaterialEvidence)=>{
      const previous=specObject(gradingSpecOf(p.question))
      if(!previous){error.value='请先修正评分规格 JSON，再编辑依据';return}
      setQuestionSpec(p.question,'gradingSpec',{...previous,materialEvidence:anchor})
      error.value='';open.value=false
    }
    function selected(){
      const el=editor.value
      // HTML textarea normalizes CRLF/CR to LF. Map selection boundaries back
      // to the exact persisted UTF-16 offsets, never search for the quote.
      const material=p.question.material
      if(!el||el.value!==material.replace(/\r\n?/g,'\n')){error.value='材料已变化，请重新打开后标注';return}
      const offsets=[0]
      for(let i=0;i<material.length;i++){
        if(material[i]==='\r'&&material[i+1]==='\n')i++
        offsets.push(i+1)
      }
      const anchor=buildEvidence(material,offsets[el.selectionStart]!,offsets[el.selectionEnd]!)
      if(!anchor){error.value='请选中 1–2000 字的有效原文，材料最长支持 100000 字';return}
      patch(anchor)
    }
    return ()=>p.question.material.trim()||status.value.state!=='none'?<section class="material-evidence-editor">
      <b>材料依据（仅复盘显示）</b>
      {status.value.state==='linked'?<p>{status.value.anchor?.quote}</p>:status.value.state!=='none'?<p role="status">{status.value.state==='stale'?'材料依据已失效，不会定位到其他段落':'材料依据待补'} · 可先发布</p>:<p>可选；按原文选中需要在复盘定位的片段。</p>}
      <div class="v2-line">
        <button type="button" onClick={()=>{open.value=!open.value;error.value=''}} disabled={!p.question.material.trim()}>标注材料依据</button>
        {status.value.state==='linked'||status.value.state==='stale'?<button type="button" onClick={()=>patch({version:1,state:'pending'})}>解除依据（待补）</button>:null}
      </div>
      {open.value?<div><label>选取原文片段<textarea ref={editor} aria-label="材料原文（选取依据）" readonly rows={6} value={p.question.material}/></label><button type="button" onClick={selected}>保存选中依据</button><button type="button" onClick={()=>open.value=false}>取消</button></div>:null}
      {error.value?<p role="alert">{error.value}</p>:null}
    </section>:null
  }
})

