import { editorIcon, editorIconLabel } from './EditorActionIcon'
import { WorkbenchPanel, WorkbenchRow } from '../layout/WorkbenchParts'
import WorkbenchSplitter from '../layout/WorkbenchSplitter'

import { computed, defineComponent, h, nextTick, onMounted, onBeforeUnmount, ref, watch, type VNodeArrayChildren } from 'vue'
import QuestionCard from './QuestionCard'
import QTextField from '../common/QTextField'
import { currentQuestions, currentSheet, state, TYPE_SHORT, visibleIndexes, isSelected, toggleSelected, groupAt, addQuestionToGroup, updateQuestion, markDirty, refreshGroups, ungroupMaterial, askConfirm, askText, toast, replaceQuestionMaterial, releaseStaleEvidence } from '../../store'
import type { Group } from '../../types'
import { editorDisplayType } from '../../features/editor/paper-store'
import { plain, renderStem } from '../../shared/render/markdown'
import { annotationHref } from '../../features/annotation/annotation-route'
import DesktopLectureButton from './DesktopLectureButton'
import VisualVectorPreview from './VisualVectorPreview'
import VisualSceneStorage from './VisualSceneStorage'
import VisualGeometryLab from './VisualGeometryLab'
import { uiScale } from '../../shared/ui/scale'
import { planMaterialLinks } from '../../features/editor/editor-material-links'
import { evidenceCounts } from '../../shared/domain/materialEvidence'
import { scoringBasisLabel, gradingSpecOf } from '../../shared/domain/spec'

export default defineComponent({
 props:{materials:Boolean},
 setup(p) {
   const collapsed = ref(new Set<number>())
   const materialFocus = ref<number|null>(null)
   const layout=ref<HTMLElement>()
   // CSS treats the actual editor container at 900px as an overlay; viewport width alone is wrong when resized or zoomed.
   const containerWidth=()=>layout.value?.parentElement?.clientWidth||window.innerWidth/uiScale.level
   const wideDirectory=()=>containerWidth()>900
   const wideMaterialDirectory=()=>containerWidth()>=1120
   const reading=ref(false), directoryOpen=ref(wideDirectory()), linkDialog=ref<HTMLDialogElement>(), linkSet=ref(new Set<number>()), linkQuery=ref(''), linkStart=ref<number|null>(null)
   const qs=computed(()=>currentQuestions())
   const indexes=computed(()=>visibleIndexes())
   const index=computed(()=> {const i=qs.value.findIndex(q=>q._uid===state.focused);return (p.materials?i>=0:indexes.value.includes(i))?i:indexes.value[0]??-1})
   const group=computed(()=>groupAt(state.groups,index.value))
   const selectedMaterial=computed(()=>state.groups.find(g=>qs.value[g.start]?._uid===materialFocus.value)??group.value??state.groups[0])
   const material=computed(()=>p.materials?selectedMaterial.value:group.value)
   const panel=ref<HTMLElement>()
   const dir=ref<HTMLElement>()
   const scrollPositions=new Map<number,number>()
   const readRef=ref<HTMLElement>()
   let resizeObserver:ResizeObserver|undefined
   const wide=ref(wideDirectory())
   const wideMaterial=ref(wideMaterialDirectory())
   const threePaneReading=computed(()=>reading.value&&!p.materials&&wideMaterial.value&&!!material.value)
   const syncDirectoryWidth=()=>{
      const next=wideDirectory(), nextMaterial=wideMaterialDirectory()
      if(next===wide.value&&nextMaterial===wideMaterial.value)return
      const previousWide=wide.value
      wide.value=next
      wideMaterial.value=nextMaterial
      if(reading.value)directoryOpen.value=nextMaterial
      else if(next!==previousWide)directoryOpen.value=next
   }
   onMounted(()=>{
      syncDirectoryWidth()
      if(typeof ResizeObserver!=='undefined'&&layout.value?.parentElement){
         resizeObserver=new ResizeObserver(syncDirectoryWidth)
         resizeObserver.observe(layout.value.parentElement)
      }
      window.addEventListener('resize',syncDirectoryWidth)
   })
   onBeforeUnmount(()=>{resizeObserver?.disconnect();window.removeEventListener('resize',syncDirectoryWidth)})
   watch(()=>uiScale.level,()=>void nextTick(syncDirectoryWidth))
   // Keep the chosen question independent of multi-selection and preserve group reading position.
   const choose=(i:number)=>{const q=qs.value[i];if(!q||(!p.materials&&!indexes.value.includes(i)))return;state.focused=q._uid;materialFocus.value=groupAt(state.groups,i)?qs.value[groupAt(state.groups,i)!.start]._uid:null;if(!groupAt(state.groups,i))reading.value=false;if(!wideDirectory())directoryOpen.value=false;void nextTick(()=>{if(panel.value)panel.value.scrollTop=0})}
   watch(()=>currentSheet(),()=>{collapsed.value=new Set();materialFocus.value=null;reading.value=false;scrollPositions.clear();directoryOpen.value=wideDirectory()})
   watch(()=>p.materials,()=>{reading.value=false;directoryOpen.value=wideDirectory()})
   // A filter can invalidate the currently displayed question without changing the saved focus or selection.
   watch(index,()=>{if(!group.value)reading.value=false;void nextTick(()=>{if(panel.value)panel.value.scrollTop=0})})
   function beginLinks(g:Group) { linkStart.value=qs.value[g.start]._uid;linkSet.value=new Set(qs.value.slice(g.start,g.end+1).map(q=>q._uid));linkQuery.value='';linkDialog.value?.showModal() }
   const linkGroup=computed(()=>state.groups.find(g=>qs.value[g.start]?._uid===linkStart.value))
   const linkPlan=computed(()=>planMaterialLinks(qs.value,linkGroup.value,linkSet.value))
   function applyLinks() {
      const g=linkGroup.value,plan=linkPlan.value;if(!g||!plan.ok)return
      const selected=plan.indexes
      const text=qs.value[g.start].material
      for(let i=g.start;i<=g.end;i++)if(!linkSet.value.has(qs.value[i]._uid)){replaceQuestionMaterial(qs.value[i],'')}
      for(const i of selected){replaceQuestionMaterial(qs.value[i],text)}
      markDirty();refreshGroups();materialFocus.value=qs.value[selected[0]]._uid;linkDialog.value?.close()
   }
   const canApply=computed(()=>linkPlan.value.ok)
   async function unlink(i:number) {const q=qs.value[i];if(!q||!(await askConfirm('解除材料关联？','第 '+(i+1)+' 题将成为独立题，题干、选项、答案、解析与题序均保留。','解除关联')))return;ungroupMaterial(q)}
   async function editMaterial(g:Group) {
      const sheet=currentSheet()
      if(!sheet)return
      const originals=qs.value.slice(g.start,g.end+1).map(q=>({id:q._uid,material:q.material}))
      const ids=originals.map(q=>q.id)
      const source=originals[0].material
      const value=await askText({
        title:'编辑共享材料（'+ids.length+' 题）',
        label:'所有组内子题同步更新，题干不变。支持文本、图片、表格、公式。',
        value:source,rows:10,okText:'更新材料',
        qtext:{profile:'block',ariaLabel:'共享材料正文',required:true},
      })
      if(value===null||!value.trim()||value===source)return
      // A draft must never overwrite a different sheet or a group that changed
      // while the material editor (or its resource picker) was open.
      const first=qs.value.findIndex(q=>q._uid===ids[0])
      const actual=groupAt(state.groups,first)
      if(currentSheet()!==sheet||!actual||actual.start!==first||actual.end-actual.start+1!==ids.length||
        qs.value.slice(actual.start,actual.end+1).some((q,i)=>q._uid!==ids[i]||q.material!==originals[i].material)){
        toast('材料关联已变化，请重新打开编辑','err');return
      }
      for(const q of qs.value.slice(actual.start,actual.end+1)){replaceQuestionMaterial(q,value)}
      markDirty();refreshGroups()
   }
   function groupRow(g:Group) {const first=qs.value[g.start];const id=first._uid;return <div class="v2-group-row" key={'g'+id} data-material-start={g.start}><button class="ed-icon-only" title="展开或收起材料题组" aria-label="展开或收起材料题组" aria-expanded={!collapsed.value.has(id)} onClick={()=>{const next=new Set(collapsed.value);next.has(id)?next.delete(id):next.add(id);collapsed.value=next}}>{editorIcon(collapsed.value.has(id)?'right':'down')}</button><button class="v2-group-name" onClick={()=>{const visible=indexes.value.find(i=>i>=g.start&&i<=g.end);if(visible===undefined)return;choose(visible);materialFocus.value=id;reading.value=true}}><b>材料 {state.groups.indexOf(g)+1} · {plain(first.material,18)}</b><small>第 {g.start+1}–{g.end+1} 题 · {g.end-g.start+1} 道</small></button><button class="ed-icon-only" title="材料组操作" aria-label="材料组操作" onClick={()=>beginLinks(g)}>{editorIcon("more")}</button></div>}
   function row(i:number,child:boolean){const q=qs.value[i];const e=evidenceCounts(gradingSpecOf(q),q.material);return <WorkbenchRow class="v2-question-row" key={q._uid} uid={q._uid} question child={child} active={i===index.value} selectable checked={isSelected(q._uid)} number={i+1} title={plain(q.stem,100)||'（待编写题干）'} meta={TYPE_SHORT[editorDisplayType(q.type)]+' · '+scoringBasisLabel(q)+(q.disabled?' · 已隐藏':'')+(e.stale?' · '+e.stale+' 处依据失效':'')+(e.pending?' · '+e.pending+' 处依据待补':'')} selectLabel={'选择第'+(i+1)+'题'} menuLabel={'第'+(i+1)+'题操作'} onSelect={()=>choose(i)} onToggle={()=>toggleSelected(q._uid)}/> }
   function directory() {
      let prev=-1
      const nodes=p.materials?state.groups.map((g,i)=>h('button',{key:qs.value[g.start]._uid,class:['v2-material-row',selectedMaterial.value?.start===g.start&&'active'],onClick:()=>{materialFocus.value=qs.value[g.start]._uid;if(!wideDirectory())directoryOpen.value=false;void nextTick(()=>{if(panel.value)panel.value.scrollTop=0})}},[h('b',`材料 ${i+1} · ${plain(qs.value[g.start].material,36)}`),h('small',`第 ${g.start+1}–${g.end+1} 题 · ${g.end-g.start+1} 道`)])):indexes.value.map(i=>{const g=groupAt(state.groups,i),header=g&&g.start!==prev;if(g)prev=g.start;else prev=-1;return h('div',{key:qs.value[i]._uid},[header?groupRow(g!):null,(!g||!collapsed.value.has(qs.value[g.start]._uid))?row(i,!!g):null] as unknown as VNodeArrayChildren)})
      return h(WorkbenchPanel,{key:'directory',class:'v2-directory',title:p.materials?'材料目录':'题目目录',meta:p.materials?state.groups.length+' 份':indexes.value.length+' / '+qs.value.length+' 题',bodyClass:'v2-dir-scroll'},{actions:()=>h('button',{class:'v2-close-dir ed-icon-only',title:'关闭目录','aria-label':'关闭目录',onClick:()=>directoryOpen.value=false},[editorIconLabel('close','关闭')]),default:()=>nodes})
   }
   const releaseGroup=async(g:Group)=>{const groupQuestions=qs.value.slice(g.start,g.end+1);const total=groupQuestions.reduce((n,q)=>n+evidenceCounts(gradingSpecOf(q),q.material).stale,0);if(total&&await askConfirm("解除材料组失效依据", "共 "+total+" 处，仅解除失效引用；有效依据及原解析保留。","解除失效依据")){releaseStaleEvidence(groupQuestions)}}
   const groupActions=(g:Group)=><div class="v2-material-banner"><div class="v2-line"><b>材料 {state.groups.indexOf(g)+1} · {plain(qs.value[g.start].material,42)}</b><small>{g.end-g.start+1} 道共享题</small>{qs.value.slice(g.start,g.end+1).some(q=>evidenceCounts(gradingSpecOf(q),q.material).stale>0)&&<button type="button" onClick={()=>void releaseGroup(g)}>解除材料组全部失效依据</button>}<div class="v2-spacer"/><button class="ed-icon-only" title={reading.value?'收起材料':'阅读材料'} aria-label={reading.value?'收起材料':'阅读材料'} onClick={()=>{reading.value=!reading.value;directoryOpen.value=!reading.value||wideMaterial.value}}>{editorIconLabel(reading.value?'collapse':'book',reading.value?'收起材料':'阅读材料')}</button><button class="ed-icon-only" title="编辑材料" aria-label="编辑材料" onClick={()=>void editMaterial(g)}>{editorIconLabel("pen","编辑材料")}</button><button class="ed-icon-only" title="关联设置" aria-label="关联设置" onClick={()=>beginLinks(g)}>{editorIconLabel("link","关联设置")}</button><button onClick={()=>void unlink(index.value)}>解除关联</button></div><div class="v2-line v2-group-nav">{qs.value.slice(g.start,g.end+1).map((q,j)=><button key={q._uid} class={{active:index.value===g.start+j}} disabled={!indexes.value.includes(g.start+j)} title={!indexes.value.includes(g.start+j)?"不符合当前筛选":undefined} onClick={()=>choose(g.start+j)}>{g.start+j+1}</button>)}</div></div>
   function readPane(g:Group){const id=qs.value[g.start]._uid;return <section class="v2-reading" key={id}><header class="v2-line"><b>共享材料</b><button class="ed-icon-only" title="收起材料" aria-label="收起材料" onClick={()=>{reading.value=false;directoryOpen.value=true}}>{editorIconLabel("close","收起")}</button></header><div class="v2-read-scroll" ref={el=>{if(el&&el instanceof HTMLElement&&el!==readRef.value){readRef.value=el;el.scrollTop=scrollPositions.get(id)??0}}} onScroll={e=>scrollPositions.set(id,(e.currentTarget as HTMLElement).scrollTop)} innerHTML={renderStem(qs.value[g.start].material)}/></section>}
   function editPane(g:Group){const first=qs.value[g.start];return <WorkbenchPanel class="v2-main-panel" title="编辑材料" meta={g.end-g.start+1+" 道关联题"} bodyClass="v2-form-scroll" v-slots={{actions:()=> <><button onClick={()=>beginLinks(g)}>管理关联</button><button class="primary" onClick={()=>{const q=addQuestionToGroup(g.start);if(q){choose(qs.value.findIndex(x=>x._uid===q._uid));state.view='list'}}}>＋ 新建子题</button></>,default:()=> <><p class="v2-material-banner">修改后，组内所有子题共享同一材料。当前版本材料组要求题号连续。</p><QTextField key={first._uid} profile="block" rows={10} modelValue={first.material} ariaLabel="共享材料正文" onUpdate:modelValue={(text:string)=>{for(let i=g.start;i<=g.end;i++){replaceQuestionMaterial(qs.value[i],text)}markDirty()}} onBlur={()=>refreshGroups()}/><h3>关联题目</h3>{qs.value.slice(g.start,g.end+1).map((q,j)=><div class="v2-line v2-link-row"><b>第 {g.start+j+1} 题</b><span class="v2-ellipsis">{plain(q.stem,100)}</span><button disabled={!indexes.value.includes(g.start+j)} title={!indexes.value.includes(g.start+j)?"不符合当前筛选":undefined} onClick={()=>{choose(g.start+j);state.view='list'}}>打开题目</button><button onClick={()=>void unlink(g.start+j)}>解除关联</button></div>)}</>}}/>}
   return ()=>{
      const q=qs.value[index.value],g=material.value
      return h('div',{ref:layout,class:['v2-focus',reading.value&&!p.materials?'v2-reading-mode':'',threePaneReading.value?'v2-reading-three-pane':'',!directoryOpen.value&&'v2-dir-closed',q&&!p.materials&&!reading.value&&"v4-question-focus"]},[
        h('button',{class:'v2-show-dir','aria-expanded':directoryOpen.value,onClick:()=>{directoryOpen.value=!directoryOpen.value;reading.value=false}},directoryOpen.value?'收起目录':'题目 / 材料目录'),
        (!reading.value||threePaneReading.value)?directory():null,
        reading.value&&g&&!p.materials?readPane(g):null,
        (!reading.value||g&&!p.materials)?h(WorkbenchSplitter,{key:threePaneReading.value?'reading-three':reading.value?'reading':'directory',storageKey:threePaneReading.value?'material-reading-three-pane':reading.value?'material-reading':'paper-directory',...(threePaneReading.value?{minWidth:270,reserveWidth:662}:{}),label:reading.value?'调整材料宽度':'调整题目目录宽度'}):null,
        p.materials?(g?editPane(g):<section class="v2-main-panel v2-empty">暂无材料。请在题目中添加材料。</section>):q?<WorkbenchPanel key="question-main" class="v2-main-panel" title={"第 "+(index.value+1)+" 题 · "+TYPE_SHORT[editorDisplayType(q.type)]} bodyClass="v2-form-scroll" bodyRef={el=>panel.value=el??undefined} v-slots={{actions:()=> <><button class="v4-inline-directory ed-icon-only" title="目录" aria-label="目录" aria-expanded={directoryOpen.value} onClick={()=>{directoryOpen.value=!directoryOpen.value;reading.value=false}}>{editorIconLabel("list","目录")}</button><button class="ed-icon-only" title="上一题" aria-label="上一题" disabled={indexes.value.indexOf(index.value)<=0} onClick={()=>choose(indexes.value[indexes.value.indexOf(index.value)-1])}>{editorIconLabel("back","上一题")}</button><button class="ed-icon-only" title="下一题" aria-label="下一题" disabled={indexes.value.indexOf(index.value)>=indexes.value.length-1} onClick={()=>choose(indexes.value[indexes.value.indexOf(index.value)+1])}>{editorIconLabel("next","下一题")}</button>{currentSheet()?.serverGid && q.serverGid ? <a class="v2-action v4-lecture-link ed-icon-only" aria-label="讲当前题" href={annotationHref({paperGid:currentSheet()?.serverGid,questionGid:q.serverGid})} target="_blank" rel="noopener noreferrer" title="打开当前已发布题目的讲题与批注工作台">{editorIconLabel("board","讲当前题")}</a> : <button class="ed-icon-only" aria-label="讲当前题" disabled title="请先发布当前题目">{editorIconLabel("board","讲当前题")}</button>}{currentSheet()?.serverGid&&q.serverGid&&<DesktopLectureButton compact paperGid={currentSheet()!.serverGid!} questionGid={q.serverGid}/>}{q.serverGid&&<VisualVectorPreview key={q._uid} questionGid={q.serverGid} dirty={state.dirty}/>}{q.serverGid&&<VisualSceneStorage key={"storage-"+q._uid} questionGid={q.serverGid} dirty={state.dirty}/>}{q.serverGid&&<VisualGeometryLab key={"lab-"+q._uid} questionGid={q.serverGid} dirty={state.dirty}/>}<button class="ed-icon-only" data-question-menu data-uid={q._uid} title="更多操作" aria-label="更多操作">{editorIconLabel("more","更多 ⋯")}</button></>,default:()=> <>{group.value&&groupActions(group.value)}<QuestionCard key={q._uid} question={q} index={index.value} group={group.value} focused onUnlink={()=>void unlink(index.value)}/></>}}/>:<section class="v2-main-panel v2-empty">暂无匹配题目</section>,
        h('dialog',{ref:linkDialog,'aria-label':'管理材料关联',class:'v2-link-dialog'},[
          h('h2','管理材料关联'),h('p','当前存储格式按连续题号识别材料组；不自动改变题序。已属于其他材料的题目不允许直接覆盖。'),
          h('input',{'aria-label':'搜索题号或题干',placeholder:'搜索题号 / 题干',value:linkQuery.value,onInput:(e:Event)=>linkQuery.value=(e.target as HTMLInputElement).value}),
          h('div',{class:'v2-link-list'},qs.value.map((q,i)=>({q,i})).filter(({q,i})=>!linkQuery.value||String(i+1).includes(linkQuery.value)||q.stem.includes(linkQuery.value)).map(({q,i})=>{const other=q.material.trim()&&!(linkGroup.value&&i>=linkGroup.value.start&&i<=linkGroup.value.end);return h('label',{class:'v2-line',key:q._uid},[h('input',{type:'checkbox',disabled:!!other,checked:linkSet.value.has(q._uid),onChange:()=>{const next=new Set(linkSet.value);next.has(q._uid)?next.delete(q._uid):next.add(q._uid);linkSet.value=next}}),h('b',i+1),h('span',{class:'v2-ellipsis'},plain(q.stem,90)),other?h('small','其他材料'):null])})),
          h('div',{class:'wb-link-impact',role:'status'},[h('b',`变更预览 · ${linkSet.value.size} 道关联题`),h('span',`新增关联 ${linkPlan.value.add.length}：${linkPlan.value.add.map(i=>i+1).join('、')||'无'}`),h('span',`解除关联 ${linkPlan.value.remove.length}：${linkPlan.value.remove.map(i=>i+1).join('、')||'无'}`),h('small',canApply.value?'仅改变材料关联；题干、题序、答案均保留。':linkPlan.value.why)]),
          h('div',{class:'v2-line'},[h('button',{onClick:()=>linkDialog.value?.close()},'取消'),h('button',{class:'primary',disabled:!canApply.value,onClick:applyLinks},'应用关联')])
        ])
      ] as unknown as VNodeArrayChildren)

   }
 }
})
