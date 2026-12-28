import {describe,expect,it,vi} from 'vitest'
import {mount,flushPromises} from '@vue/test-utils'
const api=vi.hoisted(()=>({
  session:{baseUrl:'http://127.0.0.1:9999',identifier:'qa',accountId:'test-owner',token:'synthetic',expiresAt:9999999999999},
  request:vi.fn(),libraries:vi.fn(),
}))
vi.mock('../shared/api/server-api',()=>({loadServerSession:()=>api.session,request:api.request,serverLibraries:api.libraries}))
vi.mock('../features/learning/study-recovery',()=>({recoveryWitness:()=>null,assertStudyRecovery:vi.fn()}))
import {initWebState} from '../shared/api/web-state'
import LearningGradeSettings from '../components/learning/LearningGradeSettings'
describe('学习账户的四级报告模式配置',()=>{
  it('写入真实 learn: 前缀，题库/科目独立，临时模式不污染账户键',async()=>{
    api.request.mockImplementation(async (_session,path,init)=>{
      if(path==='/v1/web-state'&&!init)return []
      if(path==='/v1/web-state')return {rev:1}
      throw new Error('unexpected request: '+path)
    })
    api.libraries.mockResolvedValue([{gid:'lib-1',name:'合成题库'}])
    await initWebState(api.session,false)
    const w=mount(LearningGradeSettings,{props:{subjects:['申论','申论','行测']}})
    await w.get('button').trigger('click');await flushPromises()
    const scope=w.get('[aria-label=报告默认范围]'),mode=w.get('[aria-label=默认报告模式]')
    const save=()=>w.findAll('button').find(x=>x.text()==='保存设置')!.trigger('click')
    await mode.setValue('standard');await save();await flushPromises()
    await scope.setValue('subject');await w.get('[aria-label=选择科目]').setValue('申论');await mode.setValue('deep');await save();await flushPromises()
    await scope.setValue('library');await w.get('[aria-label=选择题库]').setValue('lib-1');await mode.setValue('simple');await save();await flushPromises()
    expect(api.request.mock.calls.filter(x=>x[2]?.method==='POST').map(x=>JSON.parse(x[2].body))).toEqual([
      {key:'learn:grading-mode:global',value:'"standard"',baseRev:0},
      {key:'learn:grading-mode:subject:申论',value:'"deep"',baseRev:0},
      {key:'learn:grading-mode:library:lib-1',value:'"simple"',baseRev:0}
    ])
    await mode.setValue('');await save();await flushPromises()
    expect(JSON.parse(api.request.mock.calls.at(-1)![2].body)).toEqual({key:'learn:grading-mode:library:lib-1',value:null,baseRev:1})
    w.unmount()
  })
})
