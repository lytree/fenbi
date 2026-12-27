import type {LocalMesh,MeshPoint} from './visual-local-mesh'

/** Narrow read-only presentation proof. This is not a general-purpose mesh repair or solid reconstruction. */
export type ConvexMeshProof={faces:{boundary:number[];normal:MeshPoint}[]}
const dot=(a:MeshPoint,b:MeshPoint)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2]
const sub=(a:MeshPoint,b:MeshPoint):MeshPoint=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]]
const cross=(a:MeshPoint,b:MeshPoint):MeshPoint=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
const mul=(p:MeshPoint,s:number):MeshPoint=>[p[0]*s,p[1]*s,p[2]*s]
const norm=(a:MeshPoint)=>Math.hypot(...a)
const EPS=1e-10, CLEAR=1e-7
// Normalized thresholds. Near-degenerate/near-ambiguous shapes and large proof work fall back to wireframe.
const MAX_VERTICES=512,MAX_TRIANGLES=1024
type EdgeUse={from:number;to:number;face:number}
type TrianglePlane={indices:[number,number,number];normal:MeshPoint;area:number;coplanar:Set<number>}

/**
 * Certify a single, consistently wound, connected closed convex triangulated shell.
 * Require each plane to support every vertex and every coplanar patch to be one convex polygon.
 * This excludes open boundaries, disconnected/non-manifold/self-intersecting or nonconvex geometry,
 * uncertain coplanarity and over-budget meshes rather than guessing faces or correcting winding.
 * A globally inward-wound shell is allowed by consistently reversing its local presentation.
 */
export function certifyConvexMesh(mesh:LocalMesh):ConvexMeshProof|null{
 const v=mesh.vertices,t=mesh.triangles
 if(v.length<4||v.length>MAX_VERTICES||t.length<4||t.length>MAX_TRIANGLES)return null
 if(v.some(p=>!Array.isArray(p)||p.length!==3||p.some(n=>!Number.isFinite(n)))||
  t.some(f=>f.length!==3||new Set(f).size!==3||f.some(i=>!Number.isSafeInteger(i)||i<0||i>=v.length)))return null
 const min:MeshPoint=[Infinity,Infinity,Infinity],max:MeshPoint=[-Infinity,-Infinity,-Infinity]
 for(const p of v)for(let k=0;k<3;k++){min[k]=Math.min(min[k]!,p[k]!);max[k]=Math.max(max[k]!,p[k]!)}
 const scale=norm(sub(max,min))
 if(!Number.isFinite(scale)||scale<=EPS)return null
 const p=v.map(x=>mul(sub(x,min),1/scale))
 for(let i=0;i<p.length;i++)for(let j=i+1;j<p.length;j++)if(norm(sub(p[i]!,p[j]!))<=CLEAR)return null
 const centroid:MeshPoint=[0,0,0]
 for(const x of p)for(let k=0;k<3;k++)centroid[k]+=x[k]!/p.length
 const faces:TrianglePlane[]=[],edges=new Map<string,EdgeUse[]>(),used=new Set<number>(),seen=new Set<string>()
 let polarity=0
 for(const [face,idx] of t.entries()){
  const duplicate=[...idx].sort((a,b)=>a-b).join(',')
  if(seen.has(duplicate))return null;seen.add(duplicate)
  const [a,b,c]=idx.map(i=>p[i]!) as [MeshPoint,MeshPoint,MeshPoint]
  const n=cross(sub(b,a),sub(c,a)),area=norm(n)
  if(area<=CLEAR)return null
  let normal=mul(n,1/area)
  const interior=dot(normal,sub(centroid,a))
  if(Math.abs(interior)<=CLEAR)return null
  const sign=interior<0?1:-1
  if(polarity&&sign!==polarity)return null
  polarity=sign;normal=mul(normal,sign)
  const indices:[number,number,number]=sign===1?[...idx]:[idx[0],idx[2],idx[1]]
  const coplanar=new Set<number>()
  for(const [i,x] of p.entries()){
   const d=dot(normal,sub(x,a))
   if(Math.abs(d)<=EPS)coplanar.add(i)
   else if(d>=-CLEAR)return null // positive outside, or too close to establish reliable classification
  }
  faces.push({indices,normal,area,coplanar})
  for(let k=0;k<3;k++){
   const from=indices[k]!,to=indices[(k+1)%3]!
   used.add(from)
   const key=from<to?from+','+to:to+','+from
   const list=edges.get(key)??[];list.push({from,to,face});edges.set(key,list)
   if(list.length>2)return null
  }
 }
 if(used.size!==p.length||p.length-edges.size+faces.length!==2)return null
 const adjacent=faces.map(()=>[] as {face:number;from:number;to:number}[])
 for(const uses of edges.values()){
  if(uses.length!==2)return null
  const [a,b]=uses as [EdgeUse,EdgeUse]
  if(a.from!==b.to||a.to!==b.from)return null
  adjacent[a.face]!.push({face:b.face,from:a.from,to:a.to})
  adjacent[b.face]!.push({face:a.face,from:b.from,to:b.to})
 }
 const reachable=(seed:number,accept:(face:number)=>boolean)=>{
  const set=new Set([seed]),queue=[seed]
  while(queue.length)for(const a of adjacent[queue.pop()!]!)if(!set.has(a.face)&&accept(a.face)){set.add(a.face);queue.push(a.face)}
  return set
 }
 if(reachable(0,()=>true).size!==faces.length)return null
 // Vertex fan must be one connected disk; reject pinched shells.
 const fans=p.map(()=>[] as number[])
 for(const [i,f] of faces.entries())for(const k of f.indices)fans[k]!.push(i)
 for(const [k,fan] of fans.entries())if(fan.length<3||reachable(fan[0]!,i=>faces[i]!.indices.includes(k)).size!==fan.length)return null

 const assigned=new Set<number>(),patches:ConvexMeshProof['faces']=[]
 for(const [seed,f] of faces.entries()){
  if(assigned.has(seed))continue
  const same=(i:number)=>faces[i]!.indices.every(k=>f.coplanar.has(k))&&norm(sub(faces[i]!.normal,f.normal))<=EPS
  const patch=reachable(seed,same),vertices=new Set<number>(),boundary=new Map<number,number>(),ends=new Set<number>()
  let totalArea=0
  for(const i of patch){
   if(assigned.has(i))return null
   assigned.add(i);const tri=faces[i]!;totalArea+=tri.area
   tri.indices.forEach(k=>vertices.add(k))
   for(const e of adjacent[i]!)if(!patch.has(e.face)){
    if(boundary.has(e.from)||ends.has(e.to))return null
    boundary.set(e.from,e.to);ends.add(e.to)
   }
  }
  // One connected patch must account for every vertex lying on its support plane.
  if(vertices.size!==f.coplanar.size||boundary.size<3)return null
  const start=boundary.keys().next().value!
  const loop:number[]=[],visited=new Set<number>()
  let current=start
  while(!visited.has(current)){
   visited.add(current);loop.push(current)
   const next=boundary.get(current)
   if(next===undefined)return null;current=next
  }
  if(current!==start||loop.length!==boundary.size)return null
  // Strictly convex boundary, no self-crossing or collinear/uncertain corner.
  for(let i=0;i<loop.length;i++){
   const a=loop[i]!,b=loop[(i+1)%loop.length]!,edge=sub(p[b]!,p[a]!)
   for(const j of vertices)if(j!==a&&j!==b){
    const d=dot(cross(edge,sub(p[j]!,p[a]!)),f.normal)
    if(visited.has(j)?d<=CLEAR:d<-EPS||Math.abs(d)<=CLEAR)return null
   }
  }
  // Directed triangle edges cancel to this simple boundary; area equality also checks coplanarity/coverage.
  let area=0
  const origin=p[start]!
  for(let i=1;i<loop.length-1;i++)area+=dot(cross(sub(p[loop[i]!]!,origin),sub(p[loop[i+1]!]!,origin)),f.normal)
  if(area<=CLEAR||Math.abs(area-totalArea)>EPS*Math.max(1,totalArea))return null
  patches.push({boundary:loop,normal:f.normal})
 }
 return patches.length>=4?{faces:patches}:null
}
