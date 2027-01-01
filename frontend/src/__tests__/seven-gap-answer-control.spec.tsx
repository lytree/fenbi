import {mount} from '@vue/test-utils'
import {expect,it,vi} from 'vitest'
import {reactive} from 'vue'
import {blankQuestion} from '../store'
import {exam,startExam,responseOf,gapScratchFor,updateGapScratch,draftSnapshot,restoreGapScratch,isAnswered,judgeOne,userAnswerText,matchItems} from '../features/exam/exam'
import {sevenGapProjection,validGapScratch} from '../features/exam/seven-gaps'
import SevenGapAnswerControl from '../components/exam/SevenGapAnswerControl'
const question=()=>{const q=blankQuestion('match');q._uid=10;q.id=10;q.serverGid='synthetic-b10';q.stem='Read the five gaps';q.material='One [1]\nTwo [2]\nThree [3]\nFour [4]\nFive [5]';q.score=2;q.answer='g1=r3;g2=r4;g3=r2;g4=r5;g5=r1';q.responseJson={version:1,kind:'match',expectedCount:5,lefts:Array.from({length:5},(_,i)=>({id:'g'+(i+1),text:'Gap '+(i+1)})),rights:Array.from({length:7},(_,i)=>({id:'r'+(i+1),text:'Option '+(i+1)}))};return q}
it('current paragraph/full, per-gap exclusions, claimed destinations and explicit release',async()=>{
 const q=question();startExam([q],'gaps',{preset:'paper_exam'});const response=responseOf(q),draft=reactive({scratch:gapScratchFor(q)!}),answer=vi.fn()
 const w=mount(SevenGapAnswerControl,{props:{question:q,response,scratch:draft.scratch,onScratch:v=>{updateGapScratch(q,v);draft.scratch=v;void w.setProps({scratch:v})},onAnswer:answer}})
 expect(w.get('.gap-reading').text()).toBe('One [1]');await w.get('[aria-label="排除 r7"]').trigger('click');expect(answer).not.toHaveBeenCalled();expect(isAnswered(q,response)).toBe(false);expect(w.get('[aria-label="选择 r7"]').attributes('disabled')).toBeDefined()
 await w.findAll('.gap-nav button')[1].trigger('click');expect(w.get('.gap-reading').text()).toBe('Two [2]');expect(w.get('[aria-label="选择 r7"]').attributes('disabled')).toBeUndefined()
 await w.get('[aria-label="选择 r3"]').trigger('click');expect(response.pairs).toEqual({g2:'r3'})
 await w.findAll('.gap-nav button')[0].trigger('click');expect(w.text()).toContain('已用于 第 2 空');expect(w.find('[aria-label="恢复 r7"]').exists()).toBe(true);expect(w.find('[aria-label="选择 r3"]').exists()).toBe(false)
 await w.get('[aria-label="解除 第 2 空 的 r3"]').trigger('click');expect(response.pairs).toEqual({});await w.get('[aria-label="选择 r3"]').trigger('click');expect(response.pairs).toEqual({g1:'r3'});await w.findAll('.gap-reading-modes button')[1].trigger('click');expect(w.get('.gap-reading').text()).toContain('Five [5]')
 const snapshot=draftSnapshot();expect(snapshot.gapDrafts?.['synthetic-b10']?.excluded.g1).toEqual(['r7']);expect(JSON.stringify(snapshot.answers)).not.toContain('excluded');expect(userAnswerText(q,response)).toBe('g1=r3');expect(judgeOne(q,response).earned).toBeLessThan(2)
 exam.gapDrafts={};restoreGapScratch(snapshot);expect(gapScratchFor(q)?.excluded.g1).toEqual(['r7']);const changed={...q,material:q.material+' altered'};expect(gapScratchFor(changed)?.excluded.g1).toBeUndefined()
 startExam([q],'redo',{preset:'paper_exam'});expect(gapScratchFor(q)?.excluded.g1).toBeUndefined();w.unmount()
})
it('no guessed materials or reference options for untrusted legacy cards',()=>{
 const q=question();const projection=sevenGapProjection(q)!;expect(validGapScratch(projection,{fingerprint:'different',gap:'g2',excluded:{g1:['r1']}}).gap).toBe('g1')
 q.material='Not enough markers [1] [2]';expect(sevenGapProjection(q)).toBeNull();q.responseJson={kind:'match'};expect(matchItems(q)).toEqual({lefts:[],rights:[]})
})
