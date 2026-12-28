import {describe,expect,it} from 'vitest'
import {convexSection,convexSolid,voxelViews,voxelSurface,rotateVoxels} from '../features/learning/visual-solids'
describe('non-cube solids, oblique convex sections, orthographic voxels',()=>{
 it('computes tetrahedron oblique equilateral section exactly and leaves input unmodified',()=>{
  const plane={normal:[1,1,1] as [number,number,number],offset:.5}
  const before=JSON.stringify(plane),s=convexSection('tetrahedron',plane)!
  expect(s.vertices.length).toBe(3)
  expect(s.area).toBeCloseTo(Math.sqrt(3)/8,10)
  expect(s.perimeter).toBeCloseTo(3*Math.sqrt(.5),10)
  s.vertices.forEach(p=>expect(p.reduce((a,b)=>a+b)).toBeCloseTo(.5,10))
  expect(JSON.stringify(plane)).toBe(before)
  expect(convexSection('tetrahedron',{normal:[0,0,0],offset:0})).toBeNull()
  expect(convexSection('tetrahedron',{normal:[1,1,1],offset:0})).toBeNull()
 })
 it('supports prism, pyramid, octahedron with exact central/interior sections',()=>{
  expect(convexSolid('triangular-prism')?.faces.length).toBe(5)
  expect(convexSection('triangular-prism',{normal:[0,0,1],offset:.5})?.area).toBeCloseTo(.5,10)
  expect(convexSection('square-pyramid',{normal:[0,0,1],offset:.5})?.area).toBeCloseTo(1,10)
  const oct=convexSection('octahedron',{normal:[0,0,1],offset:0})!
  expect(oct.area).toBeCloseTo(2,10);expect(oct.perimeter).toBeCloseTo(4*Math.SQRT2,10)
 })
 it('deduplicates orthographic occupancy and internal surfaces; three-axis rotation is reversible',()=>{
  const c=[[0,0,0],[1,0,0],[0,1,0],[0,0,1]]
  const v=voxelViews(c)!
  expect(v).toEqual({front:[[0,0],[0,1],[1,0]],side:[[0,0],[0,1],[1,0]],top:[[0,0],[0,1],[1,0]],count:4,surfaceFaces:18})
  expect(voxelSurface(c)?.faces.length).toBe(18)
  for(const axis of ['x','y','z'] as const){let r=c;for(let i=0;i<4;i++)r=rotateVoxels(r,axis,1)!;expect(r.map(v=>v.map(n=>n||0))).toEqual(c)}
  expect(voxelViews([[0,0,0],[0,0,0]])).toBeNull()
 })
})