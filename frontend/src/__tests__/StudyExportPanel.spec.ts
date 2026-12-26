import {describe,it,expect} from 'vitest'
import {makeStudyExportRequest} from '../features/learning/study-export-client'
const row={recordGid:'web-synthetic',recordRev:2,position:0,questionGid:'q',contentRev:1,snapshotFingerprint:'a'.repeat(64)}
describe('M6 permitted selection DTO',()=>{
 it('preserves ordered occurrence and explicit fallback, strips arbitrary fields',()=>{
  const result=makeStudyExportRequest('redo-paper',[{...row,position:2,useCurrentIfMissing:true,answer:'SECRET',path:'C:/private'} as any,row])
  expect(result.refs.map(x=>x.position)).toEqual([2,0])
  expect(result.refs[0].useCurrentIfMissing).toBe(true);expect(result.refs[1].useCurrentIfMissing).toBe(false)
  expect(JSON.stringify(result)).not.toContain('SECRET');expect(JSON.stringify(result)).not.toContain('private');expect(result.options.includePersonalNotes).toBe(false)
 })
 it('rejects duplicate occurrence and invalid revision or fingerprint',()=>{
  expect(()=>makeStudyExportRequest('redo-paper',[row,row])).toThrow('重复')
  expect(()=>makeStudyExportRequest('review-book',[{...row,recordRev:0}])).toThrow('版本')
  expect(()=>makeStudyExportRequest('review-book',[{...row,snapshotFingerprint:''}])).toThrow('版本')
 })
})
