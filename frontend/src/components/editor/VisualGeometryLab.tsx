import {computed,defineComponent,nextTick,onBeforeUnmount,ref,watch} from 'vue'
import {orthogonalSection,validateAssembly} from '../../features/learning/visual-orthogonal'
import type {Axis} from '../../features/learning/visual-orthogonal'
import {importStaticMesh,maxMeshBytes} from '../../features/learning/visual-local-mesh'
import type {LocalMesh} from '../../features/learning/visual-local-mesh'
import './VisualVectorPreview.scss'

/** G5/G6 isolated local tools. No network, no writes, no automatic answer generation. */
export default defineComponent({
 name:'VisualGeometryLab',
 props:{questionGid:{type:String,required:true},dirty:{type:Boolean,default:false}},
 setup(props){
  const show=new URLSearchParams(location.search).get('visualModelQA')==='1'
  const active=ref(false),dialog=ref<HTMLDialogElement>(),mode=ref<'section'|'mesh'>('section'),status=ref('')
  const raw=ref(''),axis=ref<Axis>('z'),height=ref(.5),mesh=ref<LocalMesh|null>(null),candidate=ref(''),loaded=ref(''),busy=ref(false)
  let generation=0
  function close(){generation++;active.value=false;raw.value='';status.value='';mesh.value=null;candidate.value='';loaded.value='';busy.value=false;if(dialog.value?.open)dialog.value.close()}
  watch(()=>[props.questionGid,props.dirty],()=>{if(active.value)close()});onBeforeUnmount(close)
  async function open(){if(!show||props.dirty)return;active.value=true;mode.value='section';raw.value=JSON.stringify({target:[[0,0,0],[1,0,0],[0,1,0]],pieces:[{id:'A',cells:[[0,0,0],[1,0,0]],quarterTurns:0,offset:[0,0,0]},{id:'B',cells:[[0,0,0]],quarterTurns:0,offset:[0,1,0]}]},null,2);await nextTick();dialog.value?.showModal()}
  const data=computed(()=>{try{if(raw.value.length>32000)return null;return JSON.parse(raw.value) as {target?:unknown;pieces?:unknown}}catch{return null}})
  const section=computed(()=>data.value?orthogonalSection(data.value.target,axis.value,height.value):null)
  const assembly=computed(()=>data.value?validateAssembly(data.value.target,data.value.pieces):null)
  const tiles=computed(()=>section.value?.tiles.map(([x,y])=>({x:x*12+145,y:-y*12+145}))??[])
  async function file(e:Event){
   const input=e.target as HTMLInputElement,f=input.files?.[0];input.value=''
   generation++;const g=generation;mesh.value=null;candidate.value='';status.value='';loaded.value=''
   if(!f)return
   if(f.size>maxMeshBytes){status.value='文件超出 1 MiB 上限';return}
   busy.value=true
   try{const result=importStaticMesh(f.name,new Uint8Array(await f.arrayBuffer()));if(g!==generation||!active.value)return
    if(!result.mesh){status.value='未接受：'+result.code;return}
    mesh.value=result.mesh;loaded.value=f.name;status.value='本地静态网格预检通过，未上传。'
   }catch{if(g===generation&&active.value)status.value='本地读取失败'}
   finally{if(g===generation)busy.value=false}
  }
  const triangles=computed(()=>{
   const m=mesh.value;if(!m)return []
   const p=m.vertices.map(([x,y,z])=>[x-z*.55,y-z*.35]),xs=p.map(q=>q[0]!),ys=p.map(q=>q[1]!)
   const l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys),scale=220/Math.max(r-l,b-t,1e-9)
   return m.triangles.map(f=>f.map(i=>[150+(p[i]![0]!-(l+r)/2)*scale,150-(p[i]![1]!-(t+b)/2)*scale].join(',')).join(' '))
  })
  function makeCandidate(){
   if(!mesh.value)return
   candidate.value=JSON.stringify({schemaVersion:1,kind:'static-mesh-candidate',questionGid:props.questionGid,candidateOnly:true,publishAllowed:false,requiresHumanReview:true,source:'local-static-mesh',mesh:mesh.value},null,2)
   status.value='已生成本地未发布候选。未调用 AI；必须另行人工复核。'
  }
  return ()=>show?<><button disabled={props.dirty} onClick={()=>void open()}>模型工具（QA）</button>{active.value?<dialog class="vector-preview-dialog" ref={dialog} aria-label="本地几何 QA" onCancel={e=>{e.preventDefault();close()}}>
   <header><h2>本地几何工具（QA）</h2><button onClick={close}>关闭</button></header>
   <p>合成或用户自行导入的独立几何，仅供编辑验证。没有学习发布或修改题目功能，关闭清空。</p>
   <div class="vector-preview-toolbar"><button aria-pressed={mode.value==='section'} onClick={()=>mode.value='section'}>截面与拼合</button><button aria-pressed={mode.value==='mesh'} onClick={()=>mode.value='mesh'}>静态网格导入</button></div>
   {mode.value==='section'?<div class="vector-preview-grid">
    <label>人工定义单位体素与拼合放置 JSON<textarea rows={16} value={raw.value} onInput={e=>raw.value=(e.target as HTMLTextAreaElement).value}/></label>
    <div><label>截面方向 <select value={axis.value} onChange={e=>axis.value=(e.target as HTMLSelectElement).value as Axis}><option value="x">X</option><option value="y">Y</option><option value="z">Z</option></select></label>
     <p><label>截面坐标 <input type="number" min="-7.5" max="8.5" step="1" value={height.value} onInput={e=>height.value=Number((e.target as HTMLInputElement).value)}/></label></p>
     {section.value?<><svg viewBox="0 0 300 300" aria-label="体素正交截面" role="img">{tiles.value.map((v,i)=><rect key={i} x={v.x} y={v.y} width="12" height="12" fill="var(--primary)" stroke="var(--text)" stroke-width=".7"/>)}</svg><p>面积 {section.value.area} · 周长 {section.value.perimeter}</p></>:<p>无效截面，仅支持半整数平面。</p>}
     <p>拼合校验：{assembly.value?.valid?'占用完全匹配':assembly.value?.code??'无效配置'}</p>
    </div></div>:<div class="vector-preview-grid"><div>
     <label>本地 OBJ / GLB（静态三角面，最大 1 MiB）<input type="file" accept=".obj,.glb" disabled={busy.value} onChange={e=>void file(e)}/></label>
     <p role="status">{status.value}</p>
     {mesh.value?<><p>{loaded.value} · {mesh.value.vertices.length} 顶点 / {mesh.value.triangles.length} 三角面</p>
       <button onClick={makeCandidate}>生成本地未发布候选</button></>:null}
     {candidate.value?<label>候选 JSON（不可发布）<textarea rows={12} readonly value={candidate.value}/></label>:null}
    </div><div>{mesh.value?<svg viewBox="0 0 300 300" role="img" aria-label="静态网格线框">{triangles.value.map((p,i)=><polygon key={i} points={p} fill="none" stroke="var(--text)"/>)}</svg>:null}</div></div>}
  </dialog>:null}</>:null
 },
})