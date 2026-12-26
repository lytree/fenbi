import { it, expect, vi } from 'vitest'
import { mount,flushPromises } from '@vue/test-utils'
import LearningExam from '../components/learning/LearningExam'
import { startExam,exam,responseOf,closeExam } from '../features/exam/exam'
import { blankQuestion } from '../store'
vi.mock('../features/editor/paper-store',async original=>({...await original<typeof import('../features/editor/paper-store')>(),askConfirm:vi.fn(async()=>true)}))
const control = vi.hoisted(() => ({ fail: true }))
vi.mock('../features/exam/exam-draft',async original=>({...await original<typeof import('../features/exam/exam-draft')>(),saveDraft:vi.fn(async()=>{if (control.fail) throw Error('audit synthetic write failure')})}))
vi.mock('../features/learning/learning-session',async original=>({...await original<typeof import('../features/learning/learning-session')>(),restoreLearningDraft:vi.fn(async()=>false)}))
it('持久化失败须保留当前作答',async()=>{
 const q=blankQuestion('single');q._uid=1;q.id=1;q.serverGid='audit-q';q.stem='审计合成题';q.answer='A';q.score=2;q.options=[{key:'A',text:'甲'}]
 startExam([q],'audit',{preset:'paper_exam'});responseOf(q).text='A'
 const onExit=vi.fn();const wrapper=mount(LearningExam,{attachTo:document.body,props:{onExit,onSubmitted:vi.fn()}})
 await flushPromises();await wrapper.get('.le-exit').trigger('click');await flushPromises();
 expect(exam.draftError).toContain('audit synthetic write failure')
 expect(onExit).not.toHaveBeenCalled()
 expect(responseOf(q).text).toBe('A')
 control.fail = false
 await wrapper.get('.le-exit').trigger('click');await flushPromises()
 expect(exam.draftError).toBe('')
 expect(onExit).toHaveBeenCalledTimes(1)
 wrapper.unmount();closeExam(false)
})
