import {describe,expect,it} from 'vitest'
import type {LocalMesh} from '../features/learning/visual-local-mesh'
import {certifyConcavePrism} from '../features/learning/visual-mesh-prism'
import {certifyConvexMesh} from '../features/learning/visual-mesh-solid'
import {meshPrismView,meshWireframe} from '../features/learning/visual-mesh-review'

type P=[number,number]
type T=[number,number,number]
function prism(ring:P[],cap:T[]):LocalMesh{
 const n=ring.length,vertices=([0,2].flatMap(z=>ring.map(([x,y]):[number,number,number]=>[x,y,z])))
 const triangles:T[]=[...cap.map(([a,b,c]):T=>[a,c,b]),...cap.map(([a,b,c]):T=>[a+n,b+n,c+n])]
 for(let i=0;i<n;i++){const j=(i+1)%n;triangles.push([i,j,j+n],[i,j+n,i+n])}
 return {vertices,triangles}
}
const l=prism([[0,0],[2,0],[2,1],[1,1],[1,2],[0,2]],[[0,1,2],[0,2,3],[0,3,4],[0,4,5]])
const u=prism([[0,0],[4,0],[4,4],[3,4],[3,1],[1,1],[1,4],[0,4]],[[0,1,4],[1,2,3],[1,3,4],[0,4,5],[0,5,7],[5,6,7]])
describe('proof of simple closed concave orthogonal prisms',()=>{
 it('certifies L and U prisms, reversed consistent winding, and coordinate-axis permutations',()=>{
  for(const m of [l,u]){
   expect(certifyConvexMesh(m)).toBeNull()
   const proof=certifyConcavePrism(m)!
   expect(proof.kind).toBe('orthogonal-prism')
   expect(proof.sides).toHaveLength(m.vertices.length/2)
   expect(proof.caps.map(f=>f.boundary.length)).toEqual([m.vertices.length/2,m.vertices.length/2])
   expect(certifyConcavePrism({...m,triangles:m.triangles.map(([a,b,c])=>[a,c,b])})).not.toBeNull()
   const rotate={...m,vertices:m.vertices.map(([x,y,z]):[number,number,number]=>[z,x,y])}
   expect(certifyConcavePrism(rotate)?.axis).toBe(0)
  }
 })
 it('uses the original concave perimeter; hides cap diagonals and orders overlapping wall faces far to near',()=>{
  const proof=certifyConcavePrism(u)!,before=JSON.stringify(u)
  const front=meshPrismView(u,proof,'front')!
  expect(front).toHaveLength(1)
  expect(front[0]!.split(' ')).toHaveLength(8)
  const side=meshPrismView(u,proof,'side')!
  expect(side).toHaveLength(2)
  // Viewer is on -X: inner wall x=3, y=1..4 is painted before outer x=0, y=0..4.
  const height=(polygon:string)=>{const y=polygon.split(' ').map(p=>Number(p.split(',')[1]));return Math.max(...y)-Math.min(...y)}
  expect(height(side[0]!)).toBeLessThan(height(side[1]!))
  const vertices=new Set(meshWireframe(u,'side').flatMap(p=>p.split(' ')))
  expect(side.flatMap(p=>p.split(' ')).every(p=>vertices.has(p))).toBe(true)
  expect(meshPrismView(u,proof,'top')).toHaveLength(3)
  for(const yaw of [-180,-135,-90,-45,0,25,45,90,135,180])for(const pitch of [-90,-45,0,45,90]){
   const rendered=meshPrismView(u,proof,'rotate',yaw,pitch)
   expect(rendered).not.toBeNull()
   expect(rendered!.length).toBeGreaterThan(0)
  }
  expect(meshPrismView(u,proof,'rotate',70,-35)).not.toEqual(meshPrismView(u,proof,'rotate'))
  expect(JSON.stringify(u)).toBe(before)
 })
 it('fails closed for missing/mixed/duplicate faces, mismatched layers, oblique walls, crossing or repeated rings',()=>{
  const missing={...l,triangles:l.triangles.slice(1)}
  const mixed=structuredClone(l);mixed.triangles[0]=[0,1,2]
  const unmatched=structuredClone(l);unmatched.vertices[6]![0]+=0.1
  const oblique=structuredClone(l);oblique.vertices.forEach(p=>p[0]+=p[1]*0.2)
  const crossing=structuredClone(l);for(const offset of [0,6]){const a=crossing.vertices[1+offset]!,b=crossing.vertices[3+offset]!;crossing.vertices[1+offset]=b;crossing.vertices[3+offset]=a}
  const repeated=structuredClone(l);for(const offset of [0,6])repeated.vertices[1+offset]=[...repeated.vertices[offset]!]
  const tiny=structuredClone(l);tiny.vertices.forEach(p=>p[2]*=1e-9)
  const unsafe=[missing,mixed,unmatched,oblique,crossing,repeated,tiny,{...l,triangles:[...l.triangles,l.triangles[0]!]}]
  for(const m of unsafe)expect(certifyConcavePrism(m)).toBeNull()
 })
 it('rejects invalid cap triangulation, and vertices not belonging to the same paired boundary',()=>{
  const bad=structuredClone(u);bad.triangles[0]=[0,6,1]
  expect(certifyConcavePrism(bad)).toBeNull()
  const other={...l,vertices:[...l.vertices,[0.5,0.5,0.5]] as LocalMesh['vertices']}
  expect(certifyConcavePrism(other)).toBeNull()
 })
})
