import {computed,defineComponent,nextTick,onBeforeUnmount,ref,watch} from 'vue'
import {orthogonalSection,validateAssembly} from '../../features/learning/visual-orthogonal'
import type {Axis} from '../../features/learning/visual-orthogonal'
import {importStaticMesh,maxMeshBytes,validateLocalMesh} from '../../features/learning/visual-local-mesh'
import type {LocalMesh} from '../../features/learning/visual-local-mesh'
import VisualSolidsPanel from './VisualSolidsPanel'
import VisualModelRequest from './VisualModelRequest'
import VisualMeshWireframe from './VisualMeshWireframe'
import {useVisualDialogConfirm} from '../../features/editor/visual-dialog-confirm'
import './VisualVectorPreview.scss'

/** G5/G6 isolated local tools. No network, no writes, no automatic answer generation. */
export default defineComponent({
 name:'VisualGeometryLab',
 props:{questionGid:{type:String,required:true},dirty:{type:Boolean,default:false}},
 setup(props){
  const show=new URLSearchParams(location.search).get('visualModelQA')==='1'
  const active=ref(false),dialog=ref<HTMLDialogElement>(),trigger=ref<HTMLButtonElement>(),mode=ref<'section'|'mesh'|'solids'>('solids'),status=ref('')
  const raw=ref(''),axis=ref<Axis>('z'),height=ref(.5),mesh=ref<LocalMesh|null>(null),candidate=ref(''),candidateRaw=ref(''),candidateReview=ref(false),loaded=ref(''),busy=ref(false)
  let generation=0
  function close(){generation++;active.value=false;raw.value='';status.value='';mesh.value=null;candidate.value='';candidateRaw.value='';candidateReview.value=false;loaded.value='';busy.value=false;if(dialog.value?.open)dialog.value.close();void nextTick(()=>trigger.value?.focus())}
  watch(()=>[props.questionGid,props.dirty],()=>{if(active.value)close()});onBeforeUnmount(close)
  async function open(){if(!show||props.dirty)return;active.value=true;mode.value='solids';raw.value=JSON.stringify({target:[[0,0,0],[1,0,0],[0,1,0]],pieces:[{id:'A',cells:[[0,0,0],[1,0,0]],quarterTurns:0,offset:[0,0,0]},{id:'B',cells:[[0,0,0]],quarterTurns:0,offset:[0,1,0]}]},null,2);await nextTick();dialog.value?.showModal()}
  const data=computed(()=>{try{if(raw.value.length>32000)return null;return JSON.parse(raw.value) as {target?:unknown;pieces?:unknown}}catch{return null}})
  const section=computed(()=>data.value?orthogonalSection(data.value.target,axis.value,height.value):null)
  const assembly=computed(()=>data.value?validateAssembly(data.value.target,data.value.pieces):null)
  const tiles=computed(()=>section.value?.tiles.map(([x,y])=>({x:x*12+145,y:-y*12+145}))??[])
  async function file(e:Event){
   const input=e.target as HTMLInputElement,f=input.files?.[0];input.value=''
   generation++;const g=generation;mesh.value=null;candidate.value='';candidateRaw.value='';candidateReview.value=false;status.value='';loaded.value=''
   if(!f)return
   if(f.size>maxMeshBytes){status.value='文件超出 1 MiB 上限';return}
   busy.value=true
   try{const result=importStaticMesh(f.name,new Uint8Array(await f.arrayBuffer()));if(g!==generation||!active.value)return
    if(!result.mesh){status.value='未接受：'+result.code;return}
    mesh.value=result.mesh;loaded.value=f.name;status.value='本地静态网格预检通过，未上传。'
   }catch{if(g===generation&&active.value)status.value='本地读取失败'}
   finally{if(g===generation)busy.value=false}
  }
  const {confirmAction}=useVisualDialogConfirm(dialog,()=>active.value&&!props.dirty,()=>busy.value)
  function candidateEnvelope(m:LocalMesh,source:string){
   candidate.value=JSON.stringify({schemaVersion:1,kind:'static-mesh-candidate',questionGid:props.questionGid,candidateOnly:true,publishAllowed:false,requiresHumanReview:true,humanReviewed:candidateReview.value,source,mesh:m},null,2)
  }
  async function makeCandidate(){
   const m=mesh.value;if(!m)return
   if(!await confirmAction('本地候选授权','将所选本地网格复制到未发布几何候选。不会发送给模型、上传或发布。','创建本地候选'))return
   candidateReview.value=false;candidateRaw.value=JSON.stringify(m,null,2);candidateEnvelope(m,'local-static-mesh')
   status.value='已生成本地未发布候选。未调用 AI；必须人工复核。'
  }
  function fromModel(m:LocalMesh){
   generation++;mesh.value=m;loaded.value='本地视觉模型候选';candidateReview.value=false;candidateRaw.value=JSON.stringify(m,null,2);candidateEnvelope(m,'local-visual-model');status.value='等待人工校正。'
  }
  function editCandidate(raw:string){
   candidateRaw.value=raw;candidateReview.value=false;candidate.value=''
  }
  async function copyCorrected(){
   if(!candidateReview.value||!candidateRaw.value)return
   try{await navigator.clipboard.writeText(candidateRaw.value);status.value='已复制精确校正网格。打开场景草稿→静态网格，粘贴、保存，再进行服务端复核。'}
   catch{status.value='无法访问剪贴板，请手动复制候选几何 JSON。'}
  }
  async function reviewCandidate(){
   let result
   try{if(new TextEncoder().encode(candidateRaw.value).length>maxMeshBytes)throw Error();result=validateLocalMesh(JSON.parse(candidateRaw.value))}catch{status.value='无效候选 JSON';return}
   if(!result.mesh){status.value='候选校验失败：'+result.code;return}
   const capture=candidateRaw.value,m=result.mesh
   if(!await confirmAction('人工校正候选','确认已人工核对顶点和三角面？此操作仍只生成不可发布候选，不写题库，也不调用模型。','确认人工校正')||capture!==candidateRaw.value)return
   mesh.value=m;candidateReview.value=true;candidateEnvelope(m,'manual-corrected')
   status.value='人工校正已确认。候选仍不可发布，关闭后清空。'
  }
  return ()=>show?<><button disabled={props.dirty} ref={trigger} onClick={()=>void open()}>模型工具（QA）</button>{active.value?<dialog class="vector-preview-dialog" ref={dialog} aria-label="本地几何 QA" onCancel={e=>{e.preventDefault();close()}}>
   <header><h2>本地几何工具（QA）</h2><button onClick={close}>关闭</button></header>
   <p>合成或用户自行导入的独立几何，仅供编辑验证。没有学习发布或修改题目功能，关闭清空。</p>
   <div class="vector-preview-toolbar" role="group" aria-label="本地几何工具"><button aria-pressed={mode.value==='solids'} onClick={()=>mode.value='solids'}>多面体与三视图</button><button aria-pressed={mode.value==='section'} onClick={()=>mode.value='section'}>截面与拼合</button><button aria-pressed={mode.value==='mesh'} onClick={()=>mode.value='mesh'}>静态网格导入</button></div>
   {mode.value==='solids'?<VisualSolidsPanel/>:mode.value==='section'?<div class="vector-preview-grid">
    <label>人工定义单位体素与拼合放置 JSON<textarea rows={16} value={raw.value} onInput={e=>raw.value=(e.target as HTMLTextAreaElement).value}/></label>
    <div><label>截面方向 <select value={axis.value} onChange={e=>axis.value=(e.target as HTMLSelectElement).value as Axis}><option value="x">X</option><option value="y">Y</option><option value="z">Z</option></select></label>
     <p><label>截面坐标 <input type="number" min="-7.5" max="8.5" step="1" value={height.value} onInput={e=>height.value=Number((e.target as HTMLInputElement).value)}/></label></p>
     {section.value?<><svg viewBox="0 0 300 300" aria-label="体素正交截面" role="img">{tiles.value.map((v,i)=><rect key={i} x={v.x} y={v.y} width="12" height="12" fill="var(--primary)" stroke="var(--text)" stroke-width=".7"/>)}</svg><p>面积 {section.value.area} · 周长 {section.value.perimeter}</p></>:<p>无效截面，仅支持半整数平面。</p>}
     <p>拼合校验：{assembly.value?.valid?'占用完全匹配':assembly.value?.code??'无效配置'}</p>
    </div></div>:<div class="vector-preview-grid"><div>
     <label class="visual-local-file">本地 OBJ / GLB（静态网格，最大 1 MiB）<input aria-label="选择本地网格文件" type="file" accept=".obj,.glb" disabled={busy.value} onChange={e=>void file(e)}/></label>
     <p role="status">{status.value}</p>
     {mesh.value?<><p>{loaded.value} · {mesh.value.vertices.length} 顶点 / {mesh.value.triangles.length} 三角面</p>
       <button onClick={()=>void makeCandidate()}>生成本地未发布候选</button></>:null}
          <label class="visual-candidate">人工校正 / 粘贴候选几何 JSON（仅 vertices、triangles）<textarea aria-label="候选几何编辑" rows={8} maxlength={maxMeshBytes} value={candidateRaw.value} onInput={e=>editCandidate((e.target as HTMLTextAreaElement).value)}/></label>
     <button disabled={!candidateRaw.value||busy.value} onClick={()=>void reviewCandidate()}>校验并确认人工校正</button>
     {candidateReview.value?<button onClick={()=>void copyCorrected()}>复制校正网格到草稿</button>:null}
     {candidate.value?<label class="visual-candidate">候选 JSON（不可发布）<textarea aria-label="不可发布候选" rows={8} readonly value={candidate.value}/></label>:null}
    <VisualModelRequest questionGid={props.questionGid} confirm={confirmAction} onCandidate={fromModel}/>
    </div><div>{mesh.value?<VisualMeshWireframe mesh={mesh.value}/>:null}</div></div>}
  </dialog>:null}</>:null
 },
})