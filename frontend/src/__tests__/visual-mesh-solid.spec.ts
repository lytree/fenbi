import {describe,expect,it} from 'vitest'
import type {LocalMesh} from '../features/learning/visual-local-mesh'
import {certifyConvexMesh} from '../features/learning/visual-mesh-solid'
import {meshSolidView,meshWireframe} from '../features/learning/visual-mesh-review'

const box:LocalMesh={
 vertices:[[0,0,0],[2,0,0],[2,3,0],[0,3,0],[0,0,4],[2,0,4],[2,3,4],[0,3,4]],
 triangles:[[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]
}
const tetra:LocalMesh={vertices:[[0,0,0],[2,0,0],[0,1,0],[0,0,1]],triangles:[[0,2,1],[0,1,3],[1,2,3],[2,0,3]]}
const reverse=(m:LocalMesh):LocalMesh=>({...m,triangles:m.triangles.map(([a,b,c])=>[a,c,b])})
describe('bounded convincing convex mesh proof',()=>{
 it('certifies a tetrahedron and triangulated rectangular box; groups six planar faces and accepts consistently reversed winding',()=>{
  expect(certifyConvexMesh(tetra)?.faces).toHaveLength(4)
  const proof=certifyConvexMesh(box)!
  expect(proof.faces).toHaveLength(6)
  expect(proof.faces.map(f=>f.boundary.length)).toEqual([4,4,4,4,4,4])
  expect(certifyConvexMesh(reverse(box))?.faces).toHaveLength(6)
 })
 it('only renders visible support polygons, removes fan diagonals and back faces, preserves same scale and source bytes',()=>{
  const before=JSON.stringify(box),proof=certifyConvexMesh(box)!
  expect(meshWireframe(box,'front')).toHaveLength(12)
  for(const view of ['front','top','side'] as const){
   const [face]=meshSolidView(box,proof,view)
   expect(meshSolidView(box,proof,view)).toHaveLength(1)
   expect(face!.split(' ')).toHaveLength(4)
   expect(meshSolidView(box,proof,view,177,-87)).toEqual([face])
   const all=new Set(meshWireframe(box,view).flatMap(p=>p.split(' ')))
   expect(face!.split(' ').every(p=>all.has(p))).toBe(true)
  }
  expect(meshSolidView(box,proof,'rotate')).toHaveLength(3)
  expect(meshSolidView(box,proof,'rotate',180,0)).toHaveLength(1)
  expect(meshSolidView(box,proof,'rotate',70,-35)).not.toEqual(meshSolidView(box,proof,'rotate'))
  expect(JSON.stringify(box)).toBe(before)
 })
 it('fails closed on open, concave, folded/self crossing, duplicated, disconnected and mixed winding meshes',()=>{
  const concave=structuredClone(box);concave.vertices[6]=[1,1.5,2]
  const crossing=structuredClone(box);[crossing.vertices[4],crossing.vertices[6]]=[crossing.vertices[6]!,crossing.vertices[4]!]
  const mixed=structuredClone(box);mixed.triangles[0]=[0,1,2]
  const extra:LocalMesh={vertices:[...box.vertices,...tetra.vertices.map(([x,y,z]):[number,number,number]=>[x+6,y,z])],triangles:[...box.triangles,...tetra.triangles.map(([a,b,c]):[number,number,number]=>[a+8,b+8,c+8])]}
  for(const candidate of [
   {...box,triangles:box.triangles.slice(1)},concave,crossing,mixed,extra,
   {...box,triangles:[...box.triangles,box.triangles[0]!]},
   {...box,vertices:[...box.vertices,[1,1,1]]},
   {...box,vertices:[...box.vertices,box.vertices[0]!]},
  ] as LocalMesh[])expect(certifyConvexMesh(candidate)).toBeNull()
 })
 it('does not infer solids for planar, near-degenerate, out-of-bounds or over-budget candidates',()=>{
  const flat=structuredClone(box);flat.vertices.forEach(p=>p[2]=0)
  const thin=structuredClone(box);thin.vertices.forEach(p=>p[2]*=1e-9)
  const uncertain=structuredClone(box);uncertain.vertices[6]![2]+=1e-8
  const invalid=structuredClone(box);invalid.triangles[0]=[0,2,99]
  for(const candidate of [flat,thin,uncertain,invalid,{...box,vertices:Array.from({length:513},()=>[0,0,0])} as LocalMesh])
   expect(certifyConvexMesh(candidate)).toBeNull()
 })
})
