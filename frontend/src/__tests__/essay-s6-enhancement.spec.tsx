import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {flushPromises,mount} from '@vue/test-utils'
import * as server from '../shared/api/server-api'
import * as store from '../features/editor/paper-store'
import EssayStudyPreview from '../components/editor/EssayStudyPreview'
import EssayRecitationQueue from '../components/editor/EssayRecitationQueue'
import EssayRecitationCard from '../components/editor/EssayRecitationCard'
import EssayDraftPagesPanel from '../components/editor/EssayDraftPagesPanel'
const session={baseUrl:'https://example.test',identifier:'qa',accountId:'qa',token:'synthetic',expiresAt:0}
const doc=(note:string)=>({selections:[{reference:{materialGid:'m',paragraphId:'p'},tag:'',note}],outline:[]})
const study=(note:string,revision=1)=>({revision,configRevision:1,document:doc(note),materials:[{gid:'m',title:'Material',paragraphs:[{id:'p',text:'Source text'}]}],suggestedMaterialGids:['m']})
const card=(gid:string,recordGid='r1')=>({gid,recordGid,questionGid:'q',sourceKind:'material',kind:'phrase',excerpt:'Source text',note:'old note',queued:true,nextReviewAt:10,reviewCount:0,revision:1})
const manifest={revision:0,expectedPages:0,missingPages:[],frozenAt:0,frozenAnswerRev:0,answerFingerprint:'',questionFingerprint:'q',pages:[] as server.PrivateAnswerPage[]}
beforeEach(()=>{vi.spyOn(server,'loadServerSession').mockReturnValue(session);vi.spyOn(store,'askConfirm').mockResolvedValue(true)})
afterEach(()=>{vi.restoreAllMocks()})
const button=(w:ReturnType<typeof mount>,name:string)=>w.findAll('button').find(b=>b.text()===name)!
it('retains local and server study notes on CAS conflict, rebase only explicitly',async()=>{
 let remote=study('original'),writes:unknown[]=[]
 vi.spyOn(server,'request').mockImplementation(async(_s,_p,init)=>{
  if(init?.method==='PUT'){const body=JSON.parse(String(init.body));writes.push(body);if(body.baseRev!==remote.revision)throw new server.ServerRequestError('冲突',409,'ESSAY_STUDY_CONFLICT')
    remote={...remote,revision:remote.revision+1,document:body.document};return {revision:remote.revision}}
  return structuredClone(remote)
 })
 const w=mount(EssayStudyPreview,{props:{recordGid:'r',questionGid:'q',access:'client'}})
 await button(w,'读取材料').trigger('click');await flushPromises()
 await w.get('textarea').setValue('local note')
 remote=study('remote note',2)
 await button(w,'保存人工提纲').trigger('click');await flushPromises()
 expect(w.text()).toContain('另一端已更新至 v2');expect(w.text()).toContain('remote note');expect((w.get('textarea').element as HTMLTextAreaElement).value).toBe('local note')
 expect(button(w,'保存人工提纲').attributes('disabled')).toBeDefined()
 expect(writes).toHaveLength(1)
 await button(w,'核对后保留本地版本').trigger('click');await flushPromises()
 expect(writes).toHaveLength(1);expect(w.text()).toContain('请再次明确保存')
 await button(w,'保存人工提纲').trigger('click');await flushPromises()
 expect((writes[1] as {baseRev:number}).baseRev).toBe(2);expect(remote.document.selections[0].note).toBe('local note')
 w.unmount()
})
it('cancels external preview without request and discards a suggestion if another client changed the revision',async()=>{
 let remote=study('note'),calls:string[]=[]
 const consent=vi.mocked(store.askConfirm)
 vi.spyOn(server,'request').mockImplementation(async(_s,path,init)=>{
  calls.push(path)
  if(path.endsWith('/ai-preview'))return {targetService:'https://synthetic.invalid',model:'fake',dispatchEnabled:true,previewToken:'fake',draftRev:1,materialSelections:[]}
  if(path.endsWith('/ai-dispatch')){expect(JSON.parse(String(init?.body)).baseRev).toBe(1);remote=study('changed by other device',2);return {suggestions:['late suggestion'],draftRev:1}}
  return structuredClone(remote)
 })
 const w=mount(EssayStudyPreview,{props:{recordGid:'r',questionGid:'q',access:'client'}})
 await button(w,'读取材料').trigger('click');await flushPromises();await button(w,'按需 AI 预检').trigger('click');await flushPromises()
 consent.mockResolvedValueOnce(false);await button(w,'确认发送并获取建议').trigger('click');await flushPromises()
 expect(calls.filter(x=>x.endsWith('/ai-dispatch'))).toHaveLength(0)
 consent.mockResolvedValueOnce(true);await button(w,'确认发送并获取建议').trigger('click');await flushPromises()
 expect(calls.filter(x=>x.endsWith('/ai-dispatch'))).toHaveLength(1)
 expect(w.text()).not.toContain('late suggestion');expect(w.text()).toContain('迟到建议未采用')
 expect((w.get('textarea').element as HTMLTextAreaElement).value).toBe('changed by other device')
 w.unmount()
})
it('explicit due queue pages and review action keep source attempt identity and CAS',async()=>{
 const first={card:card('a'),paperName:'First',mode:'practice',position:0}
 const second={card:card('b','r2'),paperName:'Second',mode:'simulation',position:1}
 let reviewed=false
 const api=vi.spyOn(server,'request').mockImplementation(async(_s,path,init)=>{
  if(init?.method==='POST'){expect(path).toBe('/v1/client/essay-attempts/r1/recitation/q/a/action');expect(JSON.parse(String(init.body))).toEqual({schemaVersion:1,baseRev:1,action:'known',note:''});reviewed=true;return card('a')}
  if(path.includes('afterGid=a'))return {schemaVersion:1,totalDue:2,serverNow:100,hasMore:false,next:null,entries:[second]}
  return {schemaVersion:1,totalDue:reviewed?1:2,serverNow:100,hasMore:!reviewed,next:reviewed?null:{afterDue:10,afterGid:'a'},entries:[reviewed?second:first]}
 })
 const w=mount(EssayRecitationQueue)
 await button(w,'读取到期复习').trigger('click');await flushPromises();expect(w.text()).toContain('First');expect(w.text()).not.toContain('Source text')
 await button(w,'加载更多到期摘录').trigger('click');await flushPromises();expect(w.text()).toContain('Second')
 await button(w,'显示摘录').trigger('click');await flushPromises();await button(w,'已记住').trigger('click');await flushPromises()
 expect(reviewed).toBe(true);expect(w.text()).toContain('服务端到期 1 张');expect(api.mock.calls.every(c=>c[1].startsWith('/v1/client/essay-attempts/'))).toBe(true)
 w.unmount()
})
it('keeps a local note edit when its card revision advances',async()=>{
 const act=vi.fn(),w=mount(EssayRecitationCard,{props:{card:{...card('a'),queued:false},serverNow:100,onAction:act}})
 await button(w,'编辑个人笔记').trigger('click');await w.get('textarea').setValue('local note')
 await w.setProps({card:{...card('a'),queued:false,revision:2,note:'remote note'}})
 expect(w.text()).toContain('另一端已更新');expect((w.get('textarea').element as HTMLTextAreaElement).value).toBe('local note')
 expect(button(w,'保存笔记').attributes('disabled')).toBeDefined();expect(act).not.toHaveBeenCalled()
 await button(w,'核对并采用当前版本').trigger('click');await button(w,'保存笔记').trigger('click')
 expect(act.mock.calls[0][0].revision).toBe(2);expect(act.mock.calls[0][2]).toBe('local note');w.unmount()
})
it('after cutoff validates an existing exact receipt by GET, never sends a new page',async()=>{
 let page:server.PrivateAnswerPage|undefined
 vi.spyOn(server,'privateAnswerManifest').mockImplementation(async()=>page?{...manifest,revision:2,expectedPages:1,frozenAt:100,status:'done',pages:[page]}:manifest)
 const upload=vi.spyOn(server,'uploadPrivatePage').mockImplementation(async(_s,_r,_q,id,_base,order,_exp,file)=>{
  page={pageId:id,order,contentType:'image/png',sha256:'4bf5122f344554c53bde2ebb8cd2b7e3d1600ad631c385a5d7cce23c7785459a',byteLength:file.size,receivedAt:99}
  throw Error('lost receipt')
 })
 vi.spyOn(server,'privateAnswerBlob').mockResolvedValue(new Blob([new Uint8Array([1])],{type:'image/png'}))
 const pending=vi.fn(),w=mount(EssayDraftPagesPanel,{props:{recordGid:'r',questionGid:'q',canReceive:true,onPendingChange:pending}})
 await button(w,'读取原稿清单').trigger('click');await flushPromises()
 const f=new File([new Uint8Array([1])],'p.png',{type:'image/png'})
 const input=w.get('input[type=file]');Object.defineProperty(input.element,'files',{value:[f],configurable:true});await input.trigger('change')
 await vi.waitFor(()=>expect(upload).toHaveBeenCalledTimes(1));await flushPromises()
 expect(pending).toHaveBeenCalledWith(true);await w.setProps({canReceive:false})
 await vi.waitFor(()=>expect(w.text()).toContain('已核对服务器接收回执'))
 expect(upload).toHaveBeenCalledTimes(1);expect(pending).toHaveBeenLastCalledWith(false);expect(w.text()).toContain('已冻结原稿');expect(w.text()).not.toContain('重试同一原稿')
 w.unmount()
})
