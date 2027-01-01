import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {mount,flushPromises} from '@vue/test-utils'
import * as server from '../shared/api/server-api'
import MathTimedWorkspace from '../components/learning/MathTimedWorkspace'
const session={baseUrl:'https://qa.invalid',accountId:'qa',identifier:'qa',token:'qa-fake',expiresAt:0}
beforeEach(()=>{vi.spyOn(server,'loadServerSession').mockReturnValue(session)})
afterEach(()=>vi.restoreAllMocks())
it('renders a real formula editor and only confirmed math text is submitted; late exact receipt is reconciled',async()=>{
 const remote={recordGid:'r',paperGid:'p',startedAt:1000,deadlineAt:61000,submittedAt:0,revision:1,serverNow:1000,canReceive:true,questions:[{questionGid:'q',position:0,stem:'计算 $x^2$',material:'题面',type:'subjective',full:10,text:'',revision:0,receivedAt:0,pages:null,result:null as unknown}]}
 const requests:string[]=[];let lost=true
 vi.spyOn(server,'request').mockImplementation(async(_,path,init)=>{
  requests.push(path)
  if(path.endsWith('math-receipt-capabilities'))return {enabled:true,schemaVersion:1,scope:'math-timed-v1',serverAuthority:true,privatePages:true}
  if(path.endsWith('/catalog'))return {papers:[{gid:'p',name:'合成数学',contentRev:1,durationMin:1}],attempts:[]}
  if(path.endsWith('/answers/q')){const body=JSON.parse(String(init?.body));expect(body.baseRev).toBe(0);expect(body.text).toContain('$x^2$');remote.questions[0]!.text=body.text;remote.questions[0]!.revision=1;remote.questions[0]!.receivedAt=2000;if(lost){lost=false;throw Error('lost receipt')}return {revision:1,receivedAt:2000}}
  if(path.endsWith('/submit')){remote.submittedAt=61000;remote.canReceive=false;remote.questions[0]!.result={earned:0,pendingReview:1,correct:0,pending:0,answer:'reference',analysis:'analysis'}}
  return structuredClone(remote)
 })
 const w=mount(MathTimedWorkspace,{props:{onBack:()=>{}}});await flushPromises()
 const button=(s:string)=>w.findAll('button').find(b=>b.text()===s)!
 await button('开始限时作答').trigger('click');await flushPromises()
 await w.get('textarea').setValue('文字推导 ')
 await button('平方').trigger('click');await flushPromises()
 expect(w.get('textarea').element.value).toContain('$x^2$')
 expect(w.find('.math-formula-preview .katex').exists()).toBe(true)
 expect(button('交卷冻结').attributes('disabled')).toBeDefined()
 await button('发送正式答案').trigger('click');await flushPromises()
 expect(w.text()).toContain('lost receipt')
 await button('核对中心状态').trigger('click');await flushPromises()
 expect(w.text()).toContain('已核对精确文字收件')
 await button('交卷冻结').trigger('click');await flushPromises()
 expect(w.text()).toContain('待人工评分');expect(w.get('textarea').attributes('disabled')).toBeDefined()
 expect(requests.filter(r=>r.endsWith('/answers/q'))).toHaveLength(1)
 w.unmount()
})
it('never opens a disabled server capability or fallback path',async()=>{
 const calls=vi.spyOn(server,'request').mockResolvedValue({enabled:false})
 const w=mount(MathTimedWorkspace,{props:{onBack:()=>{}}});await flushPromises()
 expect(w.text()).toContain('未开放')
 expect(w.text()).not.toContain('开始限时作答')
 expect(calls).toHaveBeenCalledTimes(1);w.unmount()
})
