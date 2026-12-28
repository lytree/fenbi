import type {LocalMesh,MeshPoint} from './visual-local-mesh'

type Point2=[number,number]
type Face={boundary:number[];normal:MeshPoint}
export type ConcavePrismProof={
 kind:'orthogonal-prism'|'nonorthogonal-prism'
 axis:number
 plane:[number,number]
 /** Both caps have identical, simple boundaries; side rectangles follow that perimeter. */
 caps:[Face,Face]
 sides:Face[]
}
const EPS=1e-10,CLEAR=1e-7
const MAX_VERTICES=256,MAX_TRIANGLES=512
const edgeKey=(a:number,b:number)=>a<b?a+','+b:b+','+a
const turn=(a:Point2,b:Point2,c:Point2)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
const norm=(a:Point2,b:Point2)=>Math.hypot(a[0]-b[0],a[1]-b[1])
const area=(p:Point2[])=>p.reduce((s,a,i)=>{const b=p[(i+1)%p.length]!;return s+a[0]*b[1]-a[1]*b[0]},0)
const exactly=(a:Point2,b:Point2)=>a[0]===b[0]&&a[1]===b[1]
const distanceToSegment=(p:Point2,a:Point2,b:Point2)=>{
 const x=b[0]-a[0],y=b[1]-a[1]
 const t=Math.max(0,Math.min(1,((p[0]-a[0])*x+(p[1]-a[1])*y)/(x*x+y*y)))
 return Math.hypot(p[0]-a[0]-t*x,p[1]-a[1]-t*y)
}
/** Broad phase only; overlapping AABBs no longer imply a crossing for diagonal edges.
 * In the normalized plane, reject proper intersections, touching and near contacts.
 * Require a clear separating supporting line; unresolved near-collinear tests fail.
 */
function edgesUnsafe(a:Point2,b:Point2,c:Point2,d:Point2):boolean{
 const gap=(k:number)=>Math.max(Math.min(a[k]!,b[k]!)-Math.max(c[k]!,d[k]!),Math.min(c[k]!,d[k]!)-Math.max(a[k]!,b[k]!))
 if(gap(0)>CLEAR||gap(1)>CLEAR)return false
 if(Math.min(distanceToSegment(a,c,d),distanceToSegment(b,c,d),distanceToSegment(c,a,b),distanceToSegment(d,a,b))<=CLEAR)return true
 const sameSide=(x:number,y:number)=>(x>EPS&&y>EPS)||(x< -EPS&&y< -EPS)
 return !(sameSide(turn(a,b,c),turn(a,b,d))||sameSide(turn(c,d,a),turn(c,d,b)))
}

/**
 * Narrow proof of a closed concave straight prism, not general mesh repair.
 * All vertices belong to two exact parallel coordinate planes with bijective
 * matching rings. Both caps are triangulations of one simple polygon
 * (possibly with diagonal edges, but no holes or extra points); every perimeter edge has exactly one
 * triangulated rectangular wall. Consistent cap winding and a simple directed
 * boundary establish signed coverage one everywhere inside and zero outside.
 * No source coordinates are snapped, generated or repaired.
 */
export function certifyConcavePrism(mesh:LocalMesh):ConcavePrismProof|null {
 const v=mesh.vertices,t=mesh.triangles
 if(v.length<8||v.length>MAX_VERTICES||t.length<12||t.length>MAX_TRIANGLES||v.length%2)return null
 if(v.some(p=>!Array.isArray(p)||p.length!==3||p.some(n=>!Number.isFinite(n)))||
  t.some(f=>f.length!==3||new Set(f).size!==3||f.some(i=>!Number.isSafeInteger(i)||i<0||i>=v.length)))return null
 const used=new Set<number>(),faces=new Set<string>(),edges=new Map<string,[number,number][]>()
 for(const tri of t){
  const face=[...tri].sort((a,b)=>a-b).join(',')
  if(faces.has(face))return null;faces.add(face)
  for(let i=0;i<3;i++){
   const a=tri[i]!,b=tri[(i+1)%3]!;used.add(a)
   const key=edgeKey(a,b),list=edges.get(key)??[];list.push([a,b]);edges.set(key,list)
   if(list.length>2)return null
  }
 }
 if(used.size!==v.length||v.length-edges.size+t.length!==2||
   [...edges.values()].some(e=>e.length!==2||e[0]![0]!==e[1]![1]||e[0]![1]!==e[1]![0]))return null
 const min=[0,1,2].map(i=>Math.min(...v.map(p=>p[i]!))),max=[0,1,2].map(i=>Math.max(...v.map(p=>p[i]!)))
 const scale=Math.hypot(...max.map((n,i)=>n-min[i]!))
 if(!Number.isFinite(scale)||scale<=EPS)return null
 for(let axis=0;axis<3;axis++){
  const proof=proveAxis(axis)
  if(proof)return proof
 }
 return null
 function proveAxis(axis:number):ConcavePrismProof|null {
  const levels=[...new Set(v.map(p=>p[axis]!))].sort((a,b)=>a-b)
  if(levels.length!==2||(levels[1]!-levels[0]!)/scale<=CLEAR)return null
  const plane=[0,1,2].filter(i=>i!==axis) as [number,number]
  const low:number[]=[],high:number[]=[],xy=(p:MeshPoint):Point2=>[p[plane[0]]!,p[plane[1]]!]
  const point=(i:number):Point2=>plane.map(k=>(v[i]![k]!-min[k]!)/scale) as Point2
  const layer=(i:number)=>v[i]![axis]===levels[0]?0:1
  for(let i=0;i<v.length;i++)(layer(i)===0?low:high).push(i)
  if(low.length!==high.length||low.length<4)return null
  const counterpart=new Map<number,number>()
  for(const a of low){
   const matches=high.filter(b=>exactly(xy(v[a]!),xy(v[b]!)))
   if(matches.length!==1||[...counterpart.values()].includes(matches[0]!))return null
   counterpart.set(a,matches[0]!)
  }
  if(low.some((a,i)=>low.slice(i+1).some(b=>norm(point(a),point(b))<=CLEAR)))return null
  // Recover the exact perimeter from the triangulation's directed boundary.
  const bottom=t.filter(f=>f.every(i=>layer(i)===0)),top=t.filter(f=>f.every(i=>layer(i)===1))
  const walls=t.filter(f=>!f.every(i=>layer(i)===0)&&!f.every(i=>layer(i)===1))
  if(bottom.length!==low.length-2||top.length!==high.length-2||walls.length!==2*low.length)return null
  const boundary=(tris:typeof t):{loop:number[];signed:number}|null=>{
   const uses=new Map<string,[number,number][]>()
   let polarity=0,total=0
   for(const [a,b,c] of tris){
    const d=turn(point(a),point(b),point(c)),sign=Math.sign(d)
    if(Math.abs(d)<=CLEAR||(polarity&&polarity!==sign))return null
    polarity=sign;total+=d
    for(const [x,y] of [[a,b],[b,c],[c,a]] as [number,number][]){
     const key=edgeKey(x,y),list=uses.get(key)??[];list.push([x,y]);uses.set(key,list)
    }
   }
   const next=new Map<number,number>(),ends=new Set<number>()
   for(const list of uses.values()){
    if(list.length===2){if(list[0]![0]!==list[1]![1]||list[0]![1]!==list[1]![0])return null;continue}
    if(list.length!==1)return null
    const [a,b]=list[0]!
    if(next.has(a)||ends.has(b))return null;next.set(a,b);ends.add(b)
   }
   if(next.size!==low.length)return null
   const start=next.keys().next().value
   if(start===undefined)return null
   const loop:number[]=[],seen=new Set<number>()
   let curr=start
   while(!seen.has(curr)){
    seen.add(curr);loop.push(curr)
    const n=next.get(curr);if(n===undefined)return null;curr=n
   }
   const signed=area(loop.map(point))
   if(curr!==start||loop.length!==low.length||Math.sign(signed)!==polarity||Math.abs(signed-total)>EPS*Math.max(1,Math.abs(total)))return null
   return {loop,signed}
  }
  const b=boundary(bottom),h=boundary(top)
  if(!b||!h||Math.sign(b.signed)===Math.sign(h.signed))return null
  const ring=b.signed>0?[...b.loop]:[...b.loop].reverse()
  const p=ring.map(point),n=ring.length
  if(Math.abs(area(p))<=CLEAR)return null
  let reflex=false,orthogonal=true
  for(let i=0;i<n;i++){
   const a=p[i]!,b=p[(i+1)%n]!,c=p[(i+2)%n]!
   // Preserve the original orthogonal classification; diagonal edges need no snapping.
   const origA=xy(v[ring[i]!]!),origB=xy(v[ring[(i+1)%n]!]!)
   if(norm(a,b)<=CLEAR)return null
   if(origA[0]!==origB[0]&&origA[1]!==origB[1])orthogonal=false
   const z=turn(a,b,c);if(Math.abs(z)<=CLEAR)return null
   if(z<0)reflex=true
  }
  if(!reflex)return null
  // Nonadjacent perimeter edges must not cross, touch, overlap, or approach ambiguously.
  for(let i=0;i<n;i++)for(let j=i+1;j<n;j++){
   if(j===i+1||(i===0&&j===n-1))continue
   const a=p[i]!,b=p[(i+1)%n]!,c=p[j]!,d=p[(j+1)%n]!
   if(edgesUnsafe(a,b,c,d))return null
  }
  const topRing=ring.map(i=>counterpart.get(i)!)
  const topEdges=new Set(h.loop.map((a,i)=>edgeKey(a,h.loop[(i+1)%n]!)))
  if(topRing.some((a,i)=>!topEdges.has(edgeKey(a,topRing[(i+1)%n]!))))return null
  const sides:Face[]=[],consumed=new Set<number>()
  for(let i=0;i<n;i++){
   const a=ring[i]!,b=ring[(i+1)%n]!,A=counterpart.get(a)!,B=counterpart.get(b)!
   const allowed=new Set([a,b,A,B]),pair=walls.map((f,j)=>({f,j})).filter(({f})=>f.every(k=>allowed.has(k)))
   if(pair.length!==2||pair.some(({j})=>consumed.has(j)))return null
   const diagonal=pair[0]!.f.filter(k=>pair[1]!.f.includes(k))
   if(diagonal.length!==2||!(diagonal.includes(a)&&diagonal.includes(B)||diagonal.includes(b)&&diagonal.includes(A)))return null
   pair.forEach(({j})=>consumed.add(j))
   const d:Point2=[p[(i+1)%n]![0]-p[i]![0],p[(i+1)%n]![1]-p[i]![1]]
   const normal:MeshPoint=[0,0,0],length=Math.hypot(...d)
   normal[plane[0]]=d[1]/length;normal[plane[1]]=-d[0]/length
   sides.push({boundary:[a,b,B,A],normal})
  }
  if(consumed.size!==walls.length)return null
  const below:MeshPoint=[0,0,0],above:MeshPoint=[0,0,0]
  below[axis]=-1;above[axis]=1
  return {kind:orthogonal?'orthogonal-prism':'nonorthogonal-prism',axis,plane,caps:[{boundary:ring,normal:below},{boundary:topRing,normal:above}],sides}
 }
}
