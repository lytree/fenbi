import {beforeEach,describe,expect,it,vi} from 'vitest'
import {exam,responseOf} from '../features/exam/exam'
import {blankQuestion} from '../store'
import {startLearningExam,submitLearningExam,learningSubmit} from '../features/learning/learning-session'
import type {ExamDraft} from '../features/exam/exam-draft'
const {save,freeze,send,clear,stop}=vi.hoisted(()=>({
  save:vi.fn(),freeze:vi.fn(),send:vi.fn(),clear:vi.fn(),stop:vi.fn()
}))
vi.mock('../features/exam/exam',async original=>({...await original<typeof import('../features/exam/exam')>(),persistExamDraft:save}))
vi.mock('../features/exam/exam-draft',async original=>({...await original<typeof import('../features/exam/exam-draft')>(),deleteDraft:clear}))
vi.mock('../features/learning/pace-learning',async original=>({...await original<typeof import('../features/learning/pace-learning')>(),paceRuntime:{enabled:true},transitionPace:stop,freezePaceSubmission:freeze,paceParentConfirmed:vi.fn(async()=>true)}))
vi.mock('../features/learning/learning-api',async original=>({...await original<typeof import('../features/learning/learning-api')>(),learningApi:{submit:send}}))
describe('60A A07/A11: immutable cutoff and authoritative grade receipt',()=>{
  beforeEach(()=>{
    vi.clearAllMocks()
    localStorage.clear()
    save.mockResolvedValue(true);freeze.mockResolvedValue({gid:'frozen'});send.mockResolvedValue({recordGid:'web-qa',rev:1,replayed:false})
    clear.mockResolvedValue(undefined)
    const q={...blankQuestion('single'),_uid:1,id:1,serverGid:'question-qa',answer:'A',options:[{key:'A',text:'a'},{key:'B',text:'b'}]}
    startLearningExam([q],'synthetic',{paperGid:'paper-qa',sheetKey:'sheet-qa',sessionId:'web:qa',preset:'paper_exam',overrides:{timingEnabled:true,durationMin:1}})
    responseOf(exam.questions[0]).text='A'
    exam.activeStartedAt=Date.now()-71000
  })
  it('freezes answer, marks, timestamp and duration on first attempt before network; retry uses same draft',async()=>{
    save.mockResolvedValueOnce(false)
    expect(await submitLearningExam([1])).toBe('')
    expect(learningSubmit.frozen).toBe(true)
    expect(stop).toHaveBeenCalledWith(null)
    expect(freeze).not.toHaveBeenCalled()
    const first=JSON.parse(JSON.stringify(save.mock.calls[0][0])) as ExamDraft
    expect(first.submissionFrozen).toBe(true)
    expect(first.elapsedSec).toBe(60)
    // Delaying retry must not accrue extra time or replace marks.
    exam.activeStartedAt-=50000
    responseOf(exam.questions[0]).text='B'
    expect(await submitLearningExam([])).toBe('web-qa')
    expect(save.mock.calls[1][0]).toEqual(first)
    expect(send.mock.calls[0][0].record.durationSec).toBe(60)
    expect(send.mock.calls[0][0].answers[0].userAnswer).toBe('A')
    expect(JSON.parse(send.mock.calls[0][0].record.markedJson).uids).toEqual([1])
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('confirmed grade is returned even when cleanup fails; no grade reupload',async()=>{
    clear.mockRejectedValueOnce(new Error('503'))
    expect(await submitLearningExam()).toBe('web-qa')
    expect(learningSubmit.saved).toBe(true)
    expect(learningSubmit.error).toBe('')
    expect(await submitLearningExam()).toBe('web-qa')
    expect(send).toHaveBeenCalledTimes(1)
  })
})
