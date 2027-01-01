import 'fake-indexeddb/auto'
import {expect,it,vi} from 'vitest'
import {saveDraft,loadDraft,deleteDraft,type ExamDraft} from '../features/exam/exam-draft'
const backend=vi.hoisted(()=>({rows:new Map<string,string>(),owner:'qa-owner'}))
vi.mock('../shared/api/web-state',()=>({backendStorage:()=>true,flushWebState:async()=>{},webState:{getItem:(k:string)=>backend.rows.get(k)??null,setItem:(k:string,v:string)=>backend.rows.set(k,v),removeItem:(k:string)=>backend.rows.delete(k)}}))
vi.mock('../shared/api/server-api',()=>({loadServerSession:()=>({baseUrl:'https://synthetic.test',accountId:backend.owner})}))
it('backend mirror receives normal draft only; local IndexedDB isolated by owner and session',async()=>{
 const d:ExamDraft={sessionId:'web:synthetic-gaps',paperGid:'p',sheetKey:'s',title:'t',startedAt:1,answers:{1:{text:'',blanks:[],order:[],pairs:{g1:'r2'}}},position:0,updatedAt:1,gapDrafts:{q:{fingerprint:'exact',gap:'g1',mode:'full',excluded:{g1:['r7']}}}}
 await saveDraft(d)
 const mirrored=backend.rows.get('exam:'+d.sessionId)!;expect(JSON.parse(mirrored).answers).toEqual(d.answers);expect(mirrored).not.toContain('gapDrafts');expect(mirrored).not.toContain('excluded')
 expect((await loadDraft(d.sessionId))?.gapDrafts).toEqual(d.gapDrafts)
 backend.owner='other-qa-owner';expect((await loadDraft(d.sessionId))?.gapDrafts).toBeUndefined()
 backend.owner='qa-owner';await deleteDraft(d.sessionId);backend.rows.set('exam:'+d.sessionId,mirrored);expect((await loadDraft(d.sessionId))?.gapDrafts).toBeUndefined()
})
