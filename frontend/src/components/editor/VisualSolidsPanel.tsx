import {computed,defineComponent,ref} from 'vue'
import {convexSection,convexSolid,voxelSurface,voxelViews,rotateVoxels} from '../../features/learning/visual-solids'
import type {ConvexSolidKind,Point2,Point3} from '../../features/learning/visual-solids'
import {WorkbenchPanel} from '../layout/WorkbenchParts'
import './VisualVectorPreview.scss'
const labels:Record<ConvexSolidKind,string>={tetrahedron:'四面体','triangular-prism':'三棱柱','square-pyramid':'四棱锥',octahedron:'八面体'}

export default defineComponent({
 name:'VisualSolidsPanel',
 setup(){
  const mode=ref<'solid'|'blocks'>('solid'),kind=ref<ConvexSolidKind>('tetrahedron')
  const normal=ref<Point3>([1,1,1]),offset=ref(.5),yaw=ref(25),pitch=ref(-25)
  const raw=ref('[ [0,0,0], [1,0,0], [0,1,0], [0,0,1] ]')
  const value=computed(()=>{try{return raw.value.length<32000?JSON.parse(raw.value):null}catch{return null}})
  const views=computed(()=>voxelViews(value.value))
  const geometry=computed(()=>mode.value==='solid'?convexSolid(kind.value):voxelSurface(value.value))
  const section=computed(()=>mode.value==='solid'?convexSection(kind.value,{normal:normal.value,offset:offset.value}):null)
  const projection=(p:Point3):Point3=>{
   const a=yaw.value*Math.PI/180,b=pitch.value*Math.PI/180
   const x=p[0]*Math.cos(a)+p[2]*Math.sin(a),z=-p[0]*Math.sin(a)+p[2]*Math.cos(a)
   return [x,p[1]*Math.cos(b)-z*Math.sin(b),p[1]*Math.sin(b)+z*Math.cos(b)]
  }
  const render=computed(()=>{
   const m=geometry.value;if(!m)return null
   const points=m.vertices.map(projection),xs=points.map(v=>v[0]),ys=points.map(v=>v[1])
   const l=Math.min(...xs),r=Math.max(...xs),b=Math.min(...ys),t=Math.max(...ys),scale=210/Math.max(r-l,t-b,1e-8)
   const map=(p:Point3)=>[150+(p[0]-(l+r)/2)*scale,150-(p[1]-(b+t)/2)*scale]
   const faces=m.faces.map((face,i)=>({id:i,depth:face.reduce((n,j)=>n+points[j]![2],0)/face.length,poly:face.map(j=>map(points[j]!).join(',')).join(' ')})).sort((a,b)=>a.depth-b.depth)
   const cut=section.value?.vertices.map(v=>map(projection(v)).join(',')).join(' ')
   return {faces,cut}
  })
  function reset(){normal.value=[1,1,1];offset.value=.5;yaw.value=25;pitch.value=-25}
  function rotate(axis:'x'|'y'|'z'){const next=rotateVoxels(value.value,axis,1);if(next)raw.value=JSON.stringify(next)}
  function view(name:string,points:Point2[]){
   const minX=Math.min(...points.map(p=>p[0])),minY=Math.min(...points.map(p=>p[1]))
   const width=Math.max(...points.map(p=>p[0]))-minX+1,height=Math.max(...points.map(p=>p[1]))-minY+1
   const scale=100/Math.max(width,height)
   return <div class="visual-orthographic-view"><svg role="img" aria-label={name} viewBox="0 0 120 120">
     {points.map(([x,y],i)=><rect key={i} x={10+(x-minX)*scale} y={10+(height-1-y+minY)*scale} width={scale} height={scale} fill="var(--primary-bg)" stroke="var(--text)" stroke-width="1"/>)}
    </svg><b>{name} · {points.length} 格</b></div>
  }
  return ()=> <WorkbenchPanel title="立体、三视图与斜截面" meta="合成几何 · 仅本地验证">
   {{toolbar:()=> <div class="vector-preview-toolbar" role="group" aria-label="几何工具"><button aria-pressed={mode.value==='solid'} onClick={()=>mode.value='solid'}>多面体与截面</button><button aria-pressed={mode.value==='blocks'} onClick={()=>mode.value='blocks'}>积木与三视图</button></div>,
    default:()=> <div class="vector-preview-grid">
      <div>
       {mode.value==='solid'?<>
        <label>立体类型 <select value={kind.value} onChange={e=>{kind.value=(e.target as HTMLSelectElement).value as ConvexSolidKind;reset()}}>{Object.entries(labels).map(([k,n])=><option key={k} value={k}>{n}</option>)}</select></label>
        <p>切面方程 n·p＝d（数值范围受限）</p>
        <div class="visual-plane-fields">{(['X','Y','Z'] as const).map((n,i)=><label key={n}>n{n}<input type="number" min="-8" max="8" step=".25" aria-label={'法向 '+n} value={normal.value[i]} onInput={e=>{const next=[...normal.value] as Point3;next[i]=Number((e.target as HTMLInputElement).value);normal.value=next}}/></label>)}
         <label>d<input type="number" min="-16" max="16" step=".25" aria-label="截面偏移" value={offset.value} onInput={e=>offset.value=Number((e.target as HTMLInputElement).value)}/></label></div>
        {section.value?<p role="status">截面 {section.value.vertices.length} 边 · 面积 {section.value.area.toFixed(4)} · 周长 {section.value.perimeter.toFixed(4)}</p>:<p role="status">无有效内部截面，请调整方程。</p>}
       </>:<>
        <label>手工积木坐标（≤64 个）<textarea rows={5} value={raw.value} onInput={e=>raw.value=(e.target as HTMLTextAreaElement).value}/></label>
        <div class="vector-preview-toolbar"><button disabled={!views.value} onClick={()=>rotate('x')}>绕 X 转 90°</button><button disabled={!views.value} onClick={()=>rotate('y')}>绕 Y 转 90°</button><button disabled={!views.value} onClick={()=>rotate('z')}>绕 Z 转 90°</button></div>
        {views.value?<p role="status">{views.value.count} 个积木 · {views.value.surfaceFaces} 个外露面</p>:<p role="status">坐标无效或重复。</p>}
        {views.value?<div class="visual-three-views">{view('主视图',views.value.front)}{view('侧视图',views.value.side)}{view('俯视图',views.value.top)}</div>:null}
       </>}
       <div class="visual-camera-fields"><label>水平视角<input type="range" min="-180" max="180" value={yaw.value} onInput={e=>yaw.value=Number((e.target as HTMLInputElement).value)}/></label>
       <label>垂直视角<input type="range" min="-80" max="80" value={pitch.value} onInput={e=>pitch.value=Number((e.target as HTMLInputElement).value)}/></label></div>
       <button onClick={reset}>复位视角</button>
      </div><div>
        {render.value?<svg role="img" aria-label="立体局部预览" viewBox="0 0 300 300">
         {render.value.faces.map(f=><polygon key={f.id} points={f.poly} fill="var(--bg-elevated)" stroke="var(--text)" stroke-width="1.2"/>)}
         {render.value.cut?<polygon points={render.value.cut} fill="var(--primary-bg)" stroke="var(--primary)" stroke-width="2"/>:null}
        </svg>:<p>无有效模型</p>}
        {section.value?<div><svg role="img" aria-label="斜截面展开图" viewBox="-1.5 -1.5 3 3"><polygon points={section.value.projection.map(([x,y])=>[x,-y].join(',')).join(' ')} fill="var(--primary-bg)" stroke="var(--primary)" stroke-width=".035"/></svg></div>:null}
      </div></div>}}
  </WorkbenchPanel>
 }
})