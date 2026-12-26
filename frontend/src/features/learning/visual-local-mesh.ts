/** G6 bounded static mesh import: original local bytes only. No external resources or executable glTF extensions. */
export type MeshPoint=[number,number,number]
export type MeshTriangle=[number,number,number]
export type LocalMesh={vertices:MeshPoint[];triangles:MeshTriangle[]}
export type MeshPreview={mesh:LocalMesh|null;code:string}
export const maxMeshBytes=1024*1024
const maxVertices=4096,maxTriangles=8192
const reject=(code:string):MeshPreview=>({mesh:null,code})
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)
const strict=(x:unknown,required:string[],optional:string[]=[]):x is Record<string,unknown>=>
 obj(x)&&required.every(k=>Object.prototype.hasOwnProperty.call(x,k))&&Object.keys(x).every(k=>required.includes(k)||optional.includes(k))
const int=(x:unknown,min:number,max:number):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=min&&x<=max
const coord=(n:number)=>Number.isFinite(n)&&Math.abs(n)<=1000
/** Strict normalized geometry candidate; refuses unknown/executable fields, never publishes or uploads. */
export function validateLocalMesh(value:unknown):MeshPreview{
 if(!strict(value,['vertices','triangles'])||!Array.isArray(value.vertices)||!Array.isArray(value.triangles)||
    value.vertices.length>maxVertices||value.triangles.length>maxTriangles||
    !value.vertices.every(v=>Array.isArray(v)&&v.length===3&&v.every(n=>typeof n==='number'&&coord(n)))||
    !value.triangles.every(t=>Array.isArray(t)&&t.length===3&&t.every(n=>int(n,0,value.vertices instanceof Array?value.vertices.length-1:-1))))return reject('CANDIDATE_FIELDS')
 return validate((value.vertices as MeshPoint[]).map(v=>[...v]),(value.triangles as MeshTriangle[]).map(t=>[...t]))
}
function validate(vertices:MeshPoint[],triangles:MeshTriangle[]):MeshPreview{
 if(vertices.length<3||vertices.length>maxVertices||triangles.length<1||triangles.length>maxTriangles||vertices.some(v=>v.length!==3||!v.every(coord)))return reject('GEOMETRY_LIMIT')
 const seen=new Set<string>()
 for(const t of triangles){
  if(t.length!==3||!t.every(i=>int(i,0,vertices.length-1))||new Set(t).size!==3)return reject('INDEX')
  const k=[...t].sort((a,b)=>a-b).join(',');if(seen.has(k))return reject('DUPLICATE_FACE');seen.add(k)
  const [a,b,c]=t.map(i=>vertices[i]!) as [MeshPoint,MeshPoint,MeshPoint]
  const u=b.map((v,i)=>v-a[i]!) as MeshPoint,v=c.map((n,i)=>n-a[i]!) as MeshPoint
  const cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]]
  if(cross.every(n=>Math.abs(n)<1e-12))return reject('DEGENERATE_FACE')
 }
 return {mesh:{vertices,triangles},code:'OK'}
}
/** Planar convex n-gons only; no ambiguous fan triangulation of concave/self-intersecting faces. */
function polygonTriangles(vertices:MeshPoint[],face:number[]):MeshTriangle[]|null{
 if(face.length<3||face.length>32||new Set(face).size!==face.length||face.some(i=>!int(i,0,vertices.length-1)))return null
 const p=face.map(i=>vertices[i]!),sub=(a:MeshPoint,b:MeshPoint)=>a.map((n,i)=>n-b[i]!) as MeshPoint
 const cross=(a:MeshPoint,b:MeshPoint):MeshPoint=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
 const dot=(a:MeshPoint,b:MeshPoint)=>a.reduce((n,v,i)=>n+v*b[i]!,0)
 const n=cross(sub(p[1]!,p[0]!),sub(p[2]!,p[1]!)),length=Math.hypot(...n);if(length<1e-10)return null
 const normal=n.map(v=>v/length) as MeshPoint
 if(p.some(v=>Math.abs(dot(sub(v,p[0]!),normal))>1e-6))return null
 // All other vertices must be strictly on the same side of every directed edge.
 for(let i=0;i<p.length;i++){
  const a=p[i]!,b=p[(i+1)%p.length]!,edge=sub(b,a)
  for(let j=0;j<p.length;j++)if(j!==i&&j!==(i+1)%p.length&&dot(cross(edge,sub(p[j]!,a)),normal)<=1e-10)return null
 }
 return face.slice(1,-1).map((b,i)=>[face[0]!,b,face[i+2]!])
}
export function parseObjMesh(bytes:Uint8Array):MeshPreview{
 if(!bytes.length||bytes.length>maxMeshBytes)return reject('SIZE')
 let text:string;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)}catch{return reject('ENCODING')}
 const vertices:MeshPoint[]=[],triangles:MeshTriangle[]=[]
 let texcoords=0,normals=0
 const numeric=(n:string)=>/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(n)&&coord(Number(n))
 const index=(n:string,count:number)=>{if(!/^-?[1-9]\d*$/.test(n))return -1;const i=Number(n);return int(i,-count,count)?i<0?count+i:i-1:-1}
 for(const line of text.split(/\r?\n/)){
  const trimmed=line.split('#',1)[0]!.trim();if(!trimmed)continue
  const f=trimmed.split(/\s+/),cmd=f.shift()
  if(cmd==='v'&&f.length===3&&f.every(numeric)){
   if(vertices.length>=maxVertices)return reject('GEOMETRY_LIMIT');vertices.push(f.map(Number) as MeshPoint)
  }else if(cmd==='vt'&&f.length>=1&&f.length<=3&&f.every(numeric)){
   if(++texcoords>maxVertices)return reject('GEOMETRY_LIMIT')
  }else if(cmd==='vn'&&f.length===3&&f.every(numeric)&&Math.hypot(...f.map(Number))>1e-12){
   if(++normals>maxVertices)return reject('GEOMETRY_LIMIT')
  }else if(cmd==='o'||cmd==='g'){
   if(f.length>4||f.some(x=>!/^[A-Za-z0-9_.-]{1,64}$/.test(x)))return reject('OBJ_UNSUPPORTED_DIRECTIVE')
  }else if(cmd==='s'&&f.length===1&&/^(off|on|[0-9]{1,8})$/.test(f[0]!)){
   // Static wireframe ignores smoothing, but never resolves a material.
  }else if(cmd==='f'&&f.length>=3&&f.length<=32){
   const face:number[]=[]
   for(const token of f){
    const parts=token.split('/');if(parts.length>3||!parts[0]||parts.length===2&&!parts[1]||parts.length===3&&!parts[2])return reject('INDEX')
    const v=index(parts[0],vertices.length);if(v<0)return reject('INDEX')
    if(parts[1]&&index(parts[1],texcoords)<0||parts[2]&&index(parts[2],normals)<0)return reject('INDEX')
    face.push(v)
   }
   const t=polygonTriangles(vertices,face);if(!t)return reject('OBJ_NONCONVEX_OR_DEGENERATE')
   if(triangles.length+t.length>maxTriangles)return reject('GEOMETRY_LIMIT');triangles.push(...t)
  }else return reject('OBJ_UNSUPPORTED_DIRECTIVE')
 }
 return validate(vertices,triangles)
}
function readGlb(bytes:Uint8Array):MeshPreview{
 if(bytes.length<28||bytes.length>maxMeshBytes)return reject('SIZE')
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),u32=(i:number)=>d.getUint32(i,true)
 if(u32(0)!==0x46546c67||u32(4)!==2||u32(8)!==bytes.length)return reject('GLB_HEADER')
 const jLen=u32(12),binHead=20+jLen
 if(jLen===0||jLen%4||binHead+8>bytes.length||u32(16)!==0x4e4f534a)return reject('GLB_JSON_CHUNK')
 const binLen=u32(binHead),binStart=binHead+8
 if(binLen%4||binStart+binLen!==bytes.length||u32(binHead+4)!==0x004e4942)return reject('GLB_BINARY_CHUNK')
 let root:unknown
 try{root=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(20,binHead)))}catch{return reject('GLB_JSON')}
 const name=(x:unknown)=>x===undefined||typeof x==='string'&&x.length<=100
 if(!strict(root,['asset','buffers','bufferViews','accessors','meshes','nodes','scenes','scene'])||
  !strict(root.asset,['version'],['generator'])||root.asset.version!=='2.0'||!name(root.asset.generator)||
  !Array.isArray(root.buffers)||root.buffers.length!==1||!strict(root.buffers[0],['byteLength'])||!int(root.buffers[0].byteLength,1,binLen)||binLen-root.buffers[0].byteLength>3||
  !Array.isArray(root.bufferViews)||root.bufferViews.length<1||root.bufferViews.length>64||!Array.isArray(root.accessors)||root.accessors.length<1||root.accessors.length>64||
  !Array.isArray(root.meshes)||root.meshes.length<1||root.meshes.length>8||
  !Array.isArray(root.nodes)||root.nodes.length<1||root.nodes.length>8||
  !Array.isArray(root.scenes)||root.scenes.length!==1||!strict(root.scenes[0],['nodes'],['name'])||!name(root.scenes[0].name)||
  !Array.isArray(root.scenes[0].nodes)||root.scenes[0].nodes.length!==root.nodes.length||root.scene!==0)return reject('GLB_UNSUPPORTED_STRUCTURE')
 const bLen=root.buffers[0].byteLength,views=root.bufferViews as unknown[],accessors=root.accessors as unknown[],meshes=root.meshes as unknown[],nodes=root.nodes as unknown[]
 // Every node must be present exactly once in the single local scene, no hierarchy, cameras or executable extensions.
 if(new Set(root.scenes[0].nodes).size!==nodes.length||!root.scenes[0].nodes.every((i:unknown)=>int(i,0,nodes.length-1)))return reject('GLB_NODES')
 type A={start:number;end:number;count:number;stride:number;size:number;component:number;view:number}
 const usedA=new Set<number>(),usedV=new Set<number>()
 function access(index:unknown,type:'position'|'index'|'normal'|'texcoord'):A|null{
  if(!int(index,0,accessors.length-1))return null
  const a=accessors[index]
  if(!strict(a,['bufferView','componentType','count','type'],['byteOffset','min','max','normalized','name'])||!name(a.name)||!int(a.bufferView,0,views.length-1)||
    a.normalized!==undefined&&a.normalized!==false||!int(a.byteOffset??0,0,bLen)||!int(a.count,3,type==='index'?maxTriangles*3:maxVertices))return null
  const view=views[a.bufferView]
  if(!strict(view,['buffer','byteLength'],['byteOffset','target','byteStride','name'])||!name(view.name)||view.buffer!==0||!int(view.byteLength,1,bLen)||!int(view.byteOffset??0,0,bLen))return null
  const component=Number(a.componentType),typeSize=type==='texcoord'?2:type==='index'?1:3
  const bytesPer=type==='index'?component===5121?1:component===5123?2:component===5125?4:0:component===5126?4:0
  const size=typeSize*bytesPer,stride=Number(view.byteStride??size),at=Number(view.byteOffset??0),rel=Number(a.byteOffset??0)
  if(!size||!int(stride,size,252)||stride%bytesPer||rel%bytesPer||(at+rel)%bytesPer||at+view.byteLength>bLen||
     rel+(a.count-1)*stride+size>view.byteLength||type==='index'&&view.byteStride!==undefined||
     type!=='index'&&view.byteStride!==undefined&&(stride%4||stride<4)||
     a.type!==(type==='index'?'SCALAR':type==='texcoord'?'VEC2':'VEC3')||
     view.target!==undefined&&view.target!==(type==='index'?34963:34962))return null
  for(const bound of [a.min,a.max])if(bound!==undefined&&(!Array.isArray(bound)||bound.length!==typeSize||!bound.every(n=>typeof n==='number'&&Number.isFinite(n))))return null
  usedA.add(index);usedV.add(a.bufferView)
  return {start:binStart+at+rel,end:binStart+at+rel+(a.count-1)*stride+size,count:a.count,stride,size,component,view:a.bufferView}
 }
 function vector(a:A,i:number,dim:number):number[]{return Array.from({length:dim},(_,j)=>d.getFloat32(a.start+i*a.stride+j*4,true))}
 const vertices:MeshPoint[]=[],triangles:MeshTriangle[]=[],usedMeshes=new Set<number>()
 for(const node of nodes){
  if(!strict(node,['mesh'],['name','translation'])||!name(node.name)||!int(node.mesh,0,meshes.length-1))return reject('GLB_NODE')
  const translate=node.translation??[0,0,0]
  if(!Array.isArray(translate)||translate.length!==3||!translate.every(n=>typeof n==='number'&&coord(n)))return reject('GLB_TRANSFORM')
  usedMeshes.add(node.mesh);const mesh=meshes[node.mesh]
  if(!strict(mesh,['primitives'],['name'])||!name(mesh.name)||!Array.isArray(mesh.primitives)||mesh.primitives.length<1||mesh.primitives.length>16)return reject('GLB_MESH')
  for(const p of mesh.primitives){
   if(!strict(p,['attributes'],['indices','mode'])||!strict(p.attributes,['POSITION'],['NORMAL','TEXCOORD_0'])||(p.mode!==undefined&&p.mode!==4))return reject('GLB_PRIMITIVE')
   const pos=access(p.attributes.POSITION,'position')
   if(!pos||vertices.length+pos.count>maxVertices)return reject('GLB_ACCESSOR')
   if(p.attributes.NORMAL!==undefined){
    const n=access(p.attributes.NORMAL,'normal');if(!n||n.count!==pos.count)return reject('GLB_NORMAL')
    for(let i=0;i<n.count;i++)if(!vector(n,i,3).every(coord))return reject('GLB_NORMAL')
   }
   if(p.attributes.TEXCOORD_0!==undefined){
    const t=access(p.attributes.TEXCOORD_0,'texcoord');if(!t||t.count!==pos.count)return reject('GLB_TEXCOORD')
    for(let i=0;i<t.count;i++)if(!vector(t,i,2).every(coord))return reject('GLB_TEXCOORD')
   }
   const idx=p.indices===undefined?null:access(p.indices,'index')
   if(p.indices!==undefined&&!idx)return reject('GLB_ACCESSOR')
   const count=idx?.count??pos.count
   if(count%3||triangles.length+count/3>maxTriangles)return reject('GLB_TRIANGLES')
   // Index and position views cannot overlap one another, even when optional attributes interleave.
   if(idx&&idx.start<pos.end&&pos.start<idx.end)return reject('GLB_ACCESSOR')
   const base=vertices.length
   for(let i=0;i<pos.count;i++){const v=vector(pos,i,3).map((n,j)=>n+translate[j]!) as MeshPoint;if(!v.every(coord))return reject('COORDINATE');vertices.push(v)}
   function index(i:number){if(!idx)return i;const at=idx.start+i*idx.stride;return idx.component===5121?d.getUint8(at):idx.component===5123?d.getUint16(at,true):d.getUint32(at,true)}
   for(let i=0;i<count;i+=3){
    const t=[index(i),index(i+1),index(i+2)]
    if(t.some(j=>!int(j,0,pos.count-1)))return reject('INDEX')
    triangles.push(t.map(j=>j+base) as MeshTriangle)
   }
  }
 }
 if(usedMeshes.size!==meshes.length||usedA.size!==accessors.length||usedV.size!==views.length)return reject('GLB_UNREFERENCED_DATA')
 return validate(vertices,triangles)
}
export function parseGlbMesh(bytes:Uint8Array):MeshPreview{try{return readGlb(bytes)}catch{return reject('GLB_INVALID')}}
export function importStaticMesh(name:string,bytes:Uint8Array):MeshPreview{
 if(/\.obj$/i.test(name))return parseObjMesh(bytes)
 if(/\.glb$/i.test(name))return parseGlbMesh(bytes)
 return reject('UNSUPPORTED_FORMAT')
}