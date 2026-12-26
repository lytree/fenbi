import {describe,expect,it} from 'vitest'
import {orthogonalSection,validateAssembly} from '../features/learning/visual-orthogonal'
describe('G5 bounded orthogonal sections and assembly',()=>{
 it('computes exact unit tile area/perimeter without double-counting interior edges',()=>{
  const cells=[[0,0,0],[1,0,0],[0,1,0],[0,0,1]]
  expect(orthogonalSection(cells,'z',.5)).toEqual({tiles:[[0,0],[1,0],[0,1]],area:3,perimeter:8})
  expect(orthogonalSection(cells,'z',1.5)).toEqual({tiles:[[0,0]],area:1,perimeter:4})
  expect(orthogonalSection(cells,'z',1)).toBeNull()
  expect(orthogonalSection([[0,0,0],[0,0,0]],'z',.5)).toBeNull()
 })
 it('validates exact authored placement and rejects holes, overlaps, disconnected or malformed pieces',()=>{
  const t=[[0,0,0],[1,0,0],[0,1,0]],a={id:'A',cells:[[0,0,0],[1,0,0]],quarterTurns:0,offset:[0,0,0]},b={id:'B',cells:[[0,0,0]],quarterTurns:0,offset:[0,1,0]}
  expect(validateAssembly(t,[a,b]).valid).toBe(true)
  expect(validateAssembly(t,[{...a,quarterTurns:1},{...b,offset:[1,0,0]}]).valid).toBe(true)
  expect(validateAssembly(t,[a,{...b,offset:[0,0,0]}]).code).toBe('OVERLAP')
  expect(validateAssembly(t,[a]).code).toBe('DOES_NOT_MATCH')
  expect(validateAssembly(t,[{...a,cells:[[0,0,0],[3,0,0]]},b]).code).toBe('PIECE')
  expect(validateAssembly(t,[{...a,script:'javascript'},b]).code).toBe('FIELDS')
 })
})