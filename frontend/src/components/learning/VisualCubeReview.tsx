import {h,computed,defineComponent,nextTick,onBeforeUnmount,ref,watch} from 'vue'
import type {PropType} from 'vue'
import type {LearningAnswer,LearningRecord} from '../../features/learning/learning-model'
import {visualMeshQuestionFingerprint} from '../../features/learning/visual-mesh-review'
import {reviewImageBinding} from '../../features/learning/visual-image-review'
import {foldCubeNet,verifyCubePayload} from '../../features/learning/visual-cube-net'
import type {V3,CubeNet} from '../../features/learning/visual-cube-net'
import {loadServerSession,request} from '../../shared/api/server-api'
import '../editor/VisualVectorPreview.scss'
type PublishedScene={schemaVersion:1;kind:'cube-net';recordGid:string;questionGid:string;position:number;questionRev:number;questionFingerprint:string;sceneRevision:number;publishedAt:number;snapshotHash:string;sceneJson:string;answerEditable:boolean}
const example: CubeNet = {
 schemaVersion:1, kind:'cube-net', sceneId:'demo', questionGid:'local', questionRev:1, sceneRev:1, assetHashes:[],
 faces:[
  {id:'A',x:0,y:0,parent:null,arrowQuarterTurn:0},
  {id:'B',x:1,y:0,parent:'A',arrowQuarterTurn:1},
  {id:'C',x:2,y:0,parent:'B',arrowQuarterTurn:2},
  {id:'D',x:-1,y:0,parent:'A',arrowQuarterTurn:3},
  {id:'E',x:0,y:-1,parent:'A',arrowQuarterTurn:0},
  {id:'F',x:0,y:1,parent:'A',arrowQuarterTurn:2},
 ],
}
export default defineComponent({
 name:'VisualCubeReview',
 props:{standalone:Boolean,record:Object as PropType<LearningRecord>,answer:Object as PropType<LearningAnswer>,currentPosition:Number},
 setup(props){
  const binding=computed(()=>!props.standalone && props.record && props.answer && props.currentPosition===props.answer.position
   && (props.answer.snapshotSourceQuestionRev??0)>0&&visualMeshQuestionFingerprint(props.answer)===props.answer.snapshotFingerprint
   ? reviewImageBinding(props.record,props.answer) : null)
  const available=ref(false)
  watch(binding,async (bound,_,cleanup)=>{
   available.value=false
   const session=loadServerSession()
   if(!bound||!session)return
   const controller=new AbortController()
   cleanup(()=>controller.abort())
   try{
    const status=await request<{enabled:boolean;schemaVersion:number;kinds:string[]}>(session,'/v1/visual-scene-review/status',{signal:controller.signal})
    if(!controller.signal.aborted && loadServerSession()?.token===session.token)
     available.value=status.enabled===true&&status.schemaVersion===1&&Array.isArray(status.kinds)&&status.kinds.includes('cube-net')
   }catch{ /* 旧服务没有空间场景能力。 */ }
  },{immediate:true})
  const dialog=ref<HTMLDialogElement>(),active=ref(false),busy=ref(false),scene=ref<CubeNet|null>(null),notice=ref('')
  const progress=ref(0),yaw=ref(25),pitch=ref(-25),playing=ref(false)
  let abort:AbortController|null=null,tick=0
  function stop(){playing.value=false;cancelAnimationFrame(tick);tick=0}
  function close(){abort?.abort();abort=null;stop();active.value=false;scene.value=null;busy.value=false;notice.value='';progress.value=0;yaw.value=25;pitch.value=-25;if(dialog.value?.open)dialog.value.close()}
  watch(()=>JSON.stringify([binding.value,props.currentPosition]),close);onBeforeUnmount(close)
  async function open(){
   if(props.standalone){
    active.value=true;scene.value=example;notice.value='拖动滑杆观察折叠与视角'
    await nextTick();dialog.value?.showModal();return
   }
   if(!available.value||!binding.value||!props.record||!props.answer)return
   const session=loadServerSession();if(!session)return
   const captured=binding.value,r=props.record,a=props.answer,c=new AbortController();abort=c;active.value=true;busy.value=true;notice.value='正在核对历史题面与冻结场景…'
   await nextTick();dialog.value?.showModal()
   try{
    const result=await request<PublishedScene>(session,'/v1/records/'+encodeURIComponent(r.gid)+'/questions/'+encodeURIComponent(a.gid)+'/visual-scene/cube-net',{signal:c.signal})
    if(abort!==c||!active.value||binding.value!==captured)return
    if(result.schemaVersion!==1||result.kind!=='cube-net'||result.recordGid!==r.gid||result.questionGid!==a.gid||result.position!==a.position||
       result.questionRev!==a.snapshotSourceQuestionRev||result.questionFingerprint!==a.snapshotFingerprint||result.answerEditable!==false||
       !Number.isSafeInteger(result.sceneRevision)||result.sceneRevision<1||!Number.isFinite(result.publishedAt)||result.publishedAt<=0||result.publishedAt>r.submittedAt)throw Error()
    const validated=await verifyCubePayload(result.sceneJson,result.snapshotHash,a.gid,result.questionRev,result.sceneRevision)
    if(abort!==c||!active.value||binding.value!==captured)return
    if(!validated)throw Error()
    scene.value=validated;notice.value='历史场景已校验。旋转、折叠在本机内存完成，断网仍可继续；关闭后不保存。'
   }catch{if(!c.signal.aborted)notice.value='没有与历史题面匹配的冻结空间场景。仍可查看普通解析。'}
   finally{if(abort===c)busy.value=false}
  }
  function play(){
   if(!scene.value||playing.value)return
   if(progress.value>=100)progress.value=0
   playing.value=true;let last=performance.now()
   function frame(now:number){
    if(!playing.value)return
    progress.value=Math.min(100,progress.value+(now-last)/28);last=now
    if(progress.value>=100){stop();return}tick=requestAnimationFrame(frame)
   }
   tick=requestAnimationFrame(frame)
  }
  function togglePlayback(){if(playing.value)stop();else play()}
  function projection(p:V3):V3{
   const a=yaw.value*Math.PI/180,b=pitch.value*Math.PI/180
   const x=p[0]*Math.cos(a)+p[2]*Math.sin(a),z=-p[0]*Math.sin(a)+p[2]*Math.cos(a)
   return [x,p[1]*Math.cos(b)-z*Math.sin(b),p[1]*Math.sin(b)+z*Math.cos(b)]
  }
  const polygons=computed(()=>{
   if(!scene.value)return []
   const faces=foldCubeNet(scene.value,progress.value/100).map(f=>({...f,points:f.vertices.map(projection),arrow:f.arrow.map(projection),center:projection(f.center)}))
   const size=Math.max(1.8,...faces.flatMap(f=>f.points.flatMap(p=>[Math.abs(p[0]),Math.abs(p[1])])))
   const scale=135/size
   const svg=(p:V3)=>[220+p[0]*scale,165-p[1]*scale]
   return faces.sort((a,b)=>a.center[2]-b.center[2]).map(f=>({id:f.id,polygon:f.points.map(p=>svg(p).join(',')).join(' '),arrow:f.arrow.map(p=>svg(p).join(',')).join(' '),center:svg(f.center)}))
  })
  const button=(label:string,action:()=>void)=>h('button',{type:'button',onClick:action},label)
  const slider=(label:string,value:number,min:number,max:number,update:(n:number)=>void)=>
   h('label',{},[label,label==='折叠进度'?' '+Math.round(value)+'%':'',
    h('input',{'aria-label':label,type:'range',min,max,step:1,value,onInput:(event:Event)=>update((event.target as HTMLInputElement).valueAsNumber)})])
  return ()=>{
   if(!props.standalone && !(available.value && binding.value))return null
   const title=props.standalone?'立体图形 3D':'历史折纸盒复盘'
   return [
    button(props.standalone ? title : /图形推理|图推/.test(props.answer?.subject+' '+props.answer?.knowledge) ? '3D 模型解析 · 折纸盒' : '折纸盒复盘',open),
    active.value?h('dialog',{ref:dialog,'aria-label':title,class:'vector-preview-dialog',onCancel:(event:Event)=>{event.preventDefault();close()}},[
     h('header',{},[h('h2',{},title),button('关闭',close)]),
     h('p',{role:'status'},notice.value),
     busy.value?h('p',{},'校验中…'):scene.value?h('div',{class:'vector-preview-grid'},[
      h('svg',{viewBox:'0 0 440 330',role:'img','aria-label':'折纸盒空间场景'},polygons.value.map(f=>h('g',{key:f.id},[
       h('polygon',{points:f.polygon,fill:'var(--bg-elevated)',stroke:'var(--text)','stroke-width':1.6}),
       h('polygon',{points:f.arrow,fill:'var(--primary)'}),
       h('text',{x:f.center[0]!+10,y:f.center[1]!-8,fill:'var(--text)','font-size':11},f.id)
      ]))),
      h('div',{},[
       props.standalone?null:h('p',{},'已冻结场景版本 '+scene.value.sceneRev),
       slider('折叠进度',progress.value,0,100,n=>{stop();progress.value=n}),
       h('p',{},[slider('水平视角',yaw.value,-180,180,n=>yaw.value=n)]),
       h('p',{},[slider('垂直视角',pitch.value,-80,80,n=>pitch.value=n)]),
       h('div',{class:'vector-preview-toolbar'},[
        button(playing.value?'暂停':'折叠播放',togglePlayback),
        button('展开',()=>{stop();progress.value=0}),
        button('折起',()=>{stop();progress.value=100}),
        button('复位',()=>{stop();progress.value=0;yaw.value=25;pitch.value=-25})
       ])
      ])
     ]):null
    ]):null
   ]
  }
 },
})
