/** G4/G5 local bounded solids and convex oblique sections; no image interpretation. */
export type Point3=[number,number,number]
export type Point2=[number,number]
export type ConvexSolidKind='tetrahedron'|'triangular-prism'|'square-pyramid'|'octahedron'
export type ConvexSolid={vertices:Point3[];faces:number[][]}
export type Plane={normal:Point3;offset:number}
const EPS=1e-9
const subtract=(a:Point3,b:Point3):Point3=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]]
const add=(a:Point3,b:Point3):Point3=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]]
const mul=(a:Point3,s:number):Point3=>[a[0]*s,a[1]*s,a[2]*s]
const dot=(a:Point3,b:Point3)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2]
const cross=(a:Point3,b:Point3):Point3=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
const norm=(p:Point3)=>Math.hypot(...p)
const normalized=(p:Point3):Point3=>mul(p,1/norm(p))
const finite3=(p:unknown):p is Point3=>Array.isArray(p)&&p.length===3&&p.every(n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=8)
export function convexSolid(kind:ConvexSolidKind):ConvexSolid|null{
 switch(kind){
 case 'tetrahedron':return {vertices:[[0,0,0],[1,0,0],[0,1,0],[0,0,1]],faces:[[0,2,1],[0,1,3],[1,2,3],[2,0,3]]}
 case 'triangular-prism':return {vertices:[[0,0,0],[1,0,0],[0,1,0],[0,0,1],[1,0,1],[0,1,1]],faces:[[0,2,1],[3,4,5],[0,1,4,3],[1,2,5,4],[2,0,3,5]]}
 case 'square-pyramid':return {vertices:[[-1,-1,0],[1,-1,0],[1,1,0],[-1,1,0],[0,0,1]],faces:[[0,3,2,1],[0,1,4],[1,2,4],[2,3,4],[3,0,4]]}
 case 'octahedron':return {vertices:[[1,0,0],[0,1,0],[-1,0,0],[0,-1,0],[0,0,1],[0,0,-1]],faces:[[0,1,4],[1,2,4],[2,3,4],[3,0,4],[1,0,5],[2,1,5],[3,2,5],[0,3,5]]}
 default:return null
 }
}
/** Intersect a plane with edges of a known convex solid, never arbitrary unverified or nonconvex surfaces. */
export function convexSection(kind:ConvexSolidKind,plane:Plane):{vertices:Point3[];projection:Point2[];area:number;perimeter:number}|null{
 const s=convexSolid(kind)
 if(!s||!plane||!finite3(plane.normal)||norm(plane.normal)<EPS||!Number.isFinite(plane.offset)||Math.abs(plane.offset)>16)return null
 const len=norm(plane.normal),n=normalized(plane.normal),offset=plane.offset/len
 const distance=s.vertices.map(v=>dot(v,n)-offset)
 if(distance.every(d=>d>=-EPS)||distance.every(d=>d<=EPS))return null // no zero-area or boundary-only slice
 const pairs=new Set<string>(),vertices:Point3[]=[]
 function include(v:Point3){if(!vertices.some(w=>norm(subtract(v,w))<EPS))vertices.push(v)}
 for(const face of s.faces)for(let i=0;i<face.length;i++){
  const a=face[i]!,b=face[(i+1)%face.length]!,key=[Math.min(a,b),Math.max(a,b)].join(',')
  if(pairs.has(key))continue;pairs.add(key)
  const da=distance[a]!,db=distance[b]!,u=s.vertices[a]!,v=s.vertices[b]!
  if(Math.abs(da)<EPS)include(u)
  if(Math.abs(db)<EPS)include(v)
  if((da<-EPS&&db>EPS)||(da>EPS&&db<-EPS))include(add(u,mul(subtract(v,u),da/(da-db))))
 }
 if(vertices.length<3)return null
 const center=mul(vertices.reduce((a,b)=>add(a,b),[0,0,0] as Point3),1/vertices.length)
 const basis=normalized(cross(n,Math.abs(n[0])<.8?[1,0,0]:[0,1,0])),other=cross(n,basis)
 const sorted=vertices.map(v=>{const r=subtract(v,center);return {v,p:[dot(r,basis),dot(r,other)] as Point2}}).sort((a,b)=>Math.atan2(a.p[1],a.p[0])-Math.atan2(b.p[1],b.p[0]))
 const points=sorted.map(v=>v.p)
 let twiceArea=0,perimeter=0
 for(let i=0;i<points.length;i++){const a=points[i]!,b=points[(i+1)%points.length]!;twiceArea+=a[0]*b[1]-a[1]*b[0];perimeter+=Math.hypot(a[0]-b[0],a[1]-b[1])}
 const area=Math.abs(twiceArea)/2
 return area>EPS?{vertices:sorted.map(v=>v.v),projection:points,area,perimeter}:null
}
function cells(raw:unknown):Point3[]|null{
 if(!Array.isArray(raw)||raw.length<1||raw.length>64||!raw.every(v=>finite3(v)&&v.every(Number.isInteger))||
    new Set(raw.map(v=>v.join(','))).size!==raw.length)return null
 return raw.map(v=>[...v] as Point3)
}
export type VoxelViews={front:Point2[];side:Point2[];top:Point2[];count:number;surfaceFaces:number}
/** Orthogonal projections use a set to avoid double-counting hidden cubes. */
export function voxelViews(raw:unknown):VoxelViews|null{
 const c=cells(raw);if(!c)return null
 const project=(a:number,b:number):Point2[]=>[...new Map(c.map(v=>{const p:[number,number]=[v[a]!,v[b]!];return [p.join(','),p]})).values()].sort((p,q)=>p[0]-q[0]||p[1]-q[1])
 const set=new Set(c.map(v=>v.join(',')));let surfaceFaces=0
 for(const v of c)for(const d of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]] as Point3[])if(!set.has(add(v,d).join(',')))surfaceFaces++
 return {front:project(0,2),side:project(1,2),top:project(0,1),count:c.length,surfaceFaces}
}
/** Build only outward exposed unit faces for a bounded cube model; internal faces are eliminated. */
export function voxelSurface(raw:unknown):{vertices:Point3[];faces:number[][]}|null{
 const c=cells(raw);if(!c)return null
 const set=new Set(c.map(v=>v.join(','))),vertices:Point3[]=[],faces:number[][]=[]
 const dirs:Point3[]=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]
 const quads:Point3[][]=[[[1,0,0],[1,1,0],[1,1,1],[1,0,1]],[[0,0,0],[0,0,1],[0,1,1],[0,1,0]],[[0,1,0],[0,1,1],[1,1,1],[1,1,0]],[[0,0,0],[1,0,0],[1,0,1],[0,0,1]],[[0,0,1],[1,0,1],[1,1,1],[0,1,1]],[[0,0,0],[0,1,0],[1,1,0],[1,0,0]]]
 for(const v of c)dirs.forEach((d,i)=>{if(set.has(add(v,d).join(',')))return;faces.push(quads[i]!.map(q=>{vertices.push(add(v,q));return vertices.length-1}))})
 return {vertices,faces}
}
/** Rotate a model by integer quarter turns about X/Y/Z, no fractional or reflection transforms. */
export function rotateVoxels(raw:unknown,axis:'x'|'y'|'z',turns:number):Point3[]|null{
 const c=cells(raw);if(!c||!['x','y','z'].includes(axis)||!Number.isInteger(turns)||turns<0||turns>3)return null
 return c.map(v=>{let [x,y,z]=v;for(let i=0;i<turns;i++)if(axis==='x')[y,z]=[-z,y];else if(axis==='y')[x,z]=[z,-x];else [x,y]=[-y,x];return [x,y,z]})
}