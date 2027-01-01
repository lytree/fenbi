import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {flushPromises,mount} from '@vue/test-utils'
import * as server from '../shared/api/server-api'
import EssayAttemptPreview from '../components/editor/EssayAttemptPreview'
import {essaySafeRich,essayMaterialText,verifiedEssayMaterials,type EssayPublicMaterial} from '../components/editor/essayLayout'
const initial=()=>({
 attempt:{recordGid:'r',revision:1,mode:'simulation',state:'active',deadlineAt:130000,serverNow:10000,canReceive:true,submitted:false},
 questions:[{questionGid:'q1',position:0,stem:'Public stem',material:'Public material',kind:'summary',minWords:0,maxWords:300,fullCentipoints:2000,formatHint:"",materials:null as EssayPublicMaterial[]|null}],
 drafts:[] as {questionGid:string;text:string;revision:number;receivedAt:number}[],
})
beforeEach(()=>{vi.spyOn(server,'loadServerSession').mockReturnValue({baseUrl:'https://example.test',identifier:'qa',accountId:'qa',token:'synthetic',expiresAt:0})})
afterEach(()=>{vi.restoreAllMocks()})
it('shows only frozen question/material, explicitly receives text then submits, never sends unsaved text',async()=>{
 const remote=initial()
 const call=vi.spyOn(server,'request').mockImplementation(async(_,path,init)=>{
  if(init?.method==='PUT'){const body=JSON.parse(String(init.body));expect(body).toEqual({baseAttemptRev:1,baseRev:0,text:'Manual text'});remote.drafts=[{questionGid:'q1',text:'Manual text',revision:1,receivedAt:10001}];return {draftRev:1,receivedAt:10001}}
  if(init?.method==='POST'){expect(JSON.parse(String(init.body))).toEqual({baseAttemptRev:1});remote.attempt={...remote.attempt,state:'submitted',submitted:true,canReceive:false,revision:3};return remote.attempt}
  expect(path.endsWith('/drafts')).toBe(true);return structuredClone(remote)
 })
 const w=mount(EssayAttemptPreview,{props:{recordGid:'r'}});await flushPromises()
 const button=(name:string)=>w.findAll('button').find(b=>b.text()===name)!
 expect(w.text()).toContain('Public material');expect(w.text()).toContain('Public stem')
 expect(w.text()).toContain('02:00')
 await w.get('textarea').setValue('Manual text')
 expect(button('交卷并冻结').attributes('disabled')).toBeDefined()
 expect(call.mock.calls.filter(c=>c[2]?.method==='PUT')).toHaveLength(0)
 await button('保存文字').trigger('click');await flushPromises()
 expect(button('交卷并冻结').attributes('disabled')).toBeUndefined()
 await button('交卷并冻结').trigger('click');await flushPromises()
 expect(w.text()).toContain('已交卷');expect(w.get('textarea').attributes('disabled')).toBeDefined()
 expect(call.mock.calls.some(c=>c[1]==='/v1/editor/essay-attempts/r/submit')).toBe(true)
 w.unmount()
})
it('uses identical private page id, bytes and order on explicit retry after lost receipt',async()=>{
 const empty={revision:0,expectedPages:0,missingPages:[],frozenAt:0,frozenAnswerRev:0,answerFingerprint:'',questionFingerprint:'test',pages:[]}
 vi.spyOn(server,'request').mockImplementation(async()=>initial())
 vi.spyOn(server,'privateAnswerManifest').mockResolvedValue(empty)
 const upload=vi.spyOn(server,'uploadPrivatePage').mockRejectedValueOnce(new Error('网络中断')).mockImplementationOnce(async(_s,_r,_q,id)=>({...empty,revision:1,expectedPages:1,pages:[{pageId:id,order:1,sha256:'4bf5122f344554c53bde2ebb8cd2b7e3d1600ad631c385a5d7cce23c7785459a',contentType:'image/png',byteLength:1,receivedAt:10001}]}))
 const w=mount(EssayAttemptPreview,{props:{recordGid:'r'}});await flushPromises()
 const button=(name:string)=>w.findAll('button').find(b=>b.text()===name)!
 await button('读取原稿清单').trigger('click');await flushPromises()
 const file=new File([new Uint8Array([1])],'synthetic.png',{type:'image/png'})
 const input=w.get('input[type=file]');Object.defineProperty(input.element,'files',{value:[file],configurable:true})
 await input.trigger('change');await flushPromises()
 await vi.waitFor(()=>expect(upload).toHaveBeenCalledTimes(1))
 expect(button('交卷并冻结').attributes('disabled')).toBeDefined()
 await button('重试同一原稿').trigger('click');await flushPromises()
 await vi.waitFor(()=>expect(upload).toHaveBeenCalledTimes(2))
 expect(upload.mock.calls[1].slice(1)).toEqual(upload.mock.calls[0].slice(1))
 expect(w.text()).toContain('有效 1/1 页')
 w.unmount()
})
it('does not drop an explicit strict save during a read-only poll or apply its stale response',async()=>{
 vi.useFakeTimers()
 const remote=initial()
 let release:(v:unknown)=>void=()=>{};let hold=false
 const call=vi.spyOn(server,'request').mockImplementation(async(_,path,init)=>{
  if(init?.method==='PUT'){expect(JSON.parse(String(init.body))).toEqual({baseAttemptRev:1,baseRev:0,text:'before cutoff'});remote.drafts=[{questionGid:'q1',text:'before cutoff',revision:1,receivedAt:11000}];return {draftRev:1,receivedAt:11000}}
  if(path.endsWith('/drafts')&&hold){hold=false;return new Promise(r=>{release=r})}
  return structuredClone(remote)
 })
 const w=mount(EssayAttemptPreview,{props:{recordGid:'r'}})
 try{
  await flushPromises();await w.get('textarea').setValue('before cutoff')
  hold=true;await vi.advanceTimersByTimeAsync(2000);expect(hold).toBe(false)
  await w.findAll('button').find(b=>b.text()==='保存文字')!.trigger('click');await flushPromises()
  expect(call.mock.calls.filter(c=>c[2]?.method==='PUT')).toHaveLength(1)
  expect(w.get('textarea').element.value).toBe('before cutoff')
  release(initial());await flushPromises()
  expect(w.get('textarea').element.value).toBe('before cutoff')
  expect(w.text()).toContain('服务器已接收文字')
 }finally{w.unmount();vi.useRealTimers()}
})
it('server deadline still rejects a strict save when a poll is outstanding, preserving unsent text without retry',async()=>{
 vi.useFakeTimers()
 const remote=initial();let hold=false;let release:(v:unknown)=>void=()=>{}
 const call=vi.spyOn(server,'request').mockImplementation(async(_,path,init)=>{
  if(init?.method==='PUT'){remote.attempt={...remote.attempt,serverNow:remote.attempt.deadlineAt,state:'submitted',canReceive:false,submitted:true,revision:2};throw new server.ServerRequestError('已截止',409)}
  if(path.endsWith('/drafts')&&hold){hold=false;return new Promise(r=>{release=r})}
  return structuredClone(remote)
 })
 const w=mount(EssayAttemptPreview,{props:{recordGid:'r'}})
 try{
  await flushPromises();await w.get('textarea').setValue('unreceived local')
  hold=true;await vi.advanceTimersByTimeAsync(2000);expect(hold).toBe(false)
  await w.findAll('button').find(b=>b.text()==='保存文字')!.trigger('click');await flushPromises()
  release(initial());await flushPromises();await vi.advanceTimersByTimeAsync(4000)
  expect(call.mock.calls.filter(c=>c[2]?.method==='PUT')).toHaveLength(1)
  expect(w.text()).toContain('已交卷');expect(w.text()).toContain('unreceived local');expect(w.get('textarea').attributes('disabled')).toBeDefined()
 }finally{w.unmount();vi.useRealTimers()}
})

it('remembers per-question phone layout/cursor/material and keeps public application format through freeze',async()=>{
 const width=window.innerWidth;Object.defineProperty(window,'innerWidth',{configurable:true,value:390})
 const remote=initial();remote.questions.push({...remote.questions[0],questionGid:'q2',position:1,kind:'essay',stem:'Write essay'}, {...remote.questions[0],questionGid:'q3',position:2,kind:'application',formatHint:'通知标题、正文、落款、日期'})
 const request=vi.spyOn(server,'request').mockImplementation(async()=>structuredClone(remote))
 const w=mount(EssayAttemptPreview,{props:{recordGid:'r'}})
 try{
  await flushPromises();const click=async(name:string)=>{await w.findAll('button').find(b=>b.text()===name)!.trigger('click');await flushPromises()}
  expect(w.get('.essay-attempt-grid').classes()).toContain('essay-layout-split')
  const t=w.get('textarea');await t.setValue('Abcdef');t.element.setSelectionRange(2,4)
  w.get('.essay-layout-material').element.scrollTop=80
  await click('专注作答');expect(w.get('.essay-layout-material').attributes('hidden')).toBeDefined()
  await click('2');expect(w.get('.essay-attempt-grid').classes()).toContain('essay-layout-answer')
  await click('只看材料');expect(w.get('.essay-layout-answer').attributes('hidden')).toBeDefined()
  await click('1');expect(w.get('.essay-attempt-grid').classes()).toContain('essay-layout-answer');expect(w.get('textarea').element.value).toBe('Abcdef');expect(w.get('textarea').element.selectionStart).toBe(2)
  await click('材料与作答');expect(w.get('.essay-layout-material').element.scrollTop).toBe(80)
  await click('2');expect(w.get('.essay-attempt-grid').classes()).toContain('essay-layout-material')
  await click('3');expect(w.text()).toContain('通知标题、正文、落款、日期');expect(w.get('.essay-attempt-grid').classes()).toContain('essay-layout-split')
  expect(request.mock.calls.filter(c=>c[2]?.method==='PUT'||c[2]?.method==='POST')).toHaveLength(0)
 }finally{w.unmount();Object.defineProperty(window,'innerWidth',{configurable:true,value:width})}
})
it('admits only current service media and local/data images in frozen essay rich content',()=>{
 const html=essaySafeRich('<img src="https://other.example/track.png"><img src="https://example.test/v1/files/qa.png"><img src="data:image/png;base64,AA==">','https://example.test')
 const t=document.createElement('template');t.innerHTML=html
 expect(t.content.querySelectorAll('img')).toHaveLength(2);expect(t.textContent).not.toContain('other.example')
 expect(html).toContain('图片未在当前服务授权范围');expect(t.content.querySelector('img')?.getAttribute('aria-label')).toBe('放大图片')
})
it('switches exact frozen material identities with duplicate titles and restores question-specific cursor and scroll without writing',async()=>{
 const materials:EssayPublicMaterial[]=[{gid:'m2',revision:1,title:'Same',paragraphs:[{id:'p1',text:'Second body'}]},{gid:'m1',revision:2,title:'Same',paragraphs:[{id:'p1',text:'First body'}]}]
 const remote=initial();remote.questions[0]!.materials=materials;remote.questions[0]!.material=materials.map(essayMaterialText).join('\n\n');remote.questions.push({...remote.questions[0]!,questionGid:'q2',position:1,material:'Old flat, cannot prove segments',materials})
 const request=vi.spyOn(server,'request').mockImplementation(async()=>structuredClone(remote))
 const w=mount(EssayAttemptPreview,{props:{recordGid:'r'}})
 try{await flushPromises();const select=()=>w.get('select[aria-label="选择关联材料"]'),pane=()=>w.get('.essay-layout-material').element,body=()=>w.get('.essay-material').text();const click=async(name:string)=>{await w.findAll('button').find(b=>b.text()===name)!.trigger('click');await flushPromises()}
  expect((select().element as HTMLSelectElement).value).toBe('material:m2:1');expect(body()).toContain('Second body');expect(body()).not.toContain('First body');pane().scrollTop=81
  const t=w.get('textarea');await t.setValue('Keep original answer');t.element.setSelectionRange(2,7)
  await select().setValue('material:m1:2');await flushPromises();expect(body()).toContain('First body');expect(pane().scrollTop).toBe(0);pane().scrollTop=133
  await select().setValue('material:m2:1');await flushPromises();expect(pane().scrollTop).toBe(81);expect(t.element.selectionStart).toBe(2);expect(t.element.value).toBe('Keep original answer')
  await select().setValue('material:m1:2');await flushPromises();expect(pane().scrollTop).toBe(133);await click('2');expect(w.find('select[aria-label="选择关联材料"]').exists()).toBe(false);expect(body()).toContain('Old flat, cannot prove segments')
  await click('1');expect((select().element as HTMLSelectElement).value).toBe('material:m1:2');expect(pane().scrollTop).toBe(133);expect(w.get('textarea').element.value).toBe('Keep original answer')
  expect(request.mock.calls.filter(c=>c[2]?.method==='PUT'||c[2]?.method==='POST')).toHaveLength(0);expect(verifiedEssayMaterials([{...materials[0],paragraphs:[{id:'p1',text:'wrong'}]}],remote.questions[0]!.material)).toEqual([])
 }finally{w.unmount()}
})

it('explicit notice has independent fields, exact canonical text, and old plain text stays plain',async()=>{
 const remote=initial();const q={...remote.questions[0],kind:'application',answerFormat:'notice-v1'};remote.questions=[q]
 const fields={title:'Title',salutation:'Readers',body:'First\nSecond',signature:'Author'}
 const text='Title\nReaders\nFirst\nSecond\nAuthor'
 const send=vi.spyOn(server,'request').mockImplementation(async(_,path,init)=>{
  if(init?.method==='PUT'){expect(JSON.parse(String(init.body))).toEqual({baseAttemptRev:1,baseRev:0,text,sections:fields});remote.drafts=[{questionGid:'q1',text,revision:1,receivedAt:10001,...{sections:fields}}];return {draftRev:1,receivedAt:10001}}
  return structuredClone(remote)
 })
 const w=mount(EssayAttemptPreview,{props:{recordGid:'r'}});await flushPromises()
 for(const [label,key] of Object.entries({'标题':'title','称谓':'salutation','正文':'body','落款':'signature'})){await w.get('textarea[aria-label="'+label+'"]').setValue(fields[key as keyof typeof fields])}
 expect(send.mock.calls.filter(c=>c[2]?.method==='PUT')).toHaveLength(0)
 await w.findAll('button').find(b=>b.text()==='保存文字')!.trigger('click');await flushPromises()
 expect((w.get('textarea[aria-label="正文"]').element as HTMLTextAreaElement).value).toBe(fields.body);w.unmount()
 remote.drafts=[{questionGid:'q1',text,revision:2,receivedAt:10002}]
 const old=mount(EssayAttemptPreview,{props:{recordGid:'r'}});await flushPromises()
 expect(old.find('.essay-notice-fields').exists()).toBe(false);expect(old.get('textarea').element.value).toBe(text);old.unmount()
})
