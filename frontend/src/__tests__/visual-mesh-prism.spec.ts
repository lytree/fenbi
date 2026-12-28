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
describe('proof of simple closed concave straight prisms',()=>{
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
 it('certifies diagonal-edged concave caps including a minimal dart and sheared L/U rings without reconstructing coordinates',()=>{
  const dart=prism([[0,0],[3,0],[1,1],[0,3]],[[0,1,2],[0,2,3]])
  // Shear both planar axes. Some non-adjacent segment boxes overlap although
  // the segments are far apart; a bounding-box-only test would reject these.
  const shear=(m:LocalMesh):LocalMesh=>({...m,vertices:m.vertices.map(([x,y,z])=>[x+y*.75,y+x*.5,z])})
  for(const m of [dart,shear(l),shear(u)]){
   const before=JSON.stringify(m),n=m.vertices.length/2
   expect(certifyConvexMesh(m)).toBeNull()
   const proof=certifyConcavePrism(m)!
   expect(proof.kind).toBe('nonorthogonal-prism')
   expect(proof.sides).toHaveLength(n)
   expect(proof.caps.map(f=>f.boundary.length)).toEqual([n,n])
   expect(certifyConcavePrism({...m,triangles:m.triangles.map(([a,b,c])=>[a,c,b])})?.kind).toBe('nonorthogonal-prism')
   expect(certifyConcavePrism({...m,vertices:m.vertices.map(([x,y,z])=>[y,z,x])})?.axis).toBe(1)
   const front=meshPrismView(m,proof,'front')!
   expect(front).toHaveLength(1);expect(front[0]!.split(' ')).toHaveLength(n)
   expect(new Set(front[0]!.split(' ')).size).toBe(n)
   for(const view of ['front','side','top','rotate'] as const){
    const opaque=meshPrismView(m,proof,view,70,-35)!
    expect(opaque.length).toBeGreaterThan(0);expect(opaque.length).toBeLessThan(m.triangles.length)
    const originals=new Set(meshWireframe(m,view,70,-35).flatMap(p=>p.split(' ')))
    expect(opaque.flatMap(p=>p.split(' ')).every(p=>originals.has(p))).toBe(true)
   }
   expect(JSON.stringify(m)).toBe(before)
  }
 })
 it('rejects holes, near touching nonadjacent edges, shifted layers and uncertain geometry',()=>{
  // Gap at upper tip is outside the filled solid; all cap triangles still have positive area.
  const cap:T[]=[[0,1,4],[1,2,3],[1,3,4],[0,4,5],[0,5,7],[5,6,7]]
  const touching=prism([[0,0],[4,0],[4,4],[1,3.5],[3,1],[1,1],[1,4],[0,4]],cap)
  const near=prism([[0,0],[4,0],[4,4],[1.00000001,3.5],[3,1],[1,1],[1,4],[0,4]],cap)
  const ample=prism([[0,0],[4,0],[4,4],[1.1,3.5],[3,1],[1,1],[1,4],[0,4]],cap)
  expect(certifyConcavePrism(ample)?.kind).toBe('nonorthogonal-prism')
  expect(certifyConcavePrism(touching)).toBeNull();expect(certifyConcavePrism(near)).toBeNull()
  // A closed square annulus extrusion: valid closed manifold, but genus one and
  // two boundary loops, not this proof's one simple polygon.
  const ring:P[]=[[0,0],[4,0],[4,4],[0,4],[1,1],[3,1],[3,3],[1,3]]
  const n=ring.length,vertices=([0,2].flatMap(z=>ring.map(([x,y]):[number,number,number]=>[x,y,z])))
  const annulus:T[]=[]
  for(let i=0;i<4;i++){
   const j=(i+1)%4,A=i+4,B=j+4
   const ts:T[]=[[i,j,B],[i,B,A]]
   annulus.push(...ts.map(([a,b,c]):T=>[a,c,b]),...ts.map(([a,b,c]):T=>[a+n,b+n,c+n]))
   annulus.push([i,j,j+n],[i,j+n,i+n],[B,A,A+n],[B,A+n,B+n])
  }
  expect(certifyConcavePrism({vertices,triangles:annulus})).toBeNull()
  const shifted=structuredClone(ample);shifted.vertices.slice(n).forEach(p=>p[0]+=1)
  expect(certifyConcavePrism(shifted)).toBeNull()
 })
 it('fails closed for missing/mixed/duplicate faces, mismatched layers, oblique walls, crossing or repeated rings',()=>{
  const missing={...l,triangles:l.triangles.slice(1)}
  const mixed=structuredClone(l);mixed.triangles[0]=[0,1,2]
  const unmatched=structuredClone(l);unmatched.vertices[6]![0]+=0.1
  const oblique=structuredClone(l);oblique.vertices.slice(6).forEach(p=>p[0]+=0.5)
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
