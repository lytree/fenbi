import {describe,it,expect,vi} from 'vitest'
import {mount} from '@vue/test-utils'
import {defineComponent,h} from 'vue'
import vectors from '../../../tools/contracts/study-contrast-vectors.json'
import {assertSignedGroup,type SignedGroup} from '../features/learning/contrast-study'
import {makeStudyFoldRequest,supportsStudyExports} from '../features/learning/study-export-client'
import FoldStudySelection from '../components/learning/FoldStudySelection'
vi.mock('../components/learning/StudyExportPanel',()=>({default:defineComponent({props:['foldRefs'],setup(p){return()=>h('pre',{'data-fold-export':''},JSON.stringify(p.foldRefs))}})}))
const groups=()=>{
 const a=assertSignedGroup(vectors.catalog.groups[0]),b=JSON.parse(JSON.stringify(a)) as SignedGroup
 b.group.groupGid='9e6fe23e-c891-4599-88ff-02bf757c9ef9';b.group.path=['测试组二'];b.group.contentHash='d'.repeat(64)
 return [a,b]
}
const fixture=(g:SignedGroup,id='word-a')=>({source:g.group.source,groupGid:g.group.groupGid,contentRev:g.group.contentRev,contentHash:g.group.contentHash,wordId:id})
describe('M6 word-group fold selection',()=>{
 it('only permits exact ordered current-version references and strips arbitrary/private fields',()=>{
  const [a,b]=groups(),first=fixture(a),second=fixture(b)
  expect(makeStudyFoldRequest([{...second,meaning:'PRIVATE',useCurrentIfMissing:true} as any,first])).toEqual({template:'fold-memorization',templateVersion:'study-fold-v1',refs:[second,first],options:{includePersonalNotes:false}})
  expect(()=>makeStudyFoldRequest([first,{...first,contentRev:4}])).toThrow('重复')
  expect(()=>makeStudyFoldRequest([{...first,contentHash:''}])).toThrow('版本')
  expect(()=>makeStudyFoldRequest([])).toThrow()
  expect(supportsStudyExports({studyFeatures:{studyExports:true}})).toBe(true)
  expect(supportsStudyExports({studyFeatures:{studyExports:'true'}})).toBe(false)
 })
 it('real Vue picks across groups, reorders, and opens fixed fold panel with literal selected refs',async()=>{
  const [a,b]=groups(),w=mount(FoldStudySelection,{props:{enabled:true,groups:[a,b],initialGroup:a.group.groupGid}})
  await w.get('[data-fold-word="word-a"]').setValue(true)
  await w.get('select').setValue(b.group.groupGid)
  await w.get('[data-fold-word="word-b"]').setValue(true)
  await w.get('[data-fold-selected="word-b"] button').trigger('click')
  await w.findAll('button').find(x=>x.text()==='预检与导出')!.trigger('click')
  expect(JSON.parse(w.get('[data-fold-export]').text())).toEqual([fixture(b,'word-b'),fixture(a)])
  w.unmount()
 })
 it('hidden gate and version drift block export instead of auto substituting',async()=>{
  const [a,b]=groups(),w=mount(FoldStudySelection,{props:{enabled:false,groups:[a,b]}})
  expect(w.find('select').exists()).toBe(false)
  await w.setProps({enabled:true})
  await w.get('[data-fold-word="word-a"]').setValue(true)
  const changed=JSON.parse(JSON.stringify(a)) as SignedGroup;changed.group.contentRev++
  await w.setProps({groups:[changed,b]})
  expect(w.get('[role="alert"]').text()).toContain('不会替换')
  expect(w.findAll('button').find(x=>x.text()==='预检与导出')!.attributes('disabled')).toBeDefined()
  w.unmount()
 })
})
