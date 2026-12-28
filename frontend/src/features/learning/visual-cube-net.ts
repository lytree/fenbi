export type V3=[number,number,number]
export type CubeFace={id:string;x:number;y:number;parent:string|null;arrowQuarterTurn:number}
export type CubeNet={schemaVersion:1;sceneId:string;questionGid:string;questionRev:number;sceneRev:number;kind:'cube-net';assetHashes:[];faces:CubeFace[]}
type Pose={center:V3;u:V3;v:V3;n:V3}
export type FoldedCubeFace={id:string;vertices:V3[];arrow:V3[];normal:V3;center:V3}
const add=(a:V3,b:V3):V3=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]]
const mul=(a:V3,n:number):V3=>[a[0]*n,a[1]*n,a[2]*n]
const map=(p:Pose,n:V3):V3=>add(add(mul(p.u,n[0]),mul(p.v,n[1])),mul(p.n,n[2]))
const world=(p:Pose,n:V3)=>add(p.center,map(p,n))
const unit:Pose={center:[0,0,0],u:[1,0,0],v:[0,1,0],n:[0,0,1]}
const corners:V3[]=[[-.5,-.5,0],[.5,-.5,0],[.5,.5,0],[-.5,.5,0]]
const arrow:V3[]=[[-.12,-.28,0],[.12,-.28,0],[.12,.05,0],[.27,.05,0],[0,.34,0],[-.27,.05,0],[-.12,.05,0]]
const id=(s:unknown):s is string=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(s)
const obj=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const keys=(v:unknown,ks:string[]):v is Record<string,unknown>=>obj(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.prototype.hasOwnProperty.call(v,k))
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max
const dist=(a:CubeFace,b:CubeFace)=>Math.abs(a.x-b.x)+Math.abs(a.y-b.y)
function foldUnchecked(s:CubeNet,t:number):FoldedCubeFace[]{
 const faces=new Map(s.faces.map(f=>[f.id,f])),poses=new Map<string,Pose>()
 function pose(f:CubeFace):Pose{
  const cached=poses.get(f.id);if(cached)return cached
  if(f.parent===null){poses.set(f.id,unit);return unit}
  const parent=faces.get(f.parent)!,p=pose(parent),dx=f.x-parent.x,dy=f.y-parent.y
  const c=Math.cos(t*Math.PI/2),sn=Math.sin(t*Math.PI/2)
  const rotate=(v:V3):V3=>dx!==0?[v[0]*c-dx*v[2]*sn,v[1],dx*v[0]*sn+v[2]*c]:[v[0],v[1]*c-dy*v[2]*sn,dy*v[1]*sn+v[2]*c]
  const d:V3=[dx/2,dy/2,0]
  const result={center:world(p,add(d,rotate(d))),u:map(p,rotate(unit.u)),v:map(p,rotate(unit.v)),n:map(p,rotate(unit.n))}
  poses.set(f.id,result);return result
 }
 return s.faces.map(f=>{const p=pose(f),q=f.arrowQuarterTurn*Math.PI/2;return {id:f.id,center:p.center,normal:p.n,vertices:corners.map(c=>world(p,c)),arrow:arrow.map(([x,y])=>world(p,[x*Math.cos(q)-y*Math.sin(q),x*Math.sin(q)+y*Math.cos(q),0]))}})
}
export function validateCubeNet(raw:unknown):CubeNet|null{
 if(!keys(raw,['schemaVersion','sceneId','questionGid','questionRev','sceneRev','kind','assetHashes','faces'])||raw.schemaVersion!==1||raw.kind!=='cube-net'||!id(raw.sceneId)||!id(raw.questionGid)||!integer(raw.questionRev,1,2147483647)||!integer(raw.sceneRev,1,2147483647)||!Array.isArray(raw.assetHashes)||raw.assetHashes.length!==0||!Array.isArray(raw.faces)||raw.faces.length!==6)return null
 const seen=new Map<string,CubeFace>(),positions=new Set<string>()
 for(const f of raw.faces){
  if(!keys(f,['id','x','y','parent','arrowQuarterTurn'])||!id(f.id)||!integer(f.x,-5,5)||!integer(f.y,-5,5)||!(f.parent===null||id(f.parent))||!integer(f.arrowQuarterTurn,0,3))return null
  if(seen.has(f.id)||positions.has(f.x+','+f.y))return null
  seen.set(f.id,f as CubeFace);positions.add(f.x+','+f.y)
 }
 const s=raw as CubeNet,roots=s.faces.filter(f=>f.parent===null)
 if(roots.length!==1||roots[0]!.x!==0||roots[0]!.y!==0)return null
 for(const f of s.faces){
  if(f.parent!==null){const p=seen.get(f.parent);if(!p||dist(f,p)!==1)return null}
  let p=f;const chain=new Set<string>()
  while(p.parent!==null){if(chain.has(p.id))return null;chain.add(p.id);const parent=seen.get(p.parent);if(!parent)return null;p=parent}
 }
 for(let i=0;i<s.faces.length;i++)for(let j=i+1;j<s.faces.length;j++){const a=s.faces[i]!,b=s.faces[j]!;if(dist(a,b)===1&&a.parent!==b.id&&b.parent!==a.id)return null}
 const folded=foldUnchecked(s,1),enc=(v:V3)=>v.map(n=>Math.round(n*1000000)).join(',')
 const vertices=new Set<string>(),centers=new Set<string>(),normals=new Set<string>(),edges=new Map<string,number>()
 for(const face of folded){centers.add(enc(face.center));normals.add(enc(face.normal));face.vertices.forEach((v,i)=>{const a=enc(v),b=enc(face.vertices[(i+1)%4]!);vertices.add(a);const e=[a,b].sort().join('|');edges.set(e,(edges.get(e)??0)+1)})}
 return vertices.size===8&&centers.size===6&&normals.size===6&&edges.size===12&&[...edges.values()].every(n=>n===2)?s:null
}
export function foldCubeNet(scene:CubeNet,t:number):FoldedCubeFace[]{if(!Number.isFinite(t)||t<0||t>1||!validateCubeNet(scene))return [];return foldUnchecked(scene,t)}
export async function verifyCubePayload(sceneJson:string,hash:string,questionGid:string,questionRev:number,sceneRev:number):Promise<CubeNet|null>{
 if(typeof sceneJson!=='string'||sceneJson.length>16384||!/^[a-f0-9]{64}$/.test(hash)||!crypto.subtle)return null
 try{
  const bytes=new TextEncoder().encode(sceneJson);if(bytes.length>16384)return null
  const actual=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('')
  if(actual!==hash)return null
  const s=validateCubeNet(JSON.parse(sceneJson));return s&&s.questionGid===questionGid&&s.questionRev===questionRev&&s.sceneRev===sceneRev?s:null
 }catch{return null}
}