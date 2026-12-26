import {describe,it,expect} from 'vitest'
import vectors from '../../../tools/contracts/visual-cube-net-vectors.json'
import {validateCubeNet,foldCubeNet,verifyCubePayload} from '../features/learning/visual-cube-net'
describe('G4 published cube-net',()=>{
 it('matches P0 and C# exact six faces and arrow direction; does not mutate scene',()=>{
  const scene=validateCubeNet(vectors.scene)!
  expect(scene).not.toBeNull()
  const serialized=JSON.stringify(scene)
  const closed=foldCubeNet(scene,1)
  for(let i=0;i<closed.length;i++){
   const f=closed[i]!,target=vectors.closed[i]!
   expect(f.id).toBe(target.id)
   const eq=(a:number[],b:number[],s=1)=>a.forEach((n,j)=>expect(n*s).toBeCloseTo(b[j]!,7))
   eq(f.center,target.center,2);eq(f.normal,target.normal)
   f.vertices.forEach((v,j)=>eq(v,target.vertices[j]!,2))
   eq(f.arrow[4]!.map((v,j)=>(v-f.center[j]!)/.34),target.direction)
  }
  expect(JSON.stringify(scene)).toBe(serialized);expect(foldCubeNet(scene,NaN)).toEqual([])
 })
 it('rejects unsupported resources, scripting, missing parent, cycles, nonclosure and malformed coordinates',()=>{
  expect(validateCubeNet({...vectors.scene,assetHashes:['external']})).toBeNull()
  expect(validateCubeNet({...vectors.scene,script:'alert(1)'})).toBeNull()
  const clone=()=>structuredClone(vectors.scene)
  let s=clone();s.faces[1]!.parent='bad';expect(validateCubeNet(s)).toBeNull()
  s=clone();s.faces[2]!.parent='F6';expect(validateCubeNet(s)).toBeNull()
  s=clone();s.faces=s.faces.map((f,i)=>({...f,x:i,y:0,parent:i?'F'+i:null}));expect(validateCubeNet(s)).toBeNull()
  s=clone();s.faces[0]!.x=NaN;expect(validateCubeNet(s)).toBeNull()
 })
 it('requires SHA-256 and matching scene/question revisions',async()=>{
  const raw=JSON.stringify(vectors.scene)
  const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw)))].map(n=>n.toString(16).padStart(2,'0')).join('')
  expect(await verifyCubePayload(raw,hash,vectors.scene.questionGid,1,1)).not.toBeNull()
  expect(await verifyCubePayload(raw+' ',hash,vectors.scene.questionGid,1,1)).toBeNull()
  expect(await verifyCubePayload(raw,hash,vectors.scene.questionGid,2,1)).toBeNull()
  expect(await verifyCubePayload(raw,hash,vectors.scene.questionGid,1,2)).toBeNull()
 })
})