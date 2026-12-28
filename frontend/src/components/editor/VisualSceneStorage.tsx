import {computed,defineComponent,Fragment,h,nextTick,onBeforeUnmount,ref,watch} from 'vue'
import {loadServerSession,request} from '../../shared/api/server-api'
import {useVisualDialogConfirm} from '../../features/editor/visual-dialog-confirm'
import {validateLocalMesh} from '../../features/learning/visual-local-mesh'
import {sha256Hex} from '@fenbi/contracts/offline'
import VisualMeshWireframe from './VisualMeshWireframe'
import './VisualVectorPreview.scss'
type Kind='vector2d'|'cube-net'|'static-mesh'
type Scene=Record<string,unknown>
type Draft={kind:Kind;questionGid:string;questionRev:number;questionFingerprint?:string;draftRev:number;stale:boolean;scene:Scene|null;readyToPublish:boolean;publishedRevision:number|null;publishedStale:boolean;learningEnabled:boolean;meshHash?:string|null;humanReviewed?:boolean}
type Saved={draftRev:number;sceneHash:string;updatedAt?:number;readyToPublish:boolean;learningEnabled:boolean;meshHash?:string|null;humanReviewed?:boolean}
type Published={publishedRevision:number;snapshotHash:string;learningEnabled:boolean}
const blankMesh=()=>JSON.stringify({vertices:[],triangles:[]},null,2)
const sha=async(raw:string)=>sha256Hex(raw)
const validFingerprint=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)

export default defineComponent({
 name:'VisualSceneStorage',
 props:{questionGid:{type:String,required:true},dirty:{type:Boolean,default:false}},
 setup(props){
  const show=new URLSearchParams(location.search).get('visualSceneStorage')==='1'
  const dialog=ref<HTMLDialogElement>(),trigger=ref<HTMLButtonElement>(),opened=ref(false),busy=ref(false),kind=ref<Kind>('vector2d'),info=ref<Draft|null>(null)
  const raw=ref(''),savedRaw=ref(''),message=ref(''),publishedHash=ref(''),reviewNote=ref(''),meshRebound=ref(false)
  let controller:AbortController|null=null
  const edited=computed(()=>raw.value!==savedRaw.value)
  const isMesh=computed(()=>kind.value==='static-mesh')
  const previewMesh=computed(()=>{if(!isMesh.value||raw.value.length>512*1024)return null;try{return validateLocalMesh(JSON.parse(raw.value)).mesh}catch{return null}})
  const root=()=>'/v1/editor/questions/'+encodeURIComponent(props.questionGid)+'/scene/'+kind.value
  function close(){controller?.abort();controller=null;opened.value=false;info.value=null;raw.value='';savedRaw.value='';busy.value=false;message.value='';publishedHash.value='';reviewNote.value='';meshRebound.value=false;if(dialog.value?.open)dialog.value.close();void nextTick(()=>trigger.value?.focus())}
  watch(()=>[props.questionGid,props.dirty],()=>{if(opened.value)close()})
  onBeforeUnmount(close)
  async function run(f:(c:AbortController)=>Promise<void>){
   if(busy.value||!opened.value||props.dirty)return
   const c=new AbortController();controller?.abort();controller=c;busy.value=true;message.value=''
   try{await f(c)}catch(e){if(!c.signal.aborted)message.value=e instanceof Error?e.message:'操作失败，草稿未覆盖'}
   finally{if(controller===c)busy.value=false}
  }
  function current(c:AbortController){return opened.value&&controller===c&&!c.signal.aborted}
  function template(d:Draft){
   const common={schemaVersion:1,kind:d.kind,questionGid:d.questionGid,questionRev:d.questionRev,sceneRev:d.draftRev+1,sceneId:'manual-'+crypto.randomUUID(),assetHashes:[]}
   return d.kind==='vector2d'?{...common,layers:[{id:'base',z:0}],elements:[],groups:[],steps:[]}:{...common,faces:[]}
  }
  function base(d:Draft){return {schemaVersion:1,baseQuestionRev:d.questionRev,baseDraftRev:d.draftRev,...(d.kind==='static-mesh'?{baseQuestionFingerprint:d.questionFingerprint}:{})}}
  async function load(){
   await run(async c=>{
    const session=loadServerSession();if(!session)throw Error('请先登录')
    const d=await request<Draft>(session,root()+'/draft',{signal:c.signal})
    if(!current(c))return
    if(d.questionGid!==props.questionGid||d.kind!==kind.value||d.learningEnabled)throw Error('数据版本不匹配')
    if(d.kind==='static-mesh'){
     if(!validFingerprint(d.questionFingerprint))throw Error('缺少题面指纹，禁止保存')
     if(d.scene){
      const mesh=d.scene.meshJson
      if(typeof mesh!=='string'||!validFingerprint(d.meshHash)||d.scene.meshHash!==d.meshHash||!validateLocalMesh(JSON.parse(mesh)).mesh||await sha(mesh)!==d.meshHash)throw Error('服务端网格校验失败')
      if(!current(c))return
      raw.value=mesh
      reviewNote.value=d.humanReviewed&&typeof (d.scene.humanReview as Record<string,unknown>|null)?.note==='string'?String((d.scene.humanReview as Record<string,unknown>).note):''
     }else{raw.value=blankMesh();reviewNote.value=''}
     meshRebound.value=false
    }else raw.value=JSON.stringify(d.scene??template(d),null,2)
    info.value=d;savedRaw.value=raw.value;publishedHash.value=''
    message.value=d.stale?'题面已更新；历史配置保留但不能直接发布。请新建配置并逐项核对。':d.draftRev?'已加载服务端草稿':'新建独立场景草稿'
   })
  }
  async function open(){if(!show||props.dirty)return;opened.value=true;await nextTick();dialog.value?.showModal();await load()}
  const {confirmAction}=useVisualDialogConfirm(dialog,()=>opened.value&&!props.dirty,()=>busy.value)
  async function changeKind(value:Kind,event:Event){
   if(edited.value&&!await confirmAction('切换类型','切换类型将放弃尚未保存的编辑。','继续切换')){(event.target as HTMLSelectElement).value=kind.value;return}
   kind.value=value;info.value=null;await load()
  }
  async function reload(){if(!edited.value||await confirmAction('重新加载','放弃未保存编辑并重新加载？','放弃并加载'))await load()}
  async function fresh(){
   const d=info.value;if(!d||!await confirmAction('新建配置','按当前题面版本新建配置？历史已发布版不变。','新建'))return
   if(d.kind==='static-mesh'){raw.value=blankMesh();reviewNote.value='';meshRebound.value=true}
   else raw.value=JSON.stringify(template(d),null,2)
   message.value='请依据当前题面人工编辑后保存。'
  }
  async function save(){
   await run(async c=>{
    const session=loadServerSession(),d=info.value;if(!d||!session)return
    let spec:Scene
    if(d.kind==='static-mesh'){
     if(d.stale&&!meshRebound.value)throw Error('旧题面配置不能直接保存，请先按当前题面新建')
     if(!validFingerprint(d.questionFingerprint)||new TextEncoder().encode(raw.value).length>512*1024)throw Error('题面指纹或网格字节不合法')
     const mesh=validateLocalMesh(JSON.parse(raw.value))
     if(!mesh.mesh)throw Error('网格校验失败：'+mesh.code)
     const meshHash=await sha(raw.value)
     if(!current(c))return
     spec={schemaVersion:1,kind:'static-mesh',questionGid:d.questionGid,questionRev:d.questionRev,sceneRev:d.draftRev+1,
      sceneId:!meshRebound.value&&typeof d.scene?.sceneId==='string'?d.scene.sceneId:'manual-'+crypto.randomUUID(),assetHashes:[],meshJson:raw.value,meshHash,humanReview:null}
    }else{
     spec=JSON.parse(raw.value) as Scene
     if(spec.questionGid!==d.questionGid||spec.questionRev!==d.questionRev||spec.kind!==kind.value)throw Error('必须先核对当前题面并使用相符版本')
     spec.sceneRev=d.draftRev+1
    }
    const result=await request<Saved>(session,root()+'/draft',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({...base(d),scene:spec}),signal:c.signal})
    if(!current(c))return
    if(result.draftRev!==d.draftRev+1||result.learningEnabled||
      (d.kind==='static-mesh'?(result.readyToPublish||result.humanReviewed||result.meshHash!==spec.meshHash):!result.readyToPublish))throw Error('草稿回执不匹配，请重新加载')
    if(d.kind!=='static-mesh')raw.value=JSON.stringify(spec,null,2)
    else{reviewNote.value='';meshRebound.value=false}
    savedRaw.value=raw.value;info.value={...d,draftRev:result.draftRev,scene:spec,stale:false,readyToPublish:result.readyToPublish,meshHash:result.meshHash,humanReviewed:result.humanReviewed}
    message.value=d.kind==='static-mesh'?'已保存网格修订 '+result.draftRev+'，需要确认人工复核。':'已保存草稿 '+result.draftRev+'，尚未冻结发布。'
   })
  }
  async function review(){
   const d=info.value,note=reviewNote.value.trim(),exactRaw=raw.value
   if(!d||d.kind!=='static-mesh'||d.stale||edited.value||d.humanReviewed||!validFingerprint(d.meshHash)||!note||note.length>500)return
   if(await sha(exactRaw)!==d.meshHash){message.value='校正内容已变，重新保存后再复核';return}
   if(!await confirmAction('人工复核精确网格','确认已逐项人工校正当前题面版本 '+d.questionRev+'、草稿 '+d.draftRev+'，网格 SHA-256：'+d.meshHash+'。复核不会自动发布。','确认人工复核')||info.value!==d||raw.value!==exactRaw||reviewNote.value.trim()!==note)return
   await run(async c=>{
    const session=loadServerSession();if(!session)return
    const r=await request<Saved>(session,root()+'/review',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...base(d),meshHash:d.meshHash,reviewNote:note,confirmed:true}),signal:c.signal})
    if(!current(c))return
    if(r.draftRev!==d.draftRev+1||!r.readyToPublish||!r.humanReviewed||r.meshHash!==d.meshHash||r.learningEnabled)throw Error('复核回执不匹配，请重新加载')
    info.value={...d,draftRev:r.draftRev,readyToPublish:true,humanReviewed:true}
    message.value='人工复核已确认（修订 '+r.draftRev+'）；请另行确认冻结。'
   })
  }
  async function publish(){
   const d=info.value;if(!d||edited.value||d.stale||!d.readyToPublish||(d.kind==='static-mesh'&&!d.humanReviewed))return
   if(!await confirmAction('冻结 QA 版本','冻结当前场景为不可修改的 QA 版本，不会开放学习入口。','确认冻结'))return
   await run(async c=>{
    const session=loadServerSession();if(!session)return
    const p=await request<Published>(session,root()+'/publish',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(base(d)),signal:c.signal})
    if(!current(c))return
    if(p.publishedRevision!==d.draftRev||p.learningEnabled)throw Error('发布回执不匹配')
    info.value={...d,publishedRevision:p.publishedRevision,publishedStale:false};publishedHash.value=p.snapshotHash
    message.value='QA 版本 '+p.publishedRevision+' 已冻结；正式学习入口仍关闭。'
   })
  }
  // Standard keyed VNodes avoid Vue JSX optimized block patching when switching between differing draft shapes.
  function btn(text:string,action:()=>void|Promise<void>,disabled=false,cls?:string){return h('button',{disabled,class:cls,onClick:()=>void action()},text)}
  return ()=>{
   if(!show)return null
   const d=info.value,mesh=isMesh.value
   const children=[
    h('header',[h('h2','场景草稿与冻结版本（QA）'),btn('关闭',close)]),
    h('p','只保存手工创建或校正的几何配置。不会修改题目、答案或成绩；不向学习端开放。'),
    h('div',{class:'vector-preview-toolbar'},[
     h('label',['场景类型 ',h('select',{'aria-label':'场景类型',value:kind.value,disabled:busy.value,onChange:(e:Event)=>void changeKind((e.target as HTMLSelectElement).value as Kind,e)},[
       h('option',{value:'vector2d'},'平面矢量'),h('option',{value:'cube-net'},'六面折纸盒'),h('option',{value:'static-mesh'},'静态网格（人工复核）')
     ])]),btn('重新加载',reload,busy.value),btn('按当前题面新建',fresh,busy.value||!d)
    ]),
   ]
   if(d){
    const fields=[
     h('p','题目版本 '+d.questionRev+' · 草稿 '+d.draftRev+' · 已冻结 '+(d.publishedRevision??'无')+(d.stale?' · 旧题面':'')),
     h('label',[mesh?'粘贴并校正几何 JSON（仅 vertices、triangles）':'结构化场景 JSON',
      h('textarea',{'aria-label':'场景草稿内容',disabled:busy.value,rows:12,value:raw.value,class:'visual-scene-storage-area',onInput:(e:Event)=>raw.value=(e.target as HTMLTextAreaElement).value})
     ]),
    ]
    if(mesh){
     fields.push(h('div',{class:'vector-preview-grid'},[previewMesh.value?h(VisualMeshWireframe,{mesh:previewMesh.value,label:'当前精确校正网格'}):h('p','待输入有效静态网格'),h('p',edited.value?'未保存校正预览；保存后才能人工复核。':'已保存精确校正预览；人工复核后方能冻结。')]))
     fields.push(h('p','复核状态：'+(edited.value?'已编辑，须保存后重新复核':d.humanReviewed?'当前修订已人工复核':'未复核，不能冻结')))
     if(d.meshHash)fields.push(h('p',['已保存网格 SHA-256：',h('code',d.meshHash)]))
     fields.push(h('label',['人工复核说明',h('textarea',{'aria-label':'人工复核说明',disabled:busy.value||d.humanReviewed,maxlength:500,rows:3,value:reviewNote.value,class:'visual-scene-storage-area',onInput:(e:Event)=>reviewNote.value=(e.target as HTMLTextAreaElement).value})]))
    }
    const actions=[btn('保存新修订',save,busy.value||!edited.value||(mesh&&d.stale&&!meshRebound.value))]
    if(mesh)actions.push(btn('人工复核',review,busy.value||edited.value||d.stale||!!d.humanReviewed||!d.draftRev||!reviewNote.value.trim()))
    actions.push(btn('冻结 QA 版本',publish,busy.value||edited.value||d.stale||!d.readyToPublish||(mesh&&!d.humanReviewed),'primary'))
    fields.push(h('div',{class:'vector-preview-toolbar'},actions))
    if(publishedHash.value)fields.push(h('p',['快照 SHA-256：',h('code',publishedHash.value)]))
    children.push(h('div',{key:d.kind},fields))
   }
   children.push(h('p',{role:'status'},message.value))
   return h(Fragment,[h('button',{disabled:props.dirty,ref:trigger,onClick:()=>void open()},'场景草稿'),
    opened.value?h('dialog',{class:'vector-preview-dialog','aria-label':'场景草稿与版本',ref:dialog,onCancel:(e:Event)=>{e.preventDefault();close()}},children):null])
  }
 },
})