import {describe,it,expect} from 'vitest'
import {isEnhancedLearningPackage,transferDetail} from '../features/learning/learning-transfer-ui'
describe('M7 portable backup UI warnings',()=>{
 it('recognizes enhanced package without treating old as enhanced',()=>{
  expect(isEnhancedLearningPackage('{"format":"qbank-learning-v1","items":[]}')).toBe(false)
  expect(isEnhancedLearningPackage('{"format":"qbank-learning-v1","items":[],"study":{"schemaVersion":1,"items":[]}}')).toBe(true)
  expect(()=>isEnhancedLearningPackage('{"format":"attempt-package"}')).toThrow()
 })
 it('shows conflicts/pending/unverified history without implying successful full restore',()=>{
  const s=transferDetail({added:2,skipped:1,committed:false,conflicts:[{entity:'record',gid:'qa-record',code:'TARGET_RECORD_CONFLICT'}],pending:[{entity:'pace_result',gid:'qa-result',code:'PARENT_RECORD_CONFLICT'}],unverifiedHistorical:1})
  expect(s).toContain('待处理 1 项，冲突 1 项');expect(s).toContain('不覆盖');expect(s).toContain('未验证来源');expect(s).toContain('父记录冲突')
 })
})
