import {sha256Hex} from '@fenbi/contracts/offline'
import {validateLocalMesh,type LocalMesh,type MeshPoint} from './visual-local-mesh'
import type {LearningAnswer} from './learning-model'
import type {ConvexMeshProof} from './visual-mesh-solid'
import type {ConcavePrismProof} from './visual-mesh-prism'
export type MeshView='rotate'|'front'|'top'|'side'
const hash=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const exact=(x:unknown,keys:string[]):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(x,k))
const id=(x:unknown)=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(x)
const byteLength=(s:string)=>new TextEncoder().encode(s).length
/** Match the displayed original question bytes, not only the revision metadata. Unrepresentable legacy specs fail closed. */
export function visualMeshQuestionFingerprint(a:Pick<LearningAnswer,'type'|'stem'|'material'|'options'|'answer'|'analysis'|'keywords'|'responseJson'|'gradingJson'>):string|null{
 if(!['single','multi','uncertain','truefalse','judge','fill','subjective','match','order'].includes(a.type))return null
 const type=a.type==='judge'||a.type==='truefalse'?'TRUE_FALSE':a.type.toUpperCase()
 if(!Array.isArray(a.options)||a.options.some(o=>typeof o.key!=='string'||typeof o.text!=='string'))return null
 // The report DTO emits JSON objects for stored response/grading specifications.
 // Canonical JSON is only a candidate: the caller must still match the server's exact fingerprint.
 const text=(v:unknown):string|null=>{
  if(v==null)return ''
  if(typeof v==='string')return v
  if(typeof v!=='object')return null
  try{return JSON.stringify(v)??null}catch{return null}
 }
 const response=text(a.responseJson),grading=text(a.gradingJson)
 if(response===null||grading===null)return null
 const parts=['type='+type,'stem='+a.stem,'material='+a.material,...a.options.map(o=>'option='+o.key+':'+o.text),'answer='+a.answer,'analysis='+a.analysis,'keywords='+(a.keywords??''),'response='+response,'grading='+grading]
 return sha256Hex(parts.join('\n')+'\n')
}
export async function verifyReviewedMesh(raw:unknown,digest:unknown,gid:string,rev:number,sceneRev:number,publishedAt:number):Promise<LocalMesh|null>{
 if(typeof raw!=='string'||raw.length>1048576||!hash(digest)||!Number.isSafeInteger(publishedAt)||publishedAt<=0)return null
 try{
  if(byteLength(raw)>1048576||await sha256Hex(raw)!==digest)return null
  const s:unknown=JSON.parse(raw)
  if(!exact(s,['schemaVersion','kind','sceneId','questionGid','questionRev','sceneRev','assetHashes','meshJson','meshHash','humanReview'])||
   s.schemaVersion!==1||s.kind!=='static-mesh'||!id(s.sceneId)||s.questionGid!==gid||s.questionRev!==rev||s.sceneRev!==sceneRev||
   !Array.isArray(s.assetHashes)||s.assetHashes.length!==0||typeof s.meshJson!=='string'||s.meshJson.length>524288||!hash(s.meshHash)||
   !exact(s.humanReview,['meshHash','reviewedAt','note']))return null
  const r=s.humanReview
  if(r.meshHash!==s.meshHash||typeof r.reviewedAt!=='number'||!Number.isSafeInteger(r.reviewedAt)||r.reviewedAt<=0||r.reviewedAt>publishedAt||
    typeof r.note!=='string'||!r.note.trim()||r.note.length>500||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(r.note))return null
  if(byteLength(s.meshJson)>524288||await sha256Hex(s.meshJson)!==s.meshHash)return null
  return validateLocalMesh(JSON.parse(s.meshJson)).mesh
 }catch{return null}
}
/** Shared uniform orthographic scale across presentation modes and fixed views. */
function meshProjector(mesh:LocalMesh,view:MeshView,yaw:number,pitch:number){
 const a=yaw*Math.PI/180,b=pitch*Math.PI/180
 const min:MeshPoint=[Infinity,Infinity,Infinity],max:MeshPoint=[-Infinity,-Infinity,-Infinity]
 for(const p of mesh.vertices)for(let i=0;i<3;i++){min[i]=Math.min(min[i]!,p[i]!);max[i]=Math.max(max[i]!,p[i]!)}
 const center=min.map((v,i)=>(v+max[i]!)/2),scale=230/Math.max(1e-9,Math.hypot(...max.map((v,i)=>v-min[i]!)))
 const p=mesh.vertices.map(v=>{
  const [x,y,z]=v.map((n,i)=>n-center[i]!) as MeshPoint
  if(view==='front')return [x,y]
  if(view==='top')return [x,-z]
  if(view==='side')return [z,y]
  const xx=x*Math.cos(a)+z*Math.sin(a),zz=-x*Math.sin(a)+z*Math.cos(a)
  return [xx,y*Math.cos(b)-zz*Math.sin(b)]
 })
 return (indices:number[])=>indices.map(i=>[150+p[i]![0]!*scale,150-p[i]![1]!*scale].map(n=>n.toFixed(4)).join(',')).join(' ')
}

/** Orthographic wireframes include hidden edges; they never infer an opaque solid. */
export function meshWireframe(mesh:LocalMesh,view:MeshView,yaw=25,pitch=-25):string[]{
 const project=meshProjector(mesh,view,yaw,pitch)
 return mesh.triangles.map(project)
}
/** Convex support planes are the only opaque faces. Coplanar triangulation edges and back faces are omitted. */
export function meshSolidView(mesh:LocalMesh,proof:ConvexMeshProof,view:MeshView,yaw=25,pitch=-25):string[]{
 const project=meshProjector(mesh,view,yaw,pitch)
 const a=yaw*Math.PI/180,b=pitch*Math.PI/180
 const toward:MeshPoint=view==='front'?[0,0,1]:view==='top'?[0,1,0]:view==='side'?[-1,0,0]:
  [-Math.sin(a)*Math.cos(b),Math.sin(b),Math.cos(a)*Math.cos(b)]
 return proof.faces.filter(f=>f.normal.reduce((s,n,i)=>s+n*toward[i]!,0)>1e-10).map(f=>project(f.boundary))
}
/**
 * Opaque orthographic presentation of a certified simple straight prism.
 * Visible wall depth is ordered on the cross-section's perpendicular axis.
 * Every overlap gives a constant far/near relation because ring edges never
 * intersect; a topological order then paints far to near. The outward-facing
 * cap is foremost on every ray intersecting it. Near-ambiguous comparisons
 * fail the view rather than invent an occlusion order.
 */
export function meshPrismView(mesh:LocalMesh,proof:ConcavePrismProof,view:MeshView,yaw=25,pitch=-25):string[]|null{
 const project=meshProjector(mesh,view,yaw,pitch),a=yaw*Math.PI/180,b=pitch*Math.PI/180
 const toward:MeshPoint=view==='front'?[0,0,1]:view==='top'?[0,1,0]:view==='side'?[-1,0,0]:
  [-Math.sin(a)*Math.cos(b),Math.sin(b),Math.cos(a)*Math.cos(b)]
 const EPS=1e-10,dp=(x:MeshPoint,y:MeshPoint)=>x.reduce((s,n,i)=>s+n*y[i]!,0)
 const walls=proof.sides.filter(f=>dp(f.normal,toward)>EPS),cap=proof.caps.find(f=>dp(f.normal,toward)>EPS)
 const [i,j]=proof.plane,ux=toward[i]!,uy=toward[j]!,len=Math.hypot(ux,uy)
 const out:number[]=[]
 if(walls.length){
  if(len<=EPS)return null
  const dx=ux/len,dy=uy/len
  const min=[0,1,2].map(k=>Math.min(...mesh.vertices.map(p=>p[k]!)))
  const max=[0,1,2].map(k=>Math.max(...mesh.vertices.map(p=>p[k]!)))
  const scale=Math.hypot(...max.map((n,k)=>n-min[k]!))
  if(!Number.isFinite(scale)||scale<=0)return null
  const coords=(k:number)=>{
   const p=mesh.vertices[k]!,x=(p[i]!-min[i]!)/scale,y=(p[j]!-min[j]!)/scale
   return {u:-dy*x+dx*y,d:dx*x+dy*y}
  }
  const spans=walls.map(f=>{
   let x=coords(f.boundary[0]!),y=coords(f.boundary[1]!)
   if(x.u>y.u)[x,y]=[y,x]
   return {x,y}
  })
  if(spans.some(s=>s.y.u-s.x.u<=EPS))return null
  const next=walls.map(()=>[] as number[]),incoming=walls.map(()=>0)
  const depth=(s:typeof spans[number],u:number)=>s.x.d+(s.y.d-s.x.d)*(u-s.x.u)/(s.y.u-s.x.u)
  for(let i=0;i<spans.length;i++)for(let j=i+1;j<spans.length;j++){
   const x=spans[i]!,y=spans[j]!,lo=Math.max(x.x.u,y.x.u),hi=Math.min(x.y.u,y.y.u)
   if(hi-lo<=EPS)continue
   // The depth difference is linear over the overlap. Require the same
   // clear sign at both ends; no guessed order from one midpoint.
   const d0=depth(x,lo)-depth(y,lo),d1=depth(x,hi)-depth(y,hi)
   if(!Number.isFinite(d0)||!Number.isFinite(d1)||Math.abs(d0)<=EPS||Math.abs(d1)<=EPS||Math.sign(d0)!==Math.sign(d1))return null
   const far=d0<0?i:j,near=d0<0?j:i
   next[far]!.push(near);incoming[near]!++
  }
  const ready=incoming.map((n,i)=>n===0?i:-1).filter(i=>i>=0)
  while(ready.length){
   const at=ready.shift()!;out.push(at)
   for(const to of next[at]!){incoming[to]!--;if(incoming[to]===0)ready.push(to)}
  }
  if(out.length!==walls.length)return null
 }
 return [...out.map(i=>project(walls[i]!.boundary)),...(cap?[project(cap.boundary)]:[])]
}
