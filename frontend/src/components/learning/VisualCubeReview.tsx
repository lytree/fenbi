import {computed,defineComponent,nextTick,onBeforeUnmount,ref,watch} from 'vue'
import type {PropType} from 'vue'
import type {LearningAnswer,LearningRecord} from '../../features/learning/learning-model'
import {reviewImageBinding} from '../../features/learning/visual-image-review'
import {foldCubeNet,verifyCubePayload} from '../../features/learning/visual-cube-net'
import type {V3,CubeNet} from '../../features/learning/visual-cube-net'
import {loadServerSession,request} from '../../shared/api/server-api'
import '../editor/VisualVectorPreview.scss'
type PublishedScene={schemaVersion:1;kind:'cube-net';recordGid:string;questionGid:string;position:number;questionRev:number;questionFingerprint:string;sceneRevision:number;publishedAt:number;snapshotHash:string;sceneJson:string;answerEditable:boolean}
export default defineComponent({
 name:'VisualCubeReview',
 props:{record:{type:Object as PropType<LearningRecord>,required:true},answer:{type:Object as PropType<LearningAnswer>,required:true},currentPosition:{type:Number,required:true}},
 setup(props){
  const qa=new URLSearchParams(location.search).get('visualSceneReview')==='1'
  const binding=computed(()=>reviewImageBinding(props.record,props.answer))
  const dialog=ref<HTMLDialogElement>(),active=ref(false),busy=ref(false),scene=ref<CubeNet|null>(null),notice=ref('')
  const progress=ref(0),yaw=ref(25),pitch=ref(-25),playing=ref(false)
  let abort:AbortController|null=null,tick=0
  function stop(){playing.value=false;cancelAnimationFrame(tick);tick=0}
  function close(){abort?.abort();abort=null;stop();active.value=false;scene.value=null;busy.value=false;notice.value='';progress.value=0;yaw.value=25;pitch.value=-25;if(dialog.value?.open)dialog.value.close()}
  watch(()=>JSON.stringify([binding.value,props.currentPosition]),close);onBeforeUnmount(close)
  async function open(){
   if(!qa||!binding.value||props.currentPosition!==props.answer.position||props.answer.type!=='single')return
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
  return ()=>qa&&binding.value&&props.currentPosition===props.answer.position&&props.answer.type==='single'?<>
   <button onClick={()=>void open()}>空间复盘（QA）</button>
   {active.value?<dialog aria-label="历史折纸盒复盘" class="vector-preview-dialog" ref={dialog} onCancel={e=>{e.preventDefault();close()}}>
    <header><h2>六面折纸盒复盘</h2><button onClick={close}>关闭</button></header>
    <p role="status">{notice.value}</p>
    {busy.value?<p>校验中…</p>:scene.value?<><div class="vector-preview-grid"><svg viewBox="0 0 440 330" role="img" aria-label="折纸盒空间场景">
     {polygons.value.map(f=><g key={f.id}><polygon points={f.polygon} fill="var(--bg-elevated)" stroke="var(--text)" stroke-width="1.6"/>
       <polygon points={f.arrow} fill="var(--primary)"/><text x={f.center[0]!+10} y={f.center[1]!-8} fill="var(--text)" font-size="11">{f.id}</text></g>)}
    </svg><div>
     <p>已冻结场景版本 {scene.value.sceneRev}</p>
     <label>折叠进度 {Math.round(progress.value)}% <input aria-label="折叠进度" type="range" min="0" max="100" step="1" value={progress.value} onInput={e=>{stop();progress.value=Number((e.target as HTMLInputElement).value)}}/></label>
     <p><label>水平视角 <input aria-label="水平视角" type="range" min="-180" max="180" value={yaw.value} onInput={e=>yaw.value=Number((e.target as HTMLInputElement).value)}/></label></p>
     <p><label>垂直视角 <input aria-label="垂直视角" type="range" min="-80" max="80" value={pitch.value} onInput={e=>pitch.value=Number((e.target as HTMLInputElement).value)}/></label></p>
     <div class="vector-preview-toolbar"><button onClick={togglePlayback}>{playing.value?'暂停':'折叠播放'}</button>
     <button onClick={()=>{stop();progress.value=0}}>展开</button><button onClick={()=>{stop();progress.value=100}}>折起</button>
     <button onClick={()=>{stop();progress.value=0;yaw.value=25;pitch.value=-25}}>复位</button></div>
    </div></div></>:null}
   </dialog>:null}</>:null
 },
})