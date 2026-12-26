import {describe,it,expect} from 'vitest'
import {parseGlbMesh,parseObjMesh,importStaticMesh,maxMeshBytes} from '../features/learning/visual-local-mesh'
const text=(s:string)=>new TextEncoder().encode(s)
function glb(change?:(j:Record<string,unknown>)=>void,badIndex=false){
 const j:Record<string,unknown>={
  asset:{version:'2.0'},buffers:[{byteLength:42}],bufferViews:[{buffer:0,byteOffset:0,byteLength:36,target:34962},{buffer:0,byteOffset:36,byteLength:6,target:34963}],
  accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3'},{bufferView:1,componentType:5123,count:3,type:'SCALAR'}],
  meshes:[{primitives:[{attributes:{POSITION:0},indices:1,mode:4}]}],nodes:[{mesh:0}],scenes:[{nodes:[0]}],scene:0,
 }
 change?.(j)
 let json=text(JSON.stringify(j));const jPad=(4-json.length%4)%4
 if(jPad){const padded=new Uint8Array(json.length+jPad);padded.fill(32);padded.set(json);json=padded}
 const bytes=new Uint8Array(12+8+json.length+8+44),d=new DataView(bytes.buffer)
 d.setUint32(0,0x46546c67,true);d.setUint32(4,2,true);d.setUint32(8,bytes.length,true)
 d.setUint32(12,json.length,true);d.setUint32(16,0x4e4f534a,true);bytes.set(json,20)
 const head=20+json.length;d.setUint32(head,44,true);d.setUint32(head+4,0x004e4942,true)
 const start=head+8;[0,0,0,1,0,0,0,1,0].forEach((n,i)=>d.setFloat32(start+i*4,n,true))
 ;[0,1,badIndex?9:2].forEach((n,i)=>d.setUint16(start+36+i*2,n,true))
 return bytes
}
describe('G6 offline local mesh import preflight',()=>{
 const triangle='v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'
 it('reads local OBJ and subset static GLB identically',()=>{
  const obj=parseObjMesh(text(triangle)),g=parseGlbMesh(glb())
  expect(obj.code).toBe('OK');expect(g).toEqual(obj)
  expect(importStaticMesh('mesh.obj',text(triangle))).toEqual(obj)
  expect(importStaticMesh('mesh.gltf',text('{}')).mesh).toBeNull()
 })
 it('rejects OBJ external materials, texture refs, invalid indices, unsupported faces and oversized bytes',()=>{
  for(const s of [triangle+'mtllib https://example.invalid/a.mtl',triangle+'usemtl x',triangle+'f 1/1 2/2 3/3',triangle.replace('f 1 2 3','f 0 2 3'),triangle+'f 1 2 3',triangle.replace('v 0 1 0','v 2 0 0')])expect(parseObjMesh(text(s)).mesh).toBeNull()
  expect(parseObjMesh(new Uint8Array(maxMeshBytes+1)).mesh).toBeNull()
 })
 it('rejects GLB external URIs, extensions, animations, sparse accessors and damaged chunks',()=>{
  expect(parseGlbMesh(glb(j=>{j.buffers=[{byteLength:42,uri:'https://example.invalid/a.bin'}]})).mesh).toBeNull()
  expect(parseGlbMesh(glb(j=>{j.images=[{uri:'a.png'}]})).mesh).toBeNull()
  expect(parseGlbMesh(glb(j=>{j.extensionsUsed=['EXT_dummy']})).mesh).toBeNull()
  expect(parseGlbMesh(glb(j=>{j.animations=[]})).mesh).toBeNull()
  expect(parseGlbMesh(glb(j=>{(j.accessors as Record<string,unknown>[])[0]!.sparse={}})).mesh).toBeNull()
  expect(parseGlbMesh(glb(undefined,true)).mesh).toBeNull()
  expect(parseGlbMesh(glb().subarray(0,-1)).mesh).toBeNull()
 })

 it('triangulates convex OBJ quads with relative indices, optional normals/UVs and labels, but not concave or nonplanar polygons',()=>{
  const q='o quad\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nvn 0 0 1\ns 1\nf -4/1/1 -3/2/1 -2/3/1 -1/4/1'
  expect(parseObjMesh(text(q)).mesh?.triangles).toEqual([[0,1,2],[0,2,3]])
  expect(parseObjMesh(text(q.replace('v 1 1 0','v .2 .2 0'))).mesh).toBeNull()
  expect(parseObjMesh(text(q.replace('v 1 1 0','v 1 1 1'))).mesh).toBeNull()
  expect(parseObjMesh(text(q.replace('-4/1/1','-5/1/1'))).mesh).toBeNull()
 })
 it('accepts bounded translated static GLB nodes and multiple primitives, but rejects unreferenced data and transforms',()=>{
  const translated=parseGlbMesh(glb(j=>{j.nodes=[{mesh:0,translation:[1,2,3]}]}))
  expect(translated.mesh?.vertices[0]).toEqual([1,2,3])
  expect(parseGlbMesh(glb(j=>{j.nodes=[{mesh:0,rotation:[0,0,0,1]}]})).mesh).toBeNull()
  const multi=parseGlbMesh(glb(j=>{j.meshes=[{primitives:[{attributes:{POSITION:0},indices:1},{attributes:{POSITION:0},indices:1}]}]}))
  expect(multi.mesh?.triangles.length).toBe(2)
  expect(parseGlbMesh(glb(j=>{j.accessors=[...(j.accessors as unknown[]),{bufferView:0,componentType:5126,count:3,type:'VEC3'}]})).mesh).toBeNull()
 })
})