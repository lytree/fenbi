import { catalogNavigation, editorNavigationOwner, writeNavigation } from '../../features/editor/editor-navigation'

import { computed, defineComponent, h, ref, watch } from 'vue'
import { editorIcon, editorIconLabel } from './EditorActionIcon'
import { catalogPaperType, paperCatalogTree } from '../../features/editor/paper-catalog-tree'
import { beginEditorJob, updateEditorJob } from '../../features/editor/editor-jobs'
import { state, askConfirm, openSet, openTool, currentSheet, markDirty, publish, ui, issueCounts, flushDraft, downloadDraft, publicationProgress, switchMode, switchSheet, toast, listEditorDrafts, restoreEditorDraft, type EditorDraftSummary } from '../../store'
import { showHome } from '../../shared/ui/home-view'
import { theme, toggleTheme } from '../../shared/ui/theme'
import { scalePercent, zoomIn, zoomOut, resetScale } from '../../shared/ui/scale'
import { annotationHref } from '../../features/annotation/annotation-route'
import DesktopLectureButton from './DesktopLectureButton'
import { openStudio } from '../../features/lesson/lecture-model'
import type { PaperSetInfo } from '../../types'
import type { WorkspaceActions } from '../../features/workspace/workspaces'
import type { PropType } from 'vue'
import SheetBar from '../layout/SheetBar'
import EditorStats from './EditorStats'
import Sidebar from '../layout/Sidebar'
import { WorkbenchCatalog, WorkbenchContext, WorkbenchPanel, type CatalogRow } from '../layout/WorkbenchParts'

export const EditorHeader = defineComponent({
 props: { workspaceTitle:String, canLeaveWorkspace:Function as PropType<()=>boolean>, onRecords:Function as PropType<()=>void>, onPaperHome:Function as PropType<()=>void>, onWorkspaceHome:Function as PropType<()=>void>, taskActive:Boolean, onTask:Function as PropType<(active:boolean)=>void>, statsActive:Boolean, onStats:Function as PropType<()=>void> },
 setup(p) {
   const compactMenu=ref(false)
   const editing=()=>!p.taskActive&&!p.statsActive&&(state.mode==='paper'&&!showHome.value||state.mode==='recite'&&!!p.workspaceTitle)
   function to(mode:'paper'|'recite') {
     if(p.canLeaveWorkspace && !p.canLeaveWorkspace())return
     compactMenu.value=false
     if(p.taskActive && state.mode===mode){p.onTask?.(false);return}
     p.onTask?.(false)
     if(mode==='paper'){showHome.value=true;p.onPaperHome?.()}
     if(mode==='recite'&&state.mode==='recite')p.onWorkspaceHome?.()
     if(state.mode!==mode)void switchMode(mode)
   }
   async function stats(){
     if(p.canLeaveWorkspace&&!p.canLeaveWorkspace())return
     if(state.mode!=="paper"){await switchMode("paper");if(String(state.mode)!=="paper")return}
     p.onTask?.(false);p.onStats?.()
   }
   function tasks(){if(p.canLeaveWorkspace&&!p.canLeaveWorkspace())return;compactMenu.value=false;p.onTask?.(true)}
   return () => <header class={["v2-top",editing()&&"v4-compact-head",compactMenu.value&&"v4-head-open"]}>
     <button class={["v2-brand",p.statsActive&&"active"]} onClick={()=>void stats()} title="试卷统计" aria-label="查看试卷统计" aria-current={p.statsActive?"page":undefined}><b>Fenbi</b></button>
     {editing()&&<><span class="v4-current-mode">{state.mode==="paper"?"题库编辑":"背诵编辑"}</span><button type="button" class="v4-head-menu" aria-expanded={compactMenu.value} onClick={()=>compactMenu.value=!compactMenu.value}>{compactMenu.value?"收起菜单":"菜单 ⋯"}</button></>}
     <nav aria-label="内容模式" class="v2-modes">
       <button class={{active:state.mode==='paper'&&!p.taskActive&&!p.statsActive}} aria-current={state.mode==='paper'&&!p.taskActive&&!p.statsActive?'page':undefined} onClick={()=>to('paper')}>题库</button>
       <button class={{active:state.mode==='recite'&&!p.taskActive}} aria-current={state.mode==='recite'&&!p.taskActive?'page':undefined} onClick={()=>to('recite')}>背诵工作集</button>
       <button class={{active:p.taskActive}} aria-current={p.taskActive?"page":undefined} onClick={tasks}>任务中心</button>
     </nav>
     <div class="v2-spacer"/>
     <div class="scale-seg v4-head-secondary"><button title="缩小界面" onClick={zoomOut}>A−</button><button title="恢复 100%" onClick={resetScale}>{scalePercent()}</button><button title="放大界面" onClick={zoomIn}>A+</button></div>
     <button class="v4-head-secondary ed-icon-only" title="切换主题" aria-label="切换主题" onClick={toggleTheme}>{editorIcon(theme.mode==='dark'?'sun':'moon')}</button>
     <a class="v2-action v4-learning-link v2-inline-action" href="/client/" target="_blank" rel="noopener noreferrer" title="在新标签页打开学习端，保留当前编辑">{editorIcon("external")}打开学习端</a>
     <button class="v4-head-secondary ed-icon-only" title="设置" aria-label="设置" onClick={()=>openTool('server')}>{editorIconLabel('gear','设置')}</button>

   </header>
 }
})
export const PaperContext = defineComponent({
 props:{onBack:{type:Function as PropType<()=>void>,required:true},onPreview:{type:Function as PropType<()=>void>,required:true},onWholePreview:Function as PropType<()=>void>},
 setup(p) {
   return ()=> <WorkbenchContext back="返回题库" onBack={p.onBack} v-slots={{
     title:()=> <input class="v2-object-title" aria-label="当前套卷名称" value={state.paper?.name??''} disabled={!state.paper} onInput={e=>{if(state.paper){state.paper.name=(e.target as HTMLInputElement).value;markDirty()}}}/>,
     scope:()=> <SheetBar compact/>,
     actions:()=> <>{p.onWholePreview&&<button class="v2-inline-action wb-whole-preview" title="独立整卷预览（包含本机草稿）" aria-label="整卷预览" onClick={p.onWholePreview} disabled={!currentSheet()}>{editorIcon("expand")}<span>整卷预览</span></button>}<button class="ed-icon-only" title="学习预览" aria-label="学习预览" onClick={p.onPreview} disabled={!state.paper}>{editorIconLabel("eye","学习预览")}</button>{currentSheet()?.serverGid ? <a class="v2-action v4-lecture-link ed-icon-only" aria-label="讲当前卷" href={annotationHref({paperGid:currentSheet()!.serverGid})} target="_blank" rel="noopener noreferrer" title="打开当前已发布试卷的讲题与批注工作台">{editorIconLabel("board","讲当前卷")}</a> : <button class="ed-icon-only" disabled title="请先发布当前试卷" aria-label="讲当前卷">{editorIconLabel("board","讲当前卷")}</button>}{currentSheet()?.serverGid&&<DesktopLectureButton compact paperGid={currentSheet()!.serverGid!}/>}<details class="v2-menu"><summary class="ed-icon-only" title="套卷操作" aria-label="套卷操作">{editorIconLabel("more","套卷操作")}</summary><div class="v2-popup">
       {([['issue','检查'],['completeness','完整度'],['resource','资源'],['version','历史版本'],['dedupe','查重']] as const).map(([k,n])=><button disabled={!state.paper} onClick={e=>{(e.currentTarget as HTMLElement).closest('details')?.removeAttribute('open');openTool(k)}}>{n}</button>)}
       <button disabled={!currentSheet()} onClick={()=>{
         const sheet=currentSheet()
         if(!sheet)return
         try{openStudio(sheet,String(state.paper?.id||state.paper?.name)+'/'+state.sheet)}
         catch(error){toast(error instanceof Error?error.message:'生成讲解失败','err')}
       }}>生成讲解课件</button>
       {currentSheet()?.serverGid ? <a href={annotationHref({paperGid:currentSheet()!.serverGid})}>试卷批注</a> : <button disabled title="请先发布当前试卷">试卷批注</button>}<button disabled={!state.dirty} onClick={downloadDraft}>下载草稿</button>
     </div></details></>
   }}/>

 }
})
export async function reviewPaperPublish() {
 const paper=state.paper
 if(!paper||ui.busy)return
 const counts=issueCounts()
 if(counts.errors){openTool('issue');return}
 const ok=await askConfirm('确认发布当前套卷', '套卷：'+paper.name+'\n工作表：'+paper.sheets.length+' 张，检查提醒：'+counts.warns+' 条。发布后同步学习端；草稿提交失败会保留。','确认发布')
 if(ok&&state.paper===paper){const job=beginEditorJob('publish','发布当前套卷',paper.name);try{const done=await publish();updateEditorJob(job,done?'success':'failed',done?'服务器已返回发布结果；后续草稿仍按原规则保留':'发布未确认，请返回编辑器核对草稿及错误')}catch(e){updateEditorJob(job,'failed',String(e));throw e}}
}
export async function reviewWorkspacePublish(actions:WorkspaceActions|undefined,title:string|undefined) {
 if(!actions||!title||!actions.count||actions.busy)return
 if(await askConfirm('确认发布当前工作集','工作集：'+title+'\n共 '+actions.count+' 条待发布草稿（包含筛选外的条目）。发布后同步学习端。','确认发布'))await actions.publish()
}
export const EditorActions=defineComponent({
 props:{workspaceTitle:String,workspace:Object as PropType<WorkspaceActions>,mode:{type:String as PropType<"paper"|"recite">,default:"paper"}},
 setup(p) {
   return ()=> <div class="wb-publish-actions" aria-label="检查及发布">
      <div class="v2-footer-state" role="status"><b>{p.mode==='recite'?(p.workspace?.dirty?'尚未保存':p.workspace?.count?'本机草稿':'无待发布草稿'):ui.draftFailed?'本机保存失败':state.dirty?'本机草稿':'无待发布修改'}</b><small>发布后才同步学习端</small></div>
      {p.mode==='paper'?<>
        {ui.draftFailed&&<button onClick={flushDraft}>重试保存</button>}
        <button disabled={!state.paper} onClick={()=>{const job=beginEditorJob('check','检查全部工作表',state.paper?.name||'当前套卷');openTool('issue');const c=issueCounts();updateEditorJob(job,c.errors?'failed':'success',c.errors+' 项错误，'+c.warns+' 项提醒');toast(c.errors?'检查发现错误':'检查完成',c.errors?'err':'ok')}}>检查全部卷</button>
        <button class="primary" disabled={!state.paper||ui.busy} onClick={()=>void reviewPaperPublish()}>{publicationProgress.total?'处理权限 '+publicationProgress.done+'/'+publicationProgress.total:ui.busy?'发布中…':'发布当前套卷'}</button>
      </>:<>
        <button disabled={!p.workspace?.pending||p.workspace.busy} onClick={()=>void p.workspace?.syncDrafts()}>同步草稿</button>
        <button disabled={!p.workspaceTitle||p.workspace?.busy} onClick={()=>p.workspace?.check()}>检查待发布内容</button>
        <button class="primary" disabled={!p.workspace?.count||p.workspace.busy} onClick={()=>void reviewWorkspacePublish(p.workspace,p.workspaceTitle)}>发布当前工作集</button>
      </>}
   </div>
 }
})

export const PaperLibrary=defineComponent({
 props:{onTasks:Function as PropType<()=>void>,statsActive:Boolean,onBackStats:Function as PropType<()=>void>},
 setup(p){
  const owner=editorNavigationOwner(),initial=catalogNavigation(owner)
  const query=ref(initial.query),filter=ref<string>(initial.filter),manage=ref(false),draftRows=ref<EditorDraftSummary[]>(initial.filter==='drafts'?listEditorDrafts():[])
  const tree=ref<{openMenu:(e:MouseEvent,s:PaperSetInfo)=>void,create:()=>void,refresh:()=>void}>()
  const collapsed=ref(new Set<number>(initial.collapsed))
  watch([query,filter,collapsed],()=>writeNavigation(owner,'catalog',{query:query.value,filter:filter.value,collapsed:[...collapsed.value]}),{flush:'sync'})
  const catalog=computed(()=>paperCatalogTree(state.sets,filter.value==='archived',query.value,collapsed.value,false,{}))
  function toggle(id:number){const next=new Set(collapsed.value);next.has(id)?next.delete(id):next.add(id);collapsed.value=next}
  function all(expand:boolean){const next=new Set(collapsed.value);for(const id of catalog.value.branches){expand?next.delete(id):next.add(id)}collapsed.value=next}
  const rows=()=>filter.value==='drafts'?draftRows.value.filter(d=>d.name.toLowerCase().includes(query.value.trim().toLowerCase())).map<CatalogRow>(d=>({id:d.key,name:d.name,description:'保存于 '+new Date(d.savedAt).toLocaleString(),type:d.setId?'套卷草稿':'新建未发布',count:d.sheetCount+' 卷 · '+d.questionCount+' 题',status:'未发布',action:'继续编辑',open:async()=>{if(await restoreEditorDraft(d.key))showHome.value=false}})):catalog.value.rows.flatMap<CatalogRow>(n=>{
    const {set:s,level,hasChildren,expanded,inheritedArchive,path,recursivePaperCount,recursiveQuestionCount}=n
    const archived=!!s.archived||inheritedArchive
    const disabled=archived||!s.editable
    const status=s.archived?'已归档':inheritedArchive?'随父归档':s.editable?'可编辑':'未归组'
    const open=async(paperId?:number)=>{
      if(disabled||state.paper?.id!==s.id&&!await openSet(s.id))return
      if(paperId!==undefined){
        const index=state.paper?.sheets.findIndex(sheet=>sheet.id===paperId)??-1
        if(index<0){toast('当前版本中找不到该试卷，请刷新目录','err');return}
        if(state.sheet!==index)switchSheet(index)
      }
      showHome.value=false
    }
    const group:CatalogRow={
      id:String(s.id),name:s.title,description:level?path:undefined,type:hasChildren&&!s.paperCount?'套卷目录':'套卷',
      count:'直属 '+s.paperCount+' 卷 · '+s.questionCount+' 题'+(recursivePaperCount!==s.paperCount||recursiveQuestionCount!==s.questionCount?'；含子级 '+recursivePaperCount+' 卷 · '+recursiveQuestionCount+' 题':''),
      status,archived,action:'编辑',disabled,open:()=>open(),
      tree:{level,expanded:hasChildren?expanded:undefined,toggle:hasChildren&&!query.value.trim()?()=>toggle(s.id):undefined},
      menu:inheritedArchive&&!s.archived?undefined:e=>tree.value?.openMenu(e,s)
    }
    return [group,...n.papers.map<CatalogRow>(paper=>({
      id:'paper-'+s.id+'-'+paper.id,name:paper.name,type:catalogPaperType(paper)||'试卷',
      count:paper.questionCount+' 题'+(paper.durationMin?' · '+paper.durationMin+' 分钟':''),
      status:!archived&&paper.missingAnswers?'缺 '+paper.missingAnswers+' 答案':status,
      lectureHref:!disabled&&paper.published&&paper.serverGid?annotationHref({paperGid:paper.serverGid}):undefined,
      studioHref:!disabled&&paper.published&&paper.serverGid?'?tool=lecture&published='+encodeURIComponent(paper.serverGid)+'#lecture/fenbi':undefined,
      tree:{level:level+1},archived,disabled,action:'编辑试卷',open:()=>open(paper.id)
    }))]
  })
  // Keep slot identities explicit: the catalogue rows may be pruned and restored during search.
  return ()=>h('div',{class:'wb-library-route v2-paper-library'},p.statsActive?[
    h(WorkbenchContext,{title:'试卷统计',back:'返回题库',onBack:p.onBackStats}),
    h(WorkbenchPanel,{title:'试卷概览'},{default:()=>h(EditorStats)})
  ]:[
    h(WorkbenchCatalog,{
      title:'题库',nameLabel:'套卷 / 试卷',description:'按父子套卷组织工作表，打开后进入题目编辑。',
      rows:rows(),total:filter.value==='drafts'?draftRows.value.length:catalog.value.total+catalog.value.paperTotal,treeMode:filter.value!=='drafts',query:query.value,queryLabel:filter.value==='drafts'?'搜索草稿':'搜索套卷或试卷',
      onQuery:(v:string)=>query.value=v,filter:filter.value,filters:[{value:'all',label:'全部套卷'},{value:'archived',label:'归档列表'},{value:'drafts',label:'本机草稿'}],
      onFilter:(v:string)=>{if(v==='drafts'){flushDraft();draftRows.value=listEditorDrafts()}filter.value=v}
    },{
      filters:()=>[
        h('button',{class:'wb-tree-command ed-icon-only',title:'全部展开','aria-label':'全部展开',disabled:filter.value==='drafts'||!catalog.value.branches.length||!!query.value.trim(),onClick:()=>all(true)},[editorIconLabel('expand','全部展开')]),
        h('button',{class:'wb-tree-command ed-icon-only',title:'全部收起','aria-label':'全部收起',disabled:filter.value==='drafts'||!catalog.value.branches.length||!!query.value.trim(),onClick:()=>all(false)},[editorIconLabel('collapse','全部收起')])
      ],
      actions:()=>[
        h('button',{class:'v2-inline-action',onClick:()=>p.onTasks?.()},[editorIcon('upload'),'导入试卷']),
        h('button',{class:'ed-icon-only',title:'管理套卷','aria-label':'管理套卷',onClick:()=>manage.value=true},[editorIconLabel('folder','管理套卷')]),
        h('button',{class:'primary v2-inline-action',onClick:()=>tree.value?.create()},[editorIcon('plus'),'新建套卷'])
      ],
      extra:()=>h('div',{class:'wb-manage-mask',hidden:!manage.value,onClick:(e:MouseEvent)=>{if(e.target===e.currentTarget)manage.value=false}},[
        h('aside',{class:'wb-manage-panel'},[
          h('header',{class:'wb-panel-head'},[h('b','套卷管理'),h('div',{class:'v2-spacer'}),h('button',{class:'ed-icon-only',title:'关闭','aria-label':'关闭',onClick:()=>manage.value=false},[editorIconLabel('close','关闭')])]),
          h(Sidebar,{ref:tree,afterPick:()=>{manage.value=false;showHome.value=false}})
        ])
      ])
    })
  ])
 }
})
