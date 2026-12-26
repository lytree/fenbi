import {defineComponent,ref,computed,type PropType} from 'vue'
import type {SignedGroup} from '../../features/learning/contrast-study'
import {makeStudyFoldRequest,type StudyFoldRef} from '../../features/learning/study-export-client'
import StudyExportPanel from './StudyExportPanel'

interface Selected {ref:StudyFoldRef;word:string;label:string}
const groupKey=(g:SignedGroup['group'])=>JSON.stringify([g.source,g.groupGid,g.contentRev,g.contentHash])
const refKey=(r:StudyFoldRef)=>JSON.stringify([r.source,r.groupGid,r.wordId])
const label=(g:SignedGroup['group'])=>(g.path.join(' / ')||g.library)+' · v'+g.contentRev
export default defineComponent({
 name:'FoldStudySelection',
 props:{enabled:Boolean,groups:{type:Array as PropType<SignedGroup[]>,required:true},initialGroup:{type:String}},
 emits:['close'],
 setup(props,{emit}){
  const selected=ref<Selected[]>([]),groupId=ref(props.initialGroup||props.groups[0]?.group.groupGid||''),requestRefs=ref<StudyFoldRef[]>(),
    note=ref(''),resume=ref<string>()
  const group=computed(()=>props.groups.find(g=>g.group.groupGid===groupId.value)?.group)
  const refFor=(wordId:string):StudyFoldRef|null=>{const g=group.value;return g?{source:g.source,groupGid:g.groupGid,contentRev:g.contentRev,contentHash:g.contentHash,wordId}:null}
  const stale=computed(()=>selected.value.some(s=>!props.groups.some(g=>groupKey(g.group)===JSON.stringify([s.ref.source,s.ref.groupGid,s.ref.contentRev,s.ref.contentHash])&&g.group.members.some(m=>m.wordId===s.ref.wordId))))
  function toggle(wordId:string){
   const r=refFor(wordId),g=group.value,m=g?.members.find(x=>x.wordId===wordId);if(!r||!g||!m)return
   const at=selected.value.findIndex(s=>refKey(s.ref)===refKey(r))
   if(at>=0)selected.value.splice(at,1)
   else if(selected.value.length<1000)selected.value.push({ref:r,word:m.word,label:label(g)})
   else note.value='一次最多选择 1000 个词条'
  }
  function move(index:number,delta:number){
   const next=index+delta;if(next<0||next>=selected.value.length)return
   const a=selected.value[index]!;selected.value.splice(index,1);selected.value.splice(next,0,a)
  }
  function open(){
   if(stale.value){note.value='选择的词组版本已变化，请明确移除旧选择后重新添加。';return}
   try{requestRefs.value=makeStudyFoldRequest(selected.value.map(x=>x.ref)).refs;resume.value=undefined;note.value=''}catch(e){note.value=(e as Error).message}
  }
  return ()=>{
   if(!props.enabled)return null
   if(requestRefs.value)return <StudyExportPanel enabled foldRefs={requestRefs.value} resumeJobId={resume.value} onJob={(id:string|null)=>{resume.value=id??undefined}} onClose={()=>{requestRefs.value=undefined}}/>
   return <section class="contrast-card fold-study-selection" aria-label="选择对折记忆纸词条">
    <header class="contrast-heading"><h3>对折记忆纸 · A4</h3><button onClick={()=>emit('close')}>关闭</button></header>
    <p>从当前词库选择词条，可跨组组合并调整排版顺序；历史记录仍按原快照回看，不自动替换旧版本。</p>
    <label>词组 <select value={groupId.value} onChange={e=>{groupId.value=(e.target as HTMLSelectElement).value}}>
      {props.groups.map(g=><option key={groupKey(g.group)} value={g.group.groupGid}>{label(g.group)}</option>)}
    </select></label>
    <div class="contrast-compare">{group.value?.members.map(m=>{
      const r=refFor(m.wordId)!,checked=selected.value.some(s=>refKey(s.ref)===refKey(r))
      return <label key={m.wordId} class="contrast-card"><input type="checkbox" checked={checked} data-fold-word={m.wordId} onChange={()=>toggle(m.wordId)}/>{m.word}</label>
    })}</div>
    <h4>排版顺序 · 已选 {selected.value.length}</h4>
    <ol>{selected.value.map((s,index)=><li key={refKey(s.ref)} data-fold-selected={s.ref.wordId}>
      <span>{s.word} · {s.label}</span>
      <button disabled={index===0} aria-label={'上移 '+s.word} onClick={()=>move(index,-1)}>↑</button>
      <button disabled={index===selected.value.length-1} aria-label={'下移 '+s.word} onClick={()=>move(index,1)}>↓</button>
      <button aria-label={'移除 '+s.word} onClick={()=>selected.value.splice(index,1)}>移除</button>
    </li>)}</ol>
    {stale.value?<p role="alert">所选版本已变更，移除旧条目后重新选择；不会替换为当前内容。</p>:null}
    {note.value?<p role="alert">{note.value}</p>:null}
    {resume.value?<button onClick={()=>{requestRefs.value=[]}}>继续查看上次导出作业</button>:null}
    <button class="primary" disabled={!selected.value.length||stale.value} onClick={open}>预检与导出</button>
   </section>
  }
 }
})
