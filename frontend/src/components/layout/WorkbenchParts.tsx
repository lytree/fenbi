
import { defineComponent, h, onBeforeUnmount, type PropType } from 'vue'
import { editorIcon, editorIconLabel } from '../editor/EditorActionIcon'

/** Common typed UI contract for all workbench modules. Existing backend endpoints stay unchanged. */
export interface CatalogRow {
 id: string
 name: string
 description?: string
 type: string
 count: string
 status: string
 state?: string
 archived?: boolean
 tree?: {level:number;expanded?:boolean;toggle?:()=>void}
 action: string
 lectureHref?: string
 studioHref?: string
 disabled?: boolean
 open: ()=>void|Promise<unknown>
 menu?: (event:MouseEvent)=>void
}
export const WorkbenchContext = defineComponent({
 props:{title:String,back:String,status:String,onBack:Function as PropType<()=>void>},
 setup(p,{slots}) {
  return ()=> <section class="wb-context v2-context" aria-label="当前工作范围">
   {p.back&&<button class="ed-icon-only" title={p.back} aria-label={p.back} onClick={p.onBack}>{editorIconLabel('back','‹ '+p.back)}</button>}
   <div class="wb-context-title">{slots.title?.()??<b>{p.title}</b>}</div>
   {slots.scope?.()}
   <div class="v2-spacer"/>
   {p.status&&<small class="wb-context-status v2-draft-status" role="status">{p.status}</small>}
   <div class="wb-context-actions">{slots.actions?.()}</div>
  </section>
 }
})
export const WorkbenchCatalog = defineComponent({
 props:{
  title:{type:String,required:true},description:String,
  rows:{type:Array as PropType<CatalogRow[]>,required:true},
  query:{type:String,default:''},queryLabel:{type:String,default:'搜索名称'},
  filter:{type:String,default:'all'},filters:{type:Array as PropType<{value:string,label:string}[]>,default:()=>[]},
  onQuery:Function as PropType<(value:string)=>void>,onFilter:Function as PropType<(value:string)=>void>,
  emptyText:{type:String,default:'暂无匹配内容'}, nameLabel:{type:String,default:'名称'}, total:Number, treeMode:Boolean,
 },
 setup(p,{slots}) {
  let press:{timer:number;x:number;y:number;row:HTMLElement}|undefined,suppressUntil=0
  function stopPress(){if(press)window.clearTimeout(press.timer);press=undefined}
  onBeforeUnmount(stopPress)
  function startPress(e:PointerEvent,r:CatalogRow){if(e.pointerType!=='touch' || !r.menu || (e.target as Element).closest('button,input,a'))return;stopPress();const row=e.currentTarget as HTMLElement;press={x:e.clientX,y:e.clientY,row,timer:window.setTimeout(()=>{suppressUntil=Date.now()+850;row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:e.clientX,clientY:e.clientY}));press=undefined},550)}}
  function movePress(e:PointerEvent){if(press&&Math.hypot(e.clientX-press.x,e.clientY-press.y)>9)stopPress()}
  const cell=(label:string,children:any)=>h('td',{'data-label':label},children)
  const label=(r:CatalogRow)=>[h('b',r.name),r.description?h('small',r.description):null]
  function name(r:CatalogRow){
    if(!p.treeMode)return label(r)
    const toggle=r.tree?.expanded!==undefined?h('button',{type:'button',class:'wb-tree-toggle ed-icon-only',title:(r.tree.expanded?'收起 ':'展开 ')+r.name,'aria-label':(r.tree.expanded?'收起 ':'展开 ')+r.name,'aria-expanded':r.tree.expanded,disabled:!r.tree.toggle,onClick:(e:MouseEvent)=>{e.stopPropagation();r.tree?.toggle?.()}},[editorIcon(r.tree.expanded?'down':'right')]):h('span',{class:'wb-tree-spacer','aria-hidden':'true'})
    return h('div',{class:'wb-tree-name',style:{'--wb-tree-depth':String(Math.min(r.tree?.level??0,10))}},[toggle,h('div',{class:'wb-tree-label'},label(r))])
  }
  const row=(r:CatalogRow)=>h('tr',{key:r.id,'data-id':r.id,'data-tree-level':r.tree?.level,onContextmenu:r.menu,onPointerdown:(e:PointerEvent)=>startPress(e,r),onPointermove:movePress,onPointerup:stopPress,onPointercancel:stopPress,onPointerleave:stopPress,class:{archived:r.archived, 'wb-openable':!r.disabled},onClick:(e:MouseEvent)=>{if(Date.now()<suppressUntil){e.preventDefault();return}if(!r.disabled&&!((e.target as Element).closest('button,a,input,select,textarea')))void r.open()}},[
    cell(p.nameLabel,name(r)),cell('类型',r.type),cell('内容 / 范围',r.count),cell('状态',h('span',{class:['wb-status',r.archived&&'muted',r.state&&'wb-status-'+r.state]},r.status)),
    cell('操作',h('div',{class:'wb-row-actions'},[
      h('button',{class:'wb-open primary ed-icon-only',title:r.action,'aria-label':r.action+(r.name?' '+r.name:''),disabled:r.disabled,onClick:()=>void r.open()},[editorIconLabel(r.action.includes('编辑')?'pen':'eye',r.action)]),
      r.studioHref?h('a',{class:'ed-icon-only',href:r.studioHref,target:'_blank',rel:'noopener noreferrer',title:'从已发布版本生成独立讲解课件','aria-label':'生成讲解课件 '+r.name},[editorIcon('book')]):null,
      r.lectureHref?h('a',{class:'ed-icon-only',href:r.lectureHref,target:'_blank',rel:'noopener noreferrer',title:'打开已发布试卷的讲解与批注','aria-label':'讲解 '+r.name},[editorIcon('board')]):null,
      r.menu?h('button',{class:'ed-icon-only',title:r.name+' 更多操作','aria-label':r.name+' 更多操作',onClick:r.menu},[editorIcon('more')]):null
    ]))
  ])
  // Standard keyed VNodes, rather than optimized fragments: pruning a tree can remove and restore nonadjacent rows.
  return ()=>h('section',{class:'wb-catalog','aria-label':p.title,'aria-description':p.description},[
    h('div',{class:'wb-catalog-card'},[
     h('div',{class:'wb-list-tools'},[
       ...(slots.actions?[h('header',{class:'wb-catalog-titlebar'},[
         h('div',{class:'wb-catalog-heading'},[h('h1',p.title),h('small','共 '+(p.total??p.rows.length)+' 项')]),
         h('div',{class:'wb-list-actions wb-head-actions'},slots.actions())
       ])]:[]),
       h('div',{class:'wb-catalog-filters'},[
         h('nav',{class:'wb-view-tabs','aria-label':'列表范围'},p.filters.map(f=>h('button',{key:f.value,class:{active:p.filter===f.value},'aria-pressed':p.filter===f.value,onClick:()=>p.onFilter?.(f.value)},f.label))),
         h('input',{type:'search',class:'wb-search','aria-label':p.queryLabel,placeholder:p.queryLabel,value:p.query,onInput:(e:Event)=>p.onQuery?.((e.target as HTMLInputElement).value)}),
         ...(slots.filters?.()??[])
       ])
     ]),
     ...(slots.compose?.()??[]),
     h('div',{class:'wb-table-scroll',role:'region','aria-label':p.title+'列表'},[
       h('table',{class:'wb-catalog-table'},[
        h('thead',[h('tr',[p.nameLabel,'类型','内容 / 范围','状态','操作'].map(t=>h('th',{scope:'col'},t)))]),
        h('tbody',p.rows.map(row))
       ]),
       p.rows.length?null:h('div',{class:'wb-empty'},p.emptyText)
     ]),
     h('footer',{class:['wb-list-footer',slots.footerNote&&'has-note']},[slots.footerNote?h('span',{class:'wb-list-note'},slots.footerNote()):null,h('span',{class:'wb-list-count'},(p.total!==undefined&&p.total!==p.rows.length?'显示 '+p.rows.length+' / ':'')+'共 '+(p.total??p.rows.length)+' 项')])
    ]),
    ...(slots.extra?.()??[])
  ])
 }
})
export const WorkbenchPanel = defineComponent({
 props:{title:String,meta:String,bodyClass:String,bodyRef:Function as PropType<(el:HTMLElement|null)=>void>},
 setup(p,{slots}) {
  return ()=> <section class="wb-panel">
   <header class="wb-panel-head"><b>{p.title}</b>{p.meta&&<small>{p.meta}</small>}<div class="v2-spacer"/><div class="wb-panel-actions">{slots.actions?.()}</div></header>
   {slots.toolbar?.()}
   <div class={['wb-panel-body',p.bodyClass]} ref={el=>p.bodyRef?.(el instanceof HTMLElement?el:null)}>{slots.default?.()}</div>
  </section>
 }
})

export const WorkbenchRow=defineComponent({
 props:{title:{type:String,required:true},meta:String,number:[String,Number],active:Boolean,child:Boolean,selectable:Boolean,checked:Boolean,disabled:Boolean,question:Boolean,uid:Number,selectLabel:String,menuLabel:String,
  onSelect:Function as PropType<()=>void>,onToggle:Function as PropType<()=>void>,onMenu:Function as PropType<(e:MouseEvent)=>void>},
 setup(p){
   return ()=> <div class={['wb-directory-row',p.active&&'active',p.child&&'child']} data-uid={p.uid} onContextmenu={p.onMenu}>
     {p.selectable&&<input type="checkbox" aria-label={p.selectLabel||'选择项目'} disabled={p.disabled} checked={p.checked} onChange={p.onToggle}/>}
     <button class="wb-row-select v2-q-select qhead" title={p.title} aria-current={p.active?"true":undefined} onClick={p.onSelect}><span class="v2-number">{p.number}</span><span class="v2-two-lines"><b>{p.title}</b>{p.meta&&<small>{p.meta}</small>}</span></button>
     {(p.question||p.onMenu)&&<button class="ed-icon-only" data-question-menu={p.question?"":undefined} title={p.menuLabel||'更多操作'} aria-label={p.menuLabel||'更多操作'} disabled={p.disabled} onClick={p.onMenu}>{editorIcon('more')}</button>}
   </div>
 }
})
