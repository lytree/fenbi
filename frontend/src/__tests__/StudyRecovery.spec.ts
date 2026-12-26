import {StudyExportClient,makeStudyExportRequest} from '../features/learning/study-export-client'
import 'fake-indexeddb/auto'
import {beforeEach,afterEach,describe,expect,it,vi} from 'vitest'
import {closeOfflineDatabase,deleteOfflineDatabase} from '../features/learning/offline-db'
import {studyOwner} from '../features/learning/study-space'
import {assertStudyRecovery,observeStudyGeneration,studyRecoveryMessage} from '../features/learning/study-recovery'
import {acquireStudyLease,applyStudyPage,confirmStudyRestore,releaseStudyLease,saveStudySession,listStudyQueue,studyCursor} from '../features/learning/study-db'
import {syncStudy,studySyncState} from '../features/learning/study-sync'
import vectors from '../../../tools/contracts/study-vectors.json'
import type {CalcSessionPayload} from '../features/learning/study-contract'

const G1='00000000-0000-4000-8000-000000000001',G2='00000000-0000-4000-8000-000000000002'
let idx=0
const session=(id='restore-'+ ++idx)=>({baseUrl:'http://study.test',identifier:id,accountId:id,token:'token-'+id,expiresAt:Date.now()+600000})
function select(s= session()){localStorage.setItem('qbank-server-session',JSON.stringify(s));return s}
const sample=vectors.sessions.find(x=>x.id==='valid_calc')!
const payload=()=>JSON.parse(JSON.stringify(sample.payload)) as CalcSessionPayload
const status=(generation:string,head='0')=>({studyFeatures:{scope:'study-v1',schemaVersions:[1],entities:['calc_session'],entityFilter:true,restoreGeneration:generation,entityHeads:{calc_session:head}}})
const json=(body:unknown)=>new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}})
beforeEach(async()=>{localStorage.clear();await deleteOfflineDatabase();vi.restoreAllMocks()})
afterEach(async()=>{vi.unstubAllGlobals();await closeOfflineDatabase()})
describe('M7 restore witness',()=>{
  it('same-origin fixed request marker survives reload and is sticky through generation change or downgrade; account B unaffected',async()=>{
    const s=select();expect(observeStudyGeneration(s,status(G1))).toBe(true)
    expect(Object.keys(localStorage).filter(k=>k.startsWith('qbank-study-recovery-v1:'))).toHaveLength(1)
    const request=vi.fn().mockResolvedValueOnce(json(status(G2)));vi.stubGlobal('fetch',request)
    await expect(assertStudyRecovery(s)).rejects.toThrow('暂缓提交')
    expect(request).toHaveBeenCalledTimes(1);expect(studyRecoveryMessage(s)).toContain('人工核对')
    expect(observeStudyGeneration(s,status(G1))).toBe(false)
    await expect(assertStudyRecovery(s)).rejects.toThrow('暂缓提交')
    expect(request).toHaveBeenCalledTimes(1)
    const b=select();expect(observeStudyGeneration(b,status(G2))).toBe(true);expect(studyRecoveryMessage(b)).toBe('')
    const c=select();expect(observeStudyGeneration(c,{studyFeatures:{}})).toBe(true)
    await expect(assertStudyRecovery(c)).resolves.toBeUndefined()
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('an unconfirmed PDF creation cannot replay fixed request after actual generation changes',async()=>{
    const s=select();observeStudyGeneration(s,status(G1))
    const req=makeStudyExportRequest('redo-paper',[{recordGid:'record',recordRev:1,position:0,questionGid:'question',contentRev:0,snapshotFingerprint:'a'.repeat(64)}])
    const fetch=vi.fn().mockResolvedValueOnce(json(status(G1))).mockRejectedValueOnce(Error('network lost')).mockResolvedValueOnce(json(status(G2)))
    vi.stubGlobal('fetch',fetch)
    const client=new StudyExportClient(s);await expect(client.create(req)).rejects.toThrow()
    expect(client.pending).toBe(true)
    expect(fetch.mock.calls[1][0]).toContain('/v1/study/exports')
    await expect(client.create(req)).rejects.toThrow('暂缓提交')
    expect(client.pending).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(fetch.mock.calls[2][0]).toContain('/v1/sync/status')
  })
  it('legacy per-owner cursor ahead check is committed before any push and retains original queue/IDB cursor',async()=>{
    const s=select(),owner=studyOwner(s),lease=(await acquireStudyLease(owner))!
    // Real applied local increment; preserving old queue is required even if restored service has lower head.
    await applyStudyPage(owner,lease,'0',[{entity:'calc_session',gid:sample.gid,seq:'10',rev:1,updatedAt:1,op:'upsert',payload:payload()}],'10')
    expect(await confirmStudyRestore(owner,lease,G1,'10')).toBe(true)
    await releaseStudyLease(owner,lease)
    const other='a1111111-1111-4111-8111-111111111111';await saveStudySession(owner,other,payload())
    const before=await listStudyQueue(owner)
    const fetch=vi.fn().mockResolvedValue(json(status(G1,'3')));vi.stubGlobal('fetch',fetch)
    await syncStudy({force:true})
    expect(fetch).toHaveBeenCalledTimes(1);expect(studySyncState(owner).message).toContain('暂缓提交')
    expect(await studyCursor(owner)).toBe('10');expect(await listStudyQueue(owner)).toEqual(before)
    await closeOfflineDatabase()
    fetch.mockResolvedValue(json(status(G1,'20')));await syncStudy({force:true})
    expect(fetch).toHaveBeenCalledTimes(2);expect(await listStudyQueue(owner)).toEqual(before)
    const b=select(),leaseB=(await acquireStudyLease(studyOwner(b)))!
    expect(await confirmStudyRestore(studyOwner(b),leaseB,G2,'0')).toBe(true);await releaseStudyLease(studyOwner(b),leaseB)
  })
  it('page resetRequired (without downward cursor application) freezes subsequent outgoing batches',async()=>{
    const s=select(),owner=studyOwner(s)
    const fetch=vi.fn().mockResolvedValueOnce(json(status(G1))).mockResolvedValueOnce(json({changes:[],hasMore:false,nextCursor:'0',headCursor:'0',restoreGeneration:G2,resetRequired:true}))
    vi.stubGlobal('fetch',fetch);await syncStudy({force:true})
    expect(fetch.mock.calls[1][0]).toContain('entity=calc_session')
    expect(studySyncState(owner).message).toContain('暂缓提交');expect(await studyCursor(owner)).toBe('0')
    await saveStudySession(owner,sample.gid,payload());const before=await listStudyQueue(owner)
    fetch.mockResolvedValue(json(status(G2)))
    await syncStudy({force:true})
    expect(fetch).toHaveBeenCalledTimes(3);expect(await listStudyQueue(owner)).toEqual(before)
  })
})