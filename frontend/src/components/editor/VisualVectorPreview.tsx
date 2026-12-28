import { computed,defineComponent,nextTick,onBeforeUnmount,ref,watch } from 'vue'
import { loadServerSession,request } from '../../shared/api/server-api'
import { operations,validateVectorScene,vectorFrame,vectorMatchesQuestion } from '../../features/learning/visual-vector'
import type {VectorScene,VectorElement,VectorStep,Operation} from '../../features/learning/visual-vector'
import './VisualVectorPreview.scss'

/** Opt-in editor-only draft preview. Does not change question data, publish, or expose answer hints. */
export default defineComponent({
 name:'VisualVectorPreview',
 props:{questionGid:{type:String,required:true},dirty:{type:Boolean,default:false}},
 setup(props){
   const dialog=ref<HTMLDialogElement>(),active=ref(false),busy=ref(false),message=ref(''),raw=ref(''),rev=ref(0),step=ref(0),selected=ref('')
   const visible=new URLSearchParams(location.search).get('visualScenePreview')==='1'
   let cancel:AbortController|null=null
   const parsed=computed(()=>{try{if(new TextEncoder().encode(raw.value).length>262144)throw Error();return validateVectorScene(JSON.parse(raw.value))}catch{return {scene:null,issues:['BAD_SCENE']}}})
   const matching=computed(()=>!!parsed.value.scene&&vectorMatchesQuestion(parsed.value.scene,props.questionGid,rev.value))
   const renderable=computed(()=>matching.value?parsed.value.scene:null)
   const frame=computed(()=>renderable.value?vectorFrame(renderable.value,Math.min(step.value,renderable.value.steps.length)):[])
   const prior=computed(()=>renderable.value?vectorFrame(renderable.value,Math.max(0,Math.min(step.value-1,renderable.value.steps.length))):[])
   watch(raw,()=>{step.value=0;selected.value='';message.value=''})
   function close(){cancel?.abort();cancel=null;active.value=false;raw.value='';message.value='';rev.value=0;busy.value=false;if(dialog.value?.open)dialog.value.close()}
   watch(()=>[props.questionGid,props.dirty],()=>{if(active.value)close()})
   onBeforeUnmount(close)
   async function open(){
     if(!visible||props.dirty||!props.questionGid)return
     const session=loadServerSession();if(!session)return
     const gid=props.questionGid
     active.value=true;busy.value=true;message.value='正在检查真实题目版本…'
     await nextTick();dialog.value?.showModal()
     const controller=new AbortController();cancel=controller
     try{
       const info=await request<{questionGid:string;questionRev:number;previewOnly:boolean}>(session,'/v1/editor/questions/'+encodeURIComponent(gid)+'/scene/preview-info',{signal:controller.signal})
       if(!active.value||cancel!==controller||info.questionGid!==gid||!info.previewOnly)throw Error('题目已改变')
       rev.value=info.questionRev
       const draft:VectorScene={schemaVersion:1,kind:'vector2d',sceneId:'manual-'+crypto.randomUUID(),questionGid:gid,questionRev:rev.value,sceneRev:1,assetHashes:[],layers:[{id:'base',z:0}],elements:[],groups:[],steps:[]}
       raw.value=JSON.stringify(draft,null,2);message.value='空白手工草稿。编辑坐标或手动添加图元，不能自动推断原题。'
     }catch(e){if(!controller.signal.aborted)message.value=e instanceof Error?e.message:'预检不可用'}
     finally{if(cancel===controller)busy.value=false}
   }
   function edit(action:(s:VectorScene)=>void){
     try{
       const draft=JSON.parse(raw.value) as VectorScene
       if(draft.questionGid!==props.questionGid||draft.questionRev!==rev.value||draft.kind!=='vector2d')return
       action(draft);raw.value=JSON.stringify(draft,null,2)
     }catch{message.value='请先修正 JSON 格式。'}
   }
   function add(kind:VectorElement['kind']){
     edit(s=>{
       if(s.elements.length>=128||!s.layers.length)return
       const ident='element-'+crypto.randomUUID()
       const point={x:.5,y:.5},a={x:.3,y:.4},b={x:.6,y:.6},c={x:.6,y:.3}
       s.elements.push({id:ident,kind,layerId:s.layers[0]!.id,center:point,points:kind==='point'?[point]:kind==='line'?[a,b]:[a,b,c],allowedOperations:[...operations]})
     })
   }
   function addStep(op:Operation){
     const first=renderable.value?.elements[0];if(!first)return
     const target=selected.value||first.id
     edit(s=>{
       if(s.steps.length>=64)return
       const item:VectorStep={id:'step-'+crypto.randomUUID(),label:op,targetType:'element',targetId:target,operation:op,quarterTurns:op==='rotate'?1:0,dx:op==='translate' ? 0.05 : 0,dy:0}
       s.steps.push(item)
     })
   }
   async function verify(){
     if(!renderable.value||props.dirty)return
     const session=loadServerSession();if(!session)return
     const controller=new AbortController();cancel?.abort();cancel=controller
     busy.value=true;message.value='正在核对题目版本、图元和全部步骤…'
     const draft=raw.value
     try{
       const result=await request<{valid:boolean;previewOnly:boolean;readyToPublish:boolean;questionRev:number;issues:{field:string;code:string}[]}>(session,
        '/v1/editor/questions/'+encodeURIComponent(props.questionGid)+'/scene/validate',{method:'POST',headers:{'content-type':'application/json'},body:draft,signal:controller.signal})
       if(!active.value||cancel!==controller||raw.value!==draft)return
       message.value=result.valid&&result.previewOnly&&!result.readyToPublish&&result.questionRev===rev.value
        ?'只读预检通过。草稿未保存、未发布，不进入学习端。'
        :result.issues.map(i=>i.field+' '+i.code).join('；')||'版本或预检状态不一致'
     }catch(e){if(!controller.signal.aborted)message.value=e instanceof Error?e.message:'预检失败'}
     finally{if(cancel===controller)busy.value=false}
   }
   function draw(e:VectorElement,previous=false){
     const p=e.points.map(p=>[p.x*300,p.y*300]),path=p.map(a=>a.join(',')).join(' ')
     const color=selected.value===e.id?'var(--primary)':'var(--text)'
     return <g key={(previous?'before-':'after-')+e.id} opacity={previous ? 0.35 : 1} onClick={()=>selected.value=e.id}>
       {e.kind==='point'?<circle cx={p[0]![0]} cy={p[0]![1]} r="4" fill={color}/>:e.kind==='polygon'
        ?<polygon points={path} stroke={color} stroke-width="2.5" fill="none"/>
        :<polyline points={path} stroke={color} stroke-width="2.5" fill="none" />}
     </g>
   }
   return ()=>visible&&props.questionGid?<>
     <button disabled={props.dirty} title={props.dirty?'先保存当前题目':'开发预览，不发布'} onClick={()=>void open()}>矢量预检</button>
     {active.value?<dialog class="vector-preview-dialog" ref={dialog} aria-label="手工矢量预检" onCancel={e=>{e.preventDefault();close()}}>
       <header><h2>手工矢量场景 · 开发预览</h2><button onClick={close}>关闭</button></header>
       <p>仅编辑当前已保存题目的独立草稿。坐标为 0–1，点、线、路径、多边形与图层/分组可手工配置，不执行任何脚本。关闭即清空。</p>
       {rev.value>0?<><div class="vector-preview-toolbar">
         {(['point','line','path','polygon'] as const).map((k,i)=><button disabled={busy.value} onClick={()=>add(k)}>＋{['点','线','路径','多边形'][i]}</button>)}
         <button disabled={busy.value||!renderable.value} onClick={()=>addStep('mirrorX')}>＋镜像步骤</button>
         <button disabled={busy.value||!renderable.value} onClick={()=>addStep('rotate')}>＋旋转步骤</button>
         <button disabled={busy.value||!renderable.value} onClick={()=>addStep('translate')}>＋平移步骤</button>
       </div>
       <div class="vector-preview-grid">
         <label>结构化配置（可手工编辑图层、组、中心、允许操作和步骤）<textarea disabled={busy.value} rows={16} value={raw.value} onInput={e=>raw.value=(e.target as HTMLTextAreaElement).value}/></label>
         <div>
           {renderable.value?<><svg viewBox="0 0 300 300" role="img" aria-label="逐步矢量对照图">
             {step.value>0?prior.value.map(e=>draw(e,true)):null}{frame.value.map(e=>draw(e))}
           </svg>
           <div class="vector-preview-toolbar"><button disabled={step.value<=0} onClick={()=>step.value--}>上一帧</button>
             <span>{step.value} / {renderable.value.steps.length}</span><button disabled={step.value>=renderable.value.steps.length} onClick={()=>step.value++}>下一帧</button>
             <button onClick={()=>step.value=0}>复位</button></div>
           <p>{step.value>0?renderable.value.steps[step.value-1]?.label:'原始图元'}{selected.value?' · 选中 '+selected.value:''}</p>
           <label>选中图元 <select value={selected.value} onChange={e=>selected.value=(e.target as HTMLSelectElement).value}>
             <option value="">全部</option>{renderable.value.elements.map(e=><option value={e.id}>{e.id}</option>)}</select></label></>
           :<p role="status">补齐或修正配置后才显示：{parsed.value.issues.join('、')||'真实题目版本不匹配'}</p>}
         </div>
       </div>
       <button class="primary" disabled={busy.value||!renderable.value||props.dirty} onClick={()=>void verify()}>服务端只读预检</button></>:null}
       <p role="status">{message.value}</p>
     </dialog>:null}
   </>:null
 },
})
