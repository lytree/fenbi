import {computed,defineComponent,h,nextTick,onBeforeUnmount,ref,watch,type PropType} from 'vue'
import type {LearningAnswer,LearningRecord} from '../../features/learning/learning-model'
import {reviewImageBinding} from '../../features/learning/visual-image-review'
import {verifyReviewedMesh,meshWireframe,meshSolidView,meshPrismView,visualMeshQuestionFingerprint,type MeshView} from '../../features/learning/visual-mesh-review'
import type {LocalMesh} from '../../features/learning/visual-local-mesh'
import {certifyConvexMesh,type ConvexMeshProof} from '../../features/learning/visual-mesh-solid'
import {certifyConcavePrism,type ConcavePrismProof} from '../../features/learning/visual-mesh-prism'
import {loadServerSession,request,type ServerSession} from '../../shared/api/server-api'
import '../editor/VisualVectorPreview.scss'
type Published={schemaVersion:1;kind:string;recordGid:string;questionGid:string;position:number;questionRev:number;questionFingerprint:string;sceneRevision:number;publishedAt:number;recordSubmittedAt:number;snapshotFrozenAt:number;snapshotSchemaVersion:number;snapshotHash:string;sceneJson:string;answerEditable:boolean}
const sessionSame=(s:ServerSession)=>{const current=loadServerSession();return !!current&&current.baseUrl===s.baseUrl&&current.token===s.token&&current.accountId===s.accountId}
export default defineComponent({
 name:'VisualMeshReview',
 props:{record:{type:Object as PropType<LearningRecord>,required:true},answer:{type:Object as PropType<LearningAnswer>,required:true},currentPosition:{type:Number,required:true}},
 setup(props){
  const binding=computed(()=>props.currentPosition===props.answer.position&&(props.answer.snapshotSourceQuestionRev??0)>0&&visualMeshQuestionFingerprint(props.answer)===props.answer.snapshotFingerprint?reviewImageBinding(props.record,props.answer):null)
  const available=ref(false),dialog=ref<HTMLDialogElement>(),active=ref(false),busy=ref(false),notice=ref(''),mesh=ref<LocalMesh|null>(null),revision=ref(0)
  const view=ref<MeshView>('rotate'),yaw=ref(25),pitch=ref(-25),solid=ref(false),proof=ref<ConvexMeshProof|ConcavePrismProof|null>(null)
  let cap:AbortController|null=null,read:AbortController|null=null,session:ServerSession|null=null
  function reset(){view.value='rotate';yaw.value=25;pitch.value=-25}
  function close(){read?.abort();read=null;active.value=false;mesh.value=null;proof.value=null;solid.value=false;busy.value=false;notice.value='';revision.value=0;reset();if(dialog.value?.open)dialog.value.close()}
  async function capability(){close();cap?.abort();available.value=false;session=null
   const b=binding.value,s=loadServerSession();if(!b||!s)return
   const c=new AbortController();cap=c
   try{const r=await request<{enabled:boolean;schemaVersion:number;kinds:string[]}>(s,'/v1/visual-scene-review/status',{signal:c.signal})
    if(cap===c&&!c.signal.aborted&&binding.value===b&&sessionSame(s)&&r.enabled===true&&r.schemaVersion===1&&Array.isArray(r.kinds)&&r.kinds.includes('static-mesh')){session=s;available.value=true}
   }catch{/* Older centers or disabled capability never expose the tool. */}
  }
  watch(binding,()=>void capability(),{immediate:true})
  function onStorage(){if(session&&!sessionSame(session)){available.value=false;session=null;cap?.abort();close()}}
  window.addEventListener('storage',onStorage)
  onBeforeUnmount(()=>{window.removeEventListener('storage',onStorage);cap?.abort();close()})
  async function open(){
   if(active.value||!available.value||!session||!sessionSame(session)||!binding.value)return
   const s=session,b=binding.value,r=props.record,a=props.answer,c=new AbortController();read?.abort();read=c;mesh.value=null;proof.value=null;solid.value=false;active.value=true;busy.value=true;notice.value='正在核对历史题版与人工复核场景…'
   await nextTick();if(read!==c)return;dialog.value?.showModal()
   try{
    const x=await request<Published>(s,'/v1/records/'+encodeURIComponent(r.gid)+'/questions/'+encodeURIComponent(a.gid)+'/visual-scene/static-mesh',{signal:c.signal})
    if(read!==c||!sessionSame(s)||binding.value!==b)return
    if(x.schemaVersion!==1||x.kind!=='static-mesh'||x.recordGid!==r.gid||x.questionGid!==a.gid||x.position!==a.position||x.questionRev!==a.snapshotSourceQuestionRev||x.questionFingerprint!==a.snapshotFingerprint||
      x.answerEditable!==false||x.recordSubmittedAt!==r.submittedAt||x.snapshotSchemaVersion!==1||!Number.isSafeInteger(x.snapshotFrozenAt)||x.snapshotFrozenAt<=0||x.snapshotFrozenAt>r.submittedAt||
      !Number.isSafeInteger(x.sceneRevision)||x.sceneRevision<1||!Number.isSafeInteger(x.publishedAt)||x.publishedAt<=0||x.publishedAt>r.submittedAt)throw Error()
    const m=await verifyReviewedMesh(x.sceneJson,x.snapshotHash,a.gid,x.questionRev,x.sceneRevision,x.publishedAt)
    if(read!==c||!sessionSame(s)||binding.value!==b)return
    if(!m)throw Error()
    // A visualization proof failure must not suppress already verified read-only source geometry.
    let certified:ConvexMeshProof|ConcavePrismProof|null=null
    try{certified=certifyConvexMesh(m)??certifyConcavePrism(m)}catch{/* Conservative wireframe fallback. */}
    mesh.value=m;proof.value=certified;revision.value=x.sceneRevision;notice.value='已核对人工复核的历史网格。可以离线旋转，关闭不保存，不影响成绩。'
   }catch{if(!c.signal.aborted)notice.value='没有与历史题版匹配的人工复核场景，仍可查看普通解析。'}
   finally{if(read===c)busy.value=false}
  }
  const prism=computed(()=>proof.value&&'kind' in proof.value?proof.value:null)
  const prismName=computed(()=>prism.value?.kind==='orthogonal-prism'?'凹正交柱':'非正交凹直柱')
  const opaque=computed(()=>{
   const m=mesh.value,p=proof.value
   if(!m||!p||!solid.value)return null
   return 'kind' in p?meshPrismView(m,p,view.value,yaw.value,pitch.value):meshSolidView(m,p,view.value,yaw.value,pitch.value)
  })
  const polygons=computed(()=>mesh.value?(opaque.value??meshWireframe(mesh.value,view.value,yaw.value,pitch.value)):[])
  const labels:Record<MeshView,string>={rotate:'旋转',front:'主视图',top:'俯视图',side:'左视图'}
  const button=(label:string,fn:()=>void,pressed?:boolean)=>h('button',{'aria-pressed':pressed,onClick:fn},label)
  const slider=(label:string,value:number,min:number,max:number,fn:(n:number)=>void)=>h('label',{},[label,h('input',{'aria-label':label,type:'range',min,max,value,onInput:(e:Event)=>fn(Number((e.target as HTMLInputElement).value))})])
  return ()=>available.value&&binding.value?h('div',{class:'visual-mesh-review-entry'},[
   button(/图形推理|图推/.test(props.answer.subject+' '+props.answer.knowledge) ? '3D 模型解析 · 网格' : '空间网格复盘',()=>void open()),
   active.value?h('dialog',{ref:dialog,class:'vector-preview-dialog','aria-label':'历史空间网格复盘',onCancel:(e:Event)=>{e.preventDefault();close()},onKeydown:(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close()}}},[
    h('header',{},[h('h2',{},'历史空间网格复盘'),button('关闭',close)]),
    h('p',{role:'status'},notice.value),
    busy.value?h('p',{},'校验中…'):mesh.value?h('div',{class:'vector-preview-grid'},[
     h('svg',{viewBox:'0 0 300 300',role:'img','aria-label':opaque.value?(prism.value?'历史'+prismName.value+'实体消隐视图':'历史凸实体消隐视图'):'历史网格线框'},polygons.value.map((points,i)=>h('polygon',{key:i,points,fill:opaque.value?'var(--primary-bg)':'none',stroke:'var(--text)','stroke-width':1.25}))),
     h('div',{},[h('p',{},'场景版本 '+revision.value+' · '+mesh.value.vertices.length+' 顶点 / '+mesh.value.triangles.length+' 三角面'),
      h('p',{role:'status'},proof.value?(solid.value&&!opaque.value?'当前视角消隐顺序不明确，仅显示原线框。':prism.value?(solid.value?'已核对闭合'+prismName.value+'外壳，可见墙面按深度排序，不推断材质。':'已通过闭合'+prismName.value+'几何核对，可切换实体消隐。'):(solid.value?'闭合凸外壳几何证据已核对，仅显示可见平面，不推断材质。':'已通过闭合凸网格几何核对，可切换实体消隐。')):'未能证明闭合凸外壳或受支持凹直柱，仅显示原线框（含隐藏边），不重建实体。'),
      proof.value?h('div',{class:'vector-preview-toolbar'},[button('线框',()=>solid.value=false,!solid.value),button('实体消隐',()=>solid.value=true,solid.value)]):null,
      h('div',{class:'vector-preview-toolbar'},(Object.keys(labels) as MeshView[]).map(v=>button(labels[v],()=>view.value=v,view.value===v))),
      view.value==='rotate'?h('div',{class:'visual-camera-fields'},[slider('水平视角',yaw.value,-180,180,n=>yaw.value=n),slider('垂直视角',pitch.value,-90,90,n=>pitch.value=n)]):null,
      button('复位',reset)])
    ]):null
   ]):null
  ]):null
 }
})
