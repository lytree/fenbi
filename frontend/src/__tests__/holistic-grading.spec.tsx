import {beforeEach,describe,expect,it,vi} from 'vitest'
import {mount,flushPromises} from '@vue/test-utils'
const modal=vi.hoisted(()=>vi.fn())
vi.mock('../features/editor/grading-confirmation',()=>({confirmGradingAction:modal}))
const api=vi.hoisted(()=>({preview:vi.fn(),suggest:vi.fn(),confirm:vi.fn(),jobPreview:vi.fn(),job:vi.fn(),jobs:vi.fn()}))
vi.mock('../shared/api/server-api',()=>({
  loadServerSession:()=>({baseUrl:'http://isolated',identifier:'qa',accountId:'account-a',token:'qa-token'}),
  serverPreviewGrade:api.preview,learnerSuggestGrade:api.suggest,learnerConfirmGrade:api.confirm,
  serverPreviewAiJob:api.jobPreview,serverCreateAiJob:api.job,serverAiJobs:api.jobs,
}))
import { gradeSuggestion } from '../features/editor/grading-evidence'
import { gradeDispatchConfirmation } from '../features/editor/grading-dispatch'
import GradingEvidence from '../components/grading/GradingEvidence'
import LearningGrading from '../components/learning/LearningGrading'
import LearningGradingBatch from '../components/learning/LearningGradingBatch'
import type {LearningAnswer,LearningRecord} from '../features/learning/learning-model'
import {judgeOne,newResponse} from '../features/exam/exam'
import {blankQuestion,localIssues} from '../store'
import {reviewQuestion} from '../features/editor/import-review'
const suggestion={schemaVersion:3,kind:'holistic',advisoryOnly:true,reportMode:'standard',suggestedScore:16,fullScore:20,reason:'整体论证',overallEvaluation:'表达清晰',scoringBasis:['逻辑完整'],deductionReasons:['缺少实例'],improvementSuggestions:['举例'],model:'qa-model'}
const ans=(patch:Partial<LearningAnswer>={})=>({gid:'q1',no:1,position:0,type:'subjective',userAnswer:'合成文本',material:'虚构材料',full:20,earned:0,pendingReview:true,reviewStatus:'pending',rev:1,rubric:[],...patch} as LearningAnswer)
const preview={previewToken:'synthetic-preview',targetService:'http://127.0.0.1:9999',model:'qa-model',reportMode:'standard' as const,recordGid:'r1',questionGid:'q1',baseRev:1,expiresAt:Date.now()+60_000}
describe('整题判卷与逐次授权',()=>{
  beforeEach(()=>{
    vi.clearAllMocks()
    api.preview.mockResolvedValue(preview);api.suggest.mockResolvedValue({});api.confirm.mockResolvedValue({})
    api.jobs.mockResolvedValue([]);api.job.mockResolvedValue({total:2,skipped:0})
  })
  it('无资料、仅参考、仅量表、两者都有均进入待人工，旧 auto 不给分；客观题缺答案仍待补',()=>{
    for(const withAnswer of [false,true])for(const withRubric of [false,true]){
      const q=blankQuestion('subjective');q.stem='说明理由';q.score=20;q.answer=withAnswer?'参考':''
      q.gradingJson={mode:'auto',keywordHintsOnly:false,...(withRubric?{rubric:[{id:'ref',text:'要点',maxScore:20}]}:{})}
      const r=newResponse(q);r.text='作答'
      const result=judgeOne(q,r);expect(result.pending).toBe(false);expect(result.pendingReview).toBe(true);expect(result.earned).toBe(0)
      expect(localIssues(q).some(i=>i.field==='answer')).toBe(false)
      expect(reviewQuestion(q).issues.some(i=>i.code==='no-answer')).toBe(false)
      expect(judgeOne(q,newResponse(q)).pendingReview).toBe(false)
    }
    const q=blankQuestion('single');expect(judgeOne(q,newResponse(q)).pending).toBe(true)
  })
  it('整题16分不由逐点重算，三模式保留文字报告；拒绝越界及无授权标记',()=>{
    expect(gradeSuggestion(suggestion)?.score).toBe(16)
    expect(gradeSuggestion({...suggestion,dimensionScores:{old:1}})).toBeNull()
    expect(gradeSuggestion({...suggestion,suggestedScore:21})).toBeNull()
    expect(gradeSuggestion({...suggestion,advisoryOnly:false})).toBeNull()
    expect(gradeSuggestion({...suggestion,reportMode:'deep'})).toBeNull()
    expect(gradeSuggestion({...suggestion,reportMode:'simple'})?.score).toBe(16)
    const deep=gradeSuggestion({...suggestion,reportMode:'deep',sampleAnswer:'合成示范答案',evidenceReferences:['原文定位']})!
    const wrapper=mount(GradingEvidence,{props:{suggestion:deep,full:20}})
    expect(wrapper.text()).toContain('16 / 20');expect(wrapper.text()).toContain('示范答案（AI 生成，非官方答案）');expect(wrapper.text()).toContain('原文定位')
  })
  it('单题先预览，取消不外发；确认后仅发 token，AI 16 可人工改18且不传分项',async()=>{
    const confirm=modal.mockReturnValue(false)
    const w=mount(LearningGrading,{props:{answer:ans(),recordGid:'r1',onRefresh:vi.fn(async()=>{}),onRetry:vi.fn()}})
    const btn=()=>w.findAll('button').find(b=>b.text()==='批改本题')!
    await btn().trigger('click');await flushPromises()
    expect(api.preview).toHaveBeenCalledOnce();expect(api.suggest).not.toHaveBeenCalled()
    expect(confirm.mock.calls[0]![0]).toContain('qa-model')
    confirm.mockReturnValue(true);await btn().trigger('click');await flushPromises()
    expect(api.suggest).toHaveBeenCalledWith(expect.anything(),'r1','q1',1,expect.objectContaining({previewToken:'synthetic-preview'}))
    await w.setProps({answer:ans({aiSuggestion:suggestion,rev:2})})
    await w.findAll('button').find(b=>b.text()==='采用到评分草稿')!.trigger('click')
    expect((w.get('input[type=number]').element as HTMLInputElement).value).toBe('16')
    await w.get('input[type=number]').setValue('18')
    await w.findAll('button').find(b=>b.text()==='确认最终成绩')!.trigger('click');await flushPromises()
    expect(api.confirm).toHaveBeenCalledWith(expect.anything(),'r1','q1',{score:18,comment:'整体论证',baseRev:2})
    confirm.mockRestore()
  })
  it('批量预览包含每个题次档位并锁定版本，旧服务无 token 不允许外发',()=>{
    const items=[{recordGid:'r',questionGid:'q1',baseRev:1},{recordGid:'r',questionGid:'q2',baseRev:3}]
    const p={...preview,items:items.map((i,n)=>({...i,reportMode:n===0?'simple' as const:'deep' as const,includeMaterial:true}))}
    expect(gradeDispatchConfirmation(p,items,true,'',true)).toContain('深度')
    expect(()=>gradeDispatchConfirmation(p,[{...items[0]!,baseRev:2},items[1]!],true,'',true)).toThrow('版本')
    expect(()=>gradeDispatchConfirmation({...p,previewToken:''},items,true,'',true)).toThrow('外发预览')
  })
  it('整卷仅确认有效待评建议，跳过已确认、无建议；部分失败不自动重发',async()=>{
    const confirm=modal.mockReturnValue(true)
    const record={gid:'r1',status:'done',answers:[ans({aiSuggestion:suggestion}),ans({gid:'q2',no:2,rev:2,aiSuggestion:suggestion}),ans({gid:'q3',no:3}),ans({gid:'q4',no:4,reviewStatus:'confirmed',aiSuggestion:suggestion})]} as LearningRecord
    api.confirm.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('REVISION_CONFLICT'))
    const w=mount(LearningGradingBatch,{props:{record,onRefresh:vi.fn(async()=>{})}})
    await w.findAll('button').find(b=>b.text()==='批量确认有效建议')!.trigger('click');await flushPromises()
    expect(api.confirm).toHaveBeenCalledTimes(2)
    expect(api.confirm.mock.calls.map(x=>x[2])).toEqual(['q1','q2'])
    expect(w.text()).toContain('REVISION_CONFLICT');expect(w.text()).toContain('已确认 1 道')
    w.unmount();confirm.mockRestore()
  })
})
