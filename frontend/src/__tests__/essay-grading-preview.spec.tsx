import {mount,flushPromises} from '@vue/test-utils'
import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest'
import type {ServerSession} from '../shared/api/server-api'
const modal=vi.hoisted(()=>vi.fn())
vi.mock('../features/editor/grading-confirmation',()=>({confirmGradingAction:modal}))
const mocks=vi.hoisted(()=>({request:vi.fn(),session:vi.fn()}))
vi.mock('../shared/api/server-api',async importOriginal=>({...await importOriginal<typeof import('../shared/api/server-api')>(),request:mocks.request,loadServerSession:mocks.session}))
import {ServerRequestError} from '../shared/api/server-api'
import EssayGradingPreview from '../components/editor/EssayGradingPreview'
const root='/v1/editor/essay-attempts/r/questions/q/grading',jobs='/v1/editor/essay-attempts/grading/jobs'
const auth:ServerSession={baseUrl:'http://127.0.0.1:39000',accountId:'qa',identifier:'synthetic',token:'qa-token',expiresAt:Date.now()+60000}
const report={schemaVersion:3,kind:'holistic',advisoryOnly:true,reportMode:'deep',suggestedScore:16,fullScore:20,reason:'Synthetic reason',overallEvaluation:'Synthetic evaluation',scoringBasis:['Logical'],deductionReasons:['Example'],improvementSuggestions:['Expand'],sampleAnswer:'Synthetic sample',evidenceReferences:['page:1']}
function detail(q='q',rev=1,aiSuggestionJson:unknown=null,earned=0,pendingReview=true){return {previewOnly:true,learningEnabled:false,binding:{configHash:'qa-hash',configRevision:3,kind:'essay',materialGids:['m1'],materialTitles:['Material 1'],availableMaterialGids:['m1','m2'],availableMaterialTitles:['Material 1','Material 2']},answer:{recordGid:'r',questionGid:q,rev,full:20,earned,userAnswer:'Synthetic answer',comment:'',pendingReview,reviewStatus:pendingReview?'pending_review':'confirmed',aiSuggestionJson}}}
const scope=(q='q',rev=1,materialGids=['m1'],mode='deep')=>({recordGid:'r',questionGid:q,baseRev:rev,reportMode:mode,includeMaterial:true,materialGids,materialTitles:materialGids.map(x=>x==='m1'?'Material 1':'Material 2'),materialCount:materialGids.length,imageCount:1,imagePageOrders:[1],evidenceSource:'snapshot'})
const preview=(item=scope())=>({...item,previewToken:'qa-token-preview',targetService:'http://127.0.0.1:39000/synthetic-model',model:'synthetic-model',expiresAt:Date.now()+60000})
const body=(call:unknown[])=>JSON.parse((call[2] as RequestInit).body as string)
const panel=()=>mount(EssayGradingPreview,{props:{recordGid:'r',questionGid:'q',questionGids:['q','q2']},global:{stubs:{PrivateAnswerPagesPanel:true}}})
const button=(w:ReturnType<typeof panel>,text:string)=>w.findAll('button').find(b=>b.text()===text)!
const click=async(w:ReturnType<typeof panel>,text:string)=>{await button(w,text).trigger('click');await flushPromises()}
const postPaths=()=>mocks.request.mock.calls.filter(x=>(x[2] as RequestInit|undefined)?.method==='POST').map(x=>x[1])
describe('S4 QA essay grading preview',()=>{
 beforeEach(()=>{vi.resetAllMocks();mocks.session.mockReturnValue(auth)})
 afterEach(()=>vi.restoreAllMocks())
 it('previews exact selected materials and page range; decline sends no suggest, acceptance keeps advisory and formal score independent',async()=>{
   let d=detail();mocks.request.mockImplementation(async(_a,path)=>{if(path===root)return d;if(path===root+'/suggest/preview')return preview(scope('q',1,['m1','m2']));if(path===root+'/suggest'){d=detail('q',2,report);return {answer:d.answer}}if(path===jobs)return [];throw Error(String(path))})
   const ask=modal.mockReturnValue(false),w=panel();await flushPromises();await w.get('select').setValue('deep');await w.findAll('input[type=checkbox]')[1]!.setValue(true)
   await click(w,'预览并批改本题');expect(postPaths()).toEqual([root+'/suggest/preview']);expect(ask.mock.calls[0]?.[0]).toContain('Material 1 (m1)');expect(ask.mock.calls[0]?.[0]).toContain('Material 2 (m2)');expect(ask.mock.calls[0]?.[0]).toContain('原稿 1 页：1');expect(ask.mock.calls[0]?.[0]).toContain('synthetic-model')
   ask.mockReturnValue(true);await click(w,'预览并批改本题');expect(postPaths()).toEqual([root+'/suggest/preview',root+'/suggest/preview',root+'/suggest']);expect(body(mocks.request.mock.calls.find(x=>x[1]===root+'/suggest')!)).toEqual({baseRev:1,reportMode:'deep',materialGids:['m1','m2'],previewToken:'qa-token-preview'});expect(w.text()).toContain('16 / 20');expect(w.text()).toContain('正式得分：待评');w.unmount()
 })
 it('rejects changed server preview material list before asking, never dispatches',async()=>{
   mocks.request.mockImplementation(async(_a,path)=>path===root?detail():preview(scope('q',1,['m2'],'standard')));const ask=modal;const w=panel();await flushPromises();await click(w,'预览并批改本题');expect(ask).not.toHaveBeenCalled();expect(postPaths()).toEqual([root+'/suggest/preview']);expect(w.find('[role=alert]').exists()).toBe(true);w.unmount()
 })
 it('preserves score and comment on 409 and requires explicit latest revision acknowledgement',async()=>{
   let d=detail('q',2,report),confirms=0;mocks.request.mockImplementation(async(_a,path)=>{if(path===root)return d;if(path===root+'/confirm'){confirms++;if(confirms===1){d=detail('q',3,report,10,false);throw new ServerRequestError('Version conflict',409,'REVISION_CONFLICT')}d=detail('q',4,report,18,false);return {answer:d.answer}}throw Error(String(path))});modal.mockReturnValue(true);const w=panel();await flushPromises();await click(w,'采用建议到草稿');await w.get('input[type=number]').setValue('18');await w.get('textarea').setValue('Keep manual note');await click(w,'确认正式成绩');expect((w.get('input[type=number]').element as HTMLInputElement).value).toBe('18');expect((w.get('textarea').element as HTMLTextAreaElement).value).toBe('Keep manual note');expect(button(w,'确认正式成绩').attributes('disabled')).toBeDefined();expect(w.text()).toContain('正式得分：10 / 20');await click(w,'重新核对版本');await click(w,'确认正式成绩');const posts=mocks.request.mock.calls.filter(x=>x[1]===root+'/confirm');expect(posts.map(body)).toEqual([{baseRev:2,score:18,comment:'Keep manual note'},{baseRev:3,score:18,comment:'Keep manual note'}]);expect(w.text()).toContain('正式得分：18 / 20');expect(w.text()).toContain('16 / 20');w.unmount()
 })
 it('uses only dedicated batch job paths and skips already suggested tasks',async()=>{
   const batchScope=scope('q',1,['m1'],'standard');mocks.request.mockImplementation(async(_a,path,init)=>{if(path===root)return detail();if(path===root.replace('/q/','/q2/'))return detail('q2',2,report);if(path===jobs+'/preview')return {...preview(batchScope),items:[batchScope]};if(path===jobs&&init?.method==='POST')return {jobId:'j',total:1};if(path===jobs)return [{jobId:'j',created:1,items:[{id:'i',recordGid:'r',questionGid:'q',state:'queued',reportMode:'standard'}]}];throw Error(String(path))});const ask=modal.mockReturnValue(false),w=panel();await flushPromises();await click(w,'预览批量批改');expect(postPaths()).toEqual([jobs+'/preview']);ask.mockReturnValue(true);await click(w,'预览批量批改');const post=mocks.request.mock.calls.find(x=>x[1]===jobs&&(x[2] as RequestInit).method==='POST')!;expect(body(post).items).toEqual([{recordGid:'r',questionGid:'q',baseRev:1,reportMode:'standard',materialGids:['m1']}]);expect(w.find('[data-job-state=queued]').exists()).toBe(true);w.unmount()
 })
})