import {mount} from '@vue/test-utils'
import {expect,it,vi} from 'vitest'
import {reactive} from 'vue'
import {blankQuestion} from '../store'
import {newResponse,orderItems,judgeOne,isAnswered,userAnswerText} from '../features/exam/exam'
import OrderAnswerControl from '../components/exam/OrderAnswerControl'
const question=()=>{const q=blankQuestion('order');q._uid=1;q.answer='f2,f3,f1';q.score=2;q.responseJson={version:1,kind:'order',expectedCount:3,fragments:[{id:'f1',text:'Return'},{id:'f2',text:'Enter'},{id:'f3',text:'Borrow'}]};return q}
it('an empty staged order only changes after explicit add, remove, swap and clear',async()=>{
 const q=question(),response=reactive(newResponse(q)),save=vi.fn()
 const w=mount(OrderAnswerControl,{props:{question:q,response,onChange:save}})
 expect(w.get('.order-empty').text()).toContain('尚未');expect(w.findAll('.order-available-button')).toHaveLength(3);expect(save).not.toHaveBeenCalled();expect(isAnswered(q,response)).toBe(false);expect(judgeOne(q,response).earned).toBe(0)
 await w.findAll('.order-available-button')[0].trigger('click');expect(response.order).toEqual(['f1'])
 await w.findAll('.order-available-button')[0].trigger('click');expect(response.order).toEqual(['f1','f2'])
 await w.get('[aria-label="上移第 2 项"]').trigger('click');expect(response.order).toEqual(['f2','f1'])
 await w.get('[aria-label="移除第 2 项"]').trigger('click');expect(response.order).toEqual(['f2'])
 await w.findAll('.order-available-button')[1].trigger('click');await w.findAll('.order-available-button')[0].trigger('click')
 expect(response.order).toEqual(['f2','f3','f1']);expect(judgeOne(q,response).earned).toBe(2);expect(userAnswerText(q,response)).toBe('f2,f3,f1')
 const copy=reactive(JSON.parse(JSON.stringify(response)));w.unmount()
 const restored=mount(OrderAnswerControl,{props:{question:q,response:copy,onChange:save}})
 expect(restored.findAll('.order-answer-row')).toHaveLength(3);expect(restored.findAll('.order-available-button')).toHaveLength(0)
 await restored.get('.order-clear').trigger('click');expect(copy.order).toEqual([]);expect(isAnswered(q,copy)).toBe(false)
 restored.unmount()
})
it('no reliable authored bank uses only plain user text and never shows reference ids',async()=>{
 const q=question();q.responseJson={expectedCount:3,fragments:[{id:'f1',text:'Only one'}]};const r=reactive(newResponse(q));expect(orderItems(q)).toEqual([])
 const w=mount(OrderAnswerControl,{props:{question:q,response:r}});expect(w.find('.order-answer-control').exists()).toBe(false);expect(w.text()).not.toContain('f2');expect(w.text()).not.toContain('f3')
 await w.get('textarea').setValue('legacy,raw');expect(r.text).toEqual('legacy,raw');expect(r.order).toEqual([]);w.unmount()
 const frozen=mount(OrderAnswerControl,{props:{question:q,response:r,locked:true}});expect(frozen.get('textarea').element.value).toBe('legacy,raw');expect(frozen.get('textarea').attributes('disabled')).toBeDefined();frozen.unmount()
 q.responseJson={fragments:[{id:'f1',text:'A'},{id:'f1',text:'B'}]};expect(orderItems(q)).toEqual([])
 q.responseJson={fragments:['generated','ids']};expect(orderItems(q)).toEqual([])
})

it('undo restores the previous explicit operation only and never creates a separate answer field',async()=>{
 const q=question(),r=reactive(newResponse(q)),save=vi.fn(),w=mount(OrderAnswerControl,{props:{question:q,response:r,onChange:save}})
 expect(w.get('.order-undo').attributes('disabled')).toBeDefined()
 await w.findAll('.order-available-button')[0].trigger('click');expect(r.order).toEqual(['f1'])
 await w.get('.order-undo').trigger('click');expect(r.order).toEqual([]);expect(isAnswered(q,r)).toBe(false);expect(save).toHaveBeenCalledTimes(2)
 expect(w.get('.order-undo').attributes('disabled')).toBeDefined()
 await w.findAll('.order-available-button')[0].trigger('click');await w.findAll('.order-available-button')[0].trigger('click')
 await w.get('[aria-label="上移第 2 项"]').trigger('click');expect(r.order).toEqual(['f2','f1'])
 await w.get('.order-undo').trigger('click');expect(r.order).toEqual(['f1','f2']);expect(w.get('.order-undo').attributes('disabled')).toBeDefined()
 await w.get('[aria-label="移除第 2 项"]').trigger('click');expect(r.order).toEqual(['f1']);await w.get('.order-undo').trigger('click');expect(r.order).toEqual(['f1','f2'])
 await w.get('.order-clear').trigger('click');expect(r.order).toEqual([]);await w.get('.order-undo').trigger('click');expect(r.order).toEqual(['f1','f2'])
 expect(Object.keys(r).sort()).toEqual(Object.keys(newResponse(q)).sort());w.unmount()
})

it('undo preserves valid old raw text, invalidates external revision and never crosses question or locked state',async()=>{
 const q=question(),r=reactive(newResponse(q)),save=vi.fn();r.text='f2,f1';r.order=[]
 const w=mount(OrderAnswerControl,{props:{question:q,response:r,onChange:save}})
 await w.get('[aria-label="移除第 2 项"]').trigger('click');expect(r.order).toEqual(['f2']);expect(r.text).toBe('')
 await w.get('.order-undo').trigger('click');expect(r.order).toEqual([]);expect(r.text).toBe('f2,f1')
 await w.get('.order-clear').trigger('click');expect(w.get('.order-undo').attributes('disabled')).toBeUndefined()
 r.order=['f3'];r.text='';await w.vm.$nextTick();expect(w.get('.order-undo').attributes('disabled')).toBeDefined()
 await w.findAll('.order-available-button')[0].trigger('click');await w.setProps({locked:true});expect(w.find('.order-undo').exists()).toBe(false)
 await w.setProps({locked:false});expect(w.get('.order-undo').attributes('disabled')).toBeDefined()
 await w.get('.order-clear').trigger('click');const other=question();other._uid=2;const next=reactive(newResponse(other))
 await w.setProps({question:other,response:next});expect(w.get('.order-undo').attributes('disabled')).toBeDefined();expect(next.order).toEqual([])
 other.responseJson={kind:'order',fragments:[]};await w.setProps({question:{...other}});expect(w.find('.order-undo').exists()).toBe(false);w.unmount()
})