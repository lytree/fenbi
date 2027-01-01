import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mount } from '@vue/test-utils'
import { reactive } from 'vue'
import { blankQuestion, localIssues } from '../store'
import MaterialEvidenceEditor from '../components/editor/MaterialEvidenceEditor'
import MaterialEvidenceReview from '../components/learning/MaterialEvidenceReview'
import { buildEvidence,evidenceStatus,materialDigest,evidenceRefs,evidenceV2,relocateEvidence,evidenceCounts,evidenceBlocksPublish } from '../shared/domain/materialEvidence'
import { gradingSpecOf } from '../shared/domain/spec'

describe('material evidence exact review',()=>{
  const source='第一段：原文。\n第二段：同一句。🙂\n第三段：同一句。'
  it('matches SHA-256 UTF-8 and rejects changed material or wrong identical occurrence',()=>{
    for(const s of ['', 'abc',source,'a'.repeat(128), '中文\r\n🙂']){
      expect(materialDigest(s)).toBe(createHash('sha256').update(s,'utf8').digest('hex'))
    }
    const start=source.lastIndexOf('同一句。')
    const anchor=buildEvidence(source,start,start+4)
    expect(evidenceStatus({materialEvidence:anchor},source).state).toBe('linked')
    expect(evidenceStatus({materialEvidence:anchor},'改'+source).state).toBe('stale')
    expect(buildEvidence(String.fromCharCode(0xd800)+'甲',1,2)).toBeNull()
    expect(buildEvidence(source,source.indexOf('🙂')+1,source.length)).toBeNull()
    expect(evidenceStatus({materialEvidence:{version:1,state:'pending'}},source).state).toBe('pending')
  })
  it('author selection persists without disturbing existing grading; stale removal blocks only until explicit release',async()=>{
    const q=reactive(blankQuestion('subjective')); q.material='甲\r\n乙\r\n甲';q.stem='题';q.score=5
    q.gradingSpec={mode:'manual',unknown:'keep'}
    const wrapper=mount(MaterialEvidenceEditor,{props:{question:q}})
    await wrapper.get('button').trigger('click')
    const textarea=wrapper.get('textarea').element as HTMLTextAreaElement
    textarea.setSelectionRange(4,5)
    await wrapper.findAll('button').find(b=>b.text()==='保存选中依据')!.trigger('click')
    expect(gradingSpecOf(q)).toMatchObject({mode:'manual',unknown:'keep',materialEvidence:{version:2,refs:[{state:'linked',quote:'甲',start:6,end:7}]}})
    q.material='改'+q.material
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('失效')
    expect(localIssues(q).some(i=>i.level==='error'&&i.message.includes('材料依据'))).toBe(true)
    await wrapper.findAll('button').find(b=>b.text().includes('解除此处依据'))!.trigger('click')
    expect(gradingSpecOf(q)).toMatchObject({materialEvidence:{version:2,refs:[{state:'pending'}]}})
    wrapper.unmount()
  })
  it('only matching immutable snapshot can expose and locate the precise section',async()=>{
    const start=source.lastIndexOf('同一句。'), grading={materialEvidence:buildEvidence(source,start,start+4)}
    const wrapper=mount(MaterialEvidenceReview,{props:{material:source,grading,snapshot:false}})
    expect(wrapper.find('button').exists()).toBe(false)
    await wrapper.setProps({snapshot:true})
    expect(wrapper.get('mark').text()).toBe('同一句。')
    const dialog=wrapper.get('dialog').element as HTMLDialogElement
    const open=vi.fn();dialog.showModal=open
    await wrapper.get('button').trigger('click')
    expect(open).toHaveBeenCalledOnce()
    await wrapper.setProps({material:source+'变'})
    expect(wrapper.find('button').exists()).toBe(false)
    wrapper.unmount()
  })
  it('relocates only unique unchanged refs, preserving per-reference pending identity',()=>{
    const material='甲段唯一。\n乙段唯一。\n丙段唯一。'
    function ref(id:string,quote:string){const a=buildEvidence(material,material.indexOf(quote),material.indexOf(quote)+quote.length)!;if(a.state!=='linked')throw Error();const {version,...anchor}=a;return {id,...anchor}}
    const grading={materialEvidence:evidenceV2([ref('a','甲段唯一。'),ref('b','乙段唯一。'),ref('c','丙段唯一。')])}
    const newMaterial='前导段。\n'+material.replace('甲段唯一。','甲段改写。')+'\n丙段唯一。'
    const next=relocateEvidence(grading,material,newMaterial)!
    expect(next.refs.map(r=>[r.id,r.state])).toEqual([['a','stale'],['b','linked'],['c','stale']])
    expect(evidenceBlocksPublish({materialEvidence:next},newMaterial)).toBe(true)
    const released=evidenceV2(next.refs.map(r=>r.state==='stale'?{id:r.id,state:'pending'}:r))
    expect(evidenceCounts({materialEvidence:released},newMaterial)).toEqual({linked:1,stale:0,pending:2})
    expect(evidenceBlocksPublish({materialEvidence:released},newMaterial)).toBe(false)
    const deleted=relocateEvidence(grading,material,material.replace('乙段唯一。',''))!
    expect(deleted.refs.map(r=>r.state)).toEqual(['linked','stale','linked'])
  })})
