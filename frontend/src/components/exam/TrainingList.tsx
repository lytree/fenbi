import { LearnerGlyph, LearnerIconLabel, type LearnerIconName } from '../learning/LearnerIcon'
import { computed, defineComponent, onMounted, ref } from 'vue'
import { openLearningCalc, openLearningContrast, openLearningReciteDirectory } from '../../features/learning/learning-shell'
import { useWorkspaces } from '../../features/workspace/workspaces'

// Retained only for old bookmarked recitation subject routes.
export const trainingTitles = {
 politics:'政治理论与背诵集',common:'常识判断',words:'言语词库',calc:'计算练习',
}
function entry(title:string, description:string, open:()=>void, key=title, icon:LearnerIconName="book") {
 return <article key={key} class="training-v2-card ll-paper-card">
  <h3><span class="learner-training-icon"><LearnerGlyph name={icon}/></span>{title}</h3><p>{description}</p>
  <div class="training-v2-action ll-paper-actions"><button class="primary learner-icon-button" title={'进入'+title} aria-label={'进入'+title} onClick={()=>open()}><LearnerIconLabel name="next" label={'进入'+title}/></button></div>
 </article>
}

export default defineComponent({
 name:'TrainingList',
 props:{contrastAvailable:Boolean},
 setup(props){
 const store=useWorkspaces()
 const loading=ref(true)
 const spaces=computed(()=>store.data.value?.spaces.filter(w=>!w.archived) ?? [])
 const counts=computed(()=>{
   const totals=new Map<string,number>()
   for(const item of store.data.value?.items ?? []){
     if(!item.hidden) totals.set(item.workspaceId,(totals.get(item.workspaceId) ?? 0)+1)
   }
   return totals
 })
 onMounted(async()=>{
   try { await store.refresh() } finally { loading.value=false }
 })
 return ()=> <section class="learning-recite training-home-v2">
  <header class="ll-page-head"><h1>专项训练</h1><button class="ghost sm" onClick={()=>openLearningReciteDirectory()}>工作集目录</button></header>
  <h2>背诵学习</h2>
  {store.warning.value || !spaces.value.length ? <p role="status">{store.warning.value || (loading.value?'正在加载工作集…':'暂无背诵工作集')}</p> : null}
  <nav class="training-v2-grid ll-paper-grid" aria-label="背诵学习">
    {spaces.value.map(w=>entry(w.name,(counts.value.get(w.id) ?? 0)+' 条内容',()=>openLearningReciteDirectory(false,w.id),'space:'+w.id))}
    {props.contrastAvailable && entry('实词辨析','对照易混实词，练习选词。',()=>openLearningContrast(),'contrast','grid')}
  </nav>
  <h2>工具</h2>
  <nav class="training-v2-grid ll-paper-grid" aria-label="工具">
    {entry('计算练习','选择题型和题量，练习口算与基础计算。',openLearningCalc,'calc','grid')}
  </nav>
 </section>
 }
})
