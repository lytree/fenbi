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
export function parseObjMesh(bytes:Uint8Array):MeshPreview{
 if(!bytes.length||bytes.length>maxMeshBytes)return reject('SIZE')
 let text:string;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)}catch{return reject('ENCODING')}
 const vertices:MeshPoint[]=[],triangles:MeshTriangle[]=[]
 for(const line of text.split(/\r?\n/)){
  const trimmed=line.split('#',1)[0]!.trim();if(!trimmed)continue
  const f=trimmed.split(/\s+/),cmd=f.shift()
  if(cmd==='v'&&f.length===3&&f.every(n=>/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(n))){
   if(vertices.length>=maxVertices)return reject('GEOMETRY_LIMIT')
   const v=f.map(Number) as MeshPoint;if(!v.every(coord))return reject('COORDINATE');vertices.push(v)
  }else if(cmd==='f'&&f.length===3&&f.every(n=>/^[1-9]\d*$/.test(n))){
   if(triangles.length>=maxTriangles)return reject('GEOMETRY_LIMIT');triangles.push(f.map(n=>Number(n)-1) as MeshTriangle)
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
 if(!strict(root,['asset','buffers','bufferViews','accessors','meshes','nodes','scenes','scene'])||
  !strict(root.asset,['version'],['generator'])||root.asset.version!=='2.0'||(root.asset.generator!==undefined&&(typeof root.asset.generator!=='string'||root.asset.generator.length>100))||
  !Array.isArray(root.buffers)||root.buffers.length!==1||!strict(root.buffers[0],['byteLength'])||!int(root.buffers[0].byteLength,1,binLen)||binLen-root.buffers[0].byteLength>3||
  !Array.isArray(root.bufferViews)||root.bufferViews.length!==2||!Array.isArray(root.accessors)||root.accessors.length!==2||
  !Array.isArray(root.meshes)||root.meshes.length!==1||!strict(root.meshes[0],['primitives'])||
  !Array.isArray(root.nodes)||root.nodes.length!==1||!strict(root.nodes[0],['mesh'])||root.nodes[0].mesh!==0||
  !Array.isArray(root.scenes)||root.scenes.length!==1||!strict(root.scenes[0],['nodes'])||!Array.isArray(root.scenes[0].nodes)||root.scenes[0].nodes.length!==1||root.scenes[0].nodes[0]!==0||root.scene!==0)return reject('GLB_UNSUPPORTED_STRUCTURE')
 const bLen=root.buffers[0].byteLength,primitives=root.meshes[0].primitives
 if(!Array.isArray(primitives)||primitives.length!==1||!strict(primitives[0],['attributes','indices'],['mode'])||
  !strict(primitives[0].attributes,['POSITION'])||!int(primitives[0].attributes.POSITION,0,1)||!int(primitives[0].indices,0,1)||
  primitives[0].attributes.POSITION===primitives[0].indices||(primitives[0].mode!==undefined&&primitives[0].mode!==4))return reject('GLB_PRIMITIVE')
 function access(index:number,type:'position'|'index'){
  const a=(root as {accessors:unknown[]}).accessors[index]
  if(!strict(a,['bufferView','componentType','count','type'],['byteOffset','min','max'])||!int(a.bufferView,0,1)||a.byteOffset!==undefined&&a.byteOffset!==0)return null
  const view=(root as {bufferViews:unknown[]}).bufferViews[a.bufferView]
  if(!strict(view,['buffer','byteLength'],['byteOffset','target'])||view.buffer!==0||!int(view.byteLength,1,bLen)||!int(view.byteOffset??0,0,bLen))return null
  const size=type==='position'?12:a.componentType===5123?2:a.componentType===5125?4:0
  const at=Number(view.byteOffset??0)
  if(!size||at%4||at+view.byteLength>bLen||!int(a.count,type==='position'?3:3,type==='position'?maxVertices:maxTriangles*3)||a.count*size!==view.byteLength)return null
  if(type==='position'&&(a.componentType!==5126||a.type!=='VEC3'||view.target!==undefined&&view.target!==34962))return null
  if(type==='index'&&(a.type!=='SCALAR'||a.count%3!==0||view.target!==undefined&&view.target!==34963))return null
  for(const bound of [a.min,a.max])if(bound!==undefined&&(!Array.isArray(bound)||bound.length!==(type==='position'?3:1)||!bound.every(n=>typeof n==='number'&&Number.isFinite(n))))return null
  return {start:binStart+at,end:binStart+at+view.byteLength,count:a.count,size}
 }
 const pos=access(primitives[0].attributes.POSITION,'position'),idx=access(primitives[0].indices,'index')
 if(!pos||!idx||pos.start<idx.end&&idx.start<pos.end)return reject('GLB_ACCESSOR')
 const vertices:MeshPoint[]=Array.from({length:pos.count},(_,i)=>[d.getFloat32(pos.start+i*12,true),d.getFloat32(pos.start+i*12+4,true),d.getFloat32(pos.start+i*12+8,true)])
 const ix=(i:number)=>idx.size===2?d.getUint16(idx.start+i*2,true):d.getUint32(idx.start+i*4,true)
 const triangles:MeshTriangle[]=Array.from({length:idx.count/3},(_,i)=>[ix(i*3),ix(i*3+1),ix(i*3+2)])
 return validate(vertices,triangles)
}
export function parseGlbMesh(bytes:Uint8Array):MeshPreview{try{return readGlb(bytes)}catch{return reject('GLB_INVALID')}}
export function importStaticMesh(name:string,bytes:Uint8Array):MeshPreview{
 if(/\.obj$/i.test(name))return parseObjMesh(bytes)
 if(/\.glb$/i.test(name))return parseGlbMesh(bytes)
 return reject('UNSUPPORTED_FORMAT')
}