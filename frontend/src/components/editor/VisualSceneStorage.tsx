import {computed,defineComponent,nextTick,onBeforeUnmount,ref,watch} from 'vue'
import {loadServerSession,request} from '../../shared/api/server-api'
import './VisualVectorPreview.scss'
type Kind='vector2d'|'cube-net'
type Scene=Record<string,unknown>
type Draft={kind:Kind;questionGid:string;questionRev:number;draftRev:number;stale:boolean;scene:Scene|null;readyToPublish:boolean;publishedRevision:number|null;publishedStale:boolean;learningEnabled:boolean}
type Saved={draftRev:number;sceneHash:string;readyToPublish:boolean;learningEnabled:boolean}
type Published={publishedRevision:number;snapshotHash:string;learningEnabled:boolean}

export default defineComponent({
 name:'VisualSceneStorage',
 props:{questionGid:{type:String,required:true},dirty:{type:Boolean,default:false}},
 setup(props){
  const show=new URLSearchParams(location.search).get('visualSceneStorage')==='1'
  const dialog=ref<HTMLDialogElement>(),opened=ref(false),busy=ref(false),kind=ref<Kind>('vector2d'),info=ref<Draft|null>(null)
  const raw=ref(''),savedRaw=ref(''),message=ref(''),publishedHash=ref('')
  let controller:AbortController|null=null
  const edited=computed(()=>raw.value!==savedRaw.value)
  const root=()=>'/v1/editor/questions/'+encodeURIComponent(props.questionGid)+'/scene/'+kind.value
  function close(){controller?.abort();controller=null;opened.value=false;info.value=null;raw.value='';savedRaw.value='';busy.value=false;message.value='';publishedHash.value='';if(dialog.value?.open)dialog.value.close()}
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
  async function load(){
   await run(async c=>{
    const session=loadServerSession();if(!session)throw Error('请先登录')
    const d=await request<Draft>(session,root()+'/draft',{signal:c.signal})
    if(!current(c))return
    if(d.questionGid!==props.questionGid||d.kind!==kind.value||d.learningEnabled)throw Error('数据版本不匹配')
    info.value=d;raw.value=JSON.stringify(d.scene??template(d),null,2);savedRaw.value=raw.value;publishedHash.value=''
    message.value=d.stale?'题面已更新；历史配置保留但不能直接发布。请新建配置并逐项核对。':d.draftRev?'已加载服务端草稿':'新建独立场景草稿'
   })
  }
  async function open(){if(!show||props.dirty)return;opened.value=true;await nextTick();dialog.value?.showModal();await load()}
  async function changeKind(value:Kind){if(edited.value&&!window.confirm('切换类型将放弃尚未保存的编辑，继续？'))return;kind.value=value;info.value=null;await load()}
  function fresh(){if(!info.value||!window.confirm('按当前题面版本新建配置？历史已发布版不变。'))return;raw.value=JSON.stringify(template(info.value),null,2);message.value='请依据当前题面人工编辑后保存。'}
  async function save(){
   await run(async c=>{
    const session=loadServerSession(),d=info.value;if(!d||!session)return
    const spec=JSON.parse(raw.value) as Scene
    if(spec.questionGid!==d.questionGid||spec.questionRev!==d.questionRev||spec.kind!==kind.value)throw Error('必须先核对当前题面并使用相符版本')
    spec.sceneRev=d.draftRev+1
    const result=await request<Saved>(session,root()+'/draft',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({schemaVersion:1,baseQuestionRev:d.questionRev,baseDraftRev:d.draftRev,scene:spec}),signal:c.signal})
    if(!current(c))return
    if(result.draftRev!==d.draftRev+1||!result.readyToPublish||result.learningEnabled)throw Error('草稿回执不匹配，请重新加载')
    raw.value=JSON.stringify(spec,null,2);savedRaw.value=raw.value;info.value={...d,draftRev:result.draftRev,scene:spec,stale:false,readyToPublish:true}
    message.value='已保存草稿 '+result.draftRev+'，尚未冻结发布。'
   })
  }
  async function publish(){
   const d=info.value;if(!d||edited.value||d.stale||!d.readyToPublish)return
   if(!window.confirm('冻结当前场景为不可修改的 QA 版本？不会开放学习入口。'))return
   await run(async c=>{
    const session=loadServerSession();if(!session)return
    const p=await request<Published>(session,root()+'/publish',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({schemaVersion:1,baseQuestionRev:d.questionRev,baseDraftRev:d.draftRev}),signal:c.signal})
    if(!current(c))return
    if(p.publishedRevision!==d.draftRev||p.learningEnabled)throw Error('发布回执不匹配')
    info.value={...d,publishedRevision:p.publishedRevision,publishedStale:false};publishedHash.value=p.snapshotHash
    message.value='QA 版本 '+p.publishedRevision+' 已冻结；正式学习入口仍关闭。'
   })
  }
  return ()=>show?<><button disabled={props.dirty} onClick={()=>void open()}>场景草稿</button>{opened.value?<dialog class="vector-preview-dialog" aria-label="场景草稿与版本" ref={dialog} onCancel={e=>{e.preventDefault();close()}}>
   <header><h2>场景草稿与冻结版本（QA）</h2><button onClick={close}>关闭</button></header>
   <p>只保存手工创建的几何配置。不会修改题目、答案或成绩；不向学习端开放。</p>
   <div class="vector-preview-toolbar"><label>场景类型 <select value={kind.value} disabled={busy.value} onChange={e=>void changeKind((e.target as HTMLSelectElement).value as Kind)}><option value="vector2d">平面矢量</option><option value="cube-net">六面折纸盒</option></select></label>
   <button disabled={busy.value} onClick={()=>{if(!edited.value||window.confirm('放弃未保存编辑并重新加载？'))void load()}}>重新加载</button>
   <button disabled={busy.value||!info.value} onClick={fresh}>按当前题面新建</button></div>
   {info.value?<><p>题目版本 {info.value.questionRev} · 草稿 {info.value.draftRev} · 已冻结 {info.value.publishedRevision??'无'}{info.value.stale?' · 旧题面':''}</p>
    <label>结构化场景 JSON<textarea disabled={busy.value} rows={16} value={raw.value} style={{display:'block',width:'100%',boxSizing:'border-box'}} onInput={e=>raw.value=(e.target as HTMLTextAreaElement).value}/></label>
    <div class="vector-preview-toolbar"><button disabled={busy.value||!edited.value} onClick={()=>void save()}>保存新修订</button>
    <button class="primary" disabled={busy.value||edited.value||info.value.stale||!info.value.readyToPublish} onClick={()=>void publish()}>冻结 QA 版本</button></div>
    {publishedHash.value?<p>快照 SHA-256：<code>{publishedHash.value}</code></p>:null}</>:null}
   <p role="status">{message.value}</p></dialog>:null}</>:null
 },
})