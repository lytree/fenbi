import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import vectors from '../../../tools/contracts/study-vectors.json'
import { closeOfflineDatabase, deleteOfflineDatabase, OFFLINE_DB_NAME, OFFLINE_STORES, openOfflineDb } from '../features/learning/offline-db'
import { assertStudyPayload, calcHistoryRow, studyUuid, validStudyGid, type CalcSessionPayload } from '../features/learning/study-contract'
import { acquireStudyLease, applyStudyPage, deleteStudySession, listStudyQueue, listStudySessions, releaseStudyLease, saveStudySession, studyCursor, type StudyChange } from '../features/learning/study-db'
import { studyOwner, centerStudyUrl } from '../features/learning/study-space'
import { syncStudy, studySyncState, studySyncStates } from '../features/learning/study-sync'

const sample=vectors.sessions.find(s=>s.id==='valid_calc')!
const payload=()=>JSON.parse(JSON.stringify(sample.payload)) as CalcSessionPayload
const gid=sample.gid
const session=(accountId='a',token='t')=>({baseUrl:'http://study.test',identifier:'student',accountId,token,expiresAt:Date.now()+60_000})
const select=(id='a',token='t')=>localStorage.setItem('qbank-server-session',JSON.stringify(session(id,token)))
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}})
const change=(id=gid,seq=1,rev=1,p:unknown=payload()):StudyChange=>({entity:'calc_session',gid:id,seq,rev,updatedAt:Date.now(),op:'upsert',payload:p})
beforeEach(async()=>{await deleteOfflineDatabase();localStorage.clear();studySyncStates.clear();vi.restoreAllMocks();select()})
afterEach(async()=>{vi.unstubAllGlobals();await closeOfflineDatabase()})

describe('M0 shared study contract',()=>{
  it.each(vectors.sessions)('$id',v=>{
    const valid=()=>{
      if(!validStudyGid(v.gid))throw new Error('invalid gid')
      assertStudyPayload(v.payload)
    }
    if(v.valid)expect(valid).not.toThrow();else expect(valid).toThrow()
  })
  it.each(vectors.rules.timeout)('timeout $durationMs / $targetMs',v=>{
    expect(v.durationMs!==null&&v.targetMs>0&&v.durationMs>v.targetMs).toBe(v.over)
  })
  it.each(vectors.rules.day)('UTC -> $zoneId $day',v=>{
    const parts=new Intl.DateTimeFormat('en',{timeZone:v.zoneId,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(v.finishedAt))
    expect(['year','month','day'].map(key=>parts.find(p=>p.type===key)?.value).join('-')).toBe(v.day)
  })
  it('history counts only graded, answered facts and never grades skips/unknown values',()=>{
    const rule=vectors.rules.history[0]!
    const v=vectors.sessions.find(s=>s.id===rule.sessionId)!
    const p=assertStudyPayload(v.payload) as CalcSessionPayload
    const row=calcHistoryRow(v.gid,p),expected=rule.expected
    expect(row).toMatchObject({answered:expected.answered,studyTotal:expected.items,studyGraded:expected.graded,correct:expected.correct,accuracy:expected.accuracy,studyDurationKnown:expected.durationKnown,studyGradeAvailable:expected.gradeAvailable,evaluation:'keep-going'})
    expect(row.answers.map(a=>a.studyResult)).toEqual(['correct','unanswered','unknown'])
    expect(row.answers[0].correctAnswer).toBe(p.items[0].parameters.correctAnswer)
    const clone=JSON.parse(JSON.stringify(p)) as CalcSessionPayload;clone.items.forEach(i=>i.correct=null);expect(calcHistoryRow(gid,clone).studyGraded).toBe(0)
  })
  it('center address carries no credentials and rejects credentials / arbitrary paths',()=>{
    expect(centerStudyUrl('https://central.test').href).toBe('https://central.test/client/')
    expect(()=>centerStudyUrl('http://user:pass@central.test')).toThrow()
    expect(()=>centerStudyUrl('https://central.test/web/?token=x')).toThrow()
  })
})

describe('M1 immutable learning data in IndexedDB',()=>{
  it('v1 -> v2 additive upgrade leaves original record and outbox',async()=>{
    await new Promise<void>((resolve,reject)=>{
      const request=indexedDB.open(OFFLINE_DB_NAME,1)
      request.onupgradeneeded=()=>{
        const db=request.result
        for(const name of OFFLINE_STORES.slice(0,7)){
          const store=db.createObjectStore(name,{keyPath:'id'})
          if(name==='records'||name==='outbox'){store.createIndex('owner','owner');store.put({id:'original-'+name,owner:'old',frozen:'retained'})}
        }
      }
      request.onsuccess=()=>{request.result.close();resolve()}
      request.onerror=()=>reject(request.error)
    })
    const db=await openOfflineDb()
    expect(db.version).toBe(2)
    expect(Array.from(db.objectStoreNames).sort()).toEqual([...OFFLINE_STORES].sort())
    for(const name of ['records','outbox']){
      const row=await new Promise<any>(resolve=>{const req=db.transaction(name).objectStore(name).get('original-'+name);req.onsuccess=()=>resolve(req.result)})
      expect(row.frozen).toBe('retained')
    }
  })
  it('blocked upgrade is explicit and can be retried without dropping old database',async()=>{
    const old=await new Promise<IDBDatabase>(resolve=>{const r=indexedDB.open(OFFLINE_DB_NAME,1);r.onsuccess=()=>resolve(r.result)})
    await expect(openOfflineDb()).rejects.toThrow(/旧标签页/)
    old.close()
    expect((await openOfflineDb()).version).toBe(2)
  })
  it('atomic record/outbox; replay identical ignored; owner isolation and conflict retained',async()=>{
    const a=studyOwner()
    await saveStudySession(a,gid,payload())
    const key=(await listStudyQueue(a))[0].idempotencyKey
    await closeOfflineDatabase()
    await saveStudySession(a,gid,payload())
    expect(await listStudySessions(a)).toHaveLength(1)
    expect((await listStudyQueue(a))[0].idempotencyKey).toBe(key)
    const changed=payload();changed.items[0].input='999'
    await expect(saveStudySession(a,gid,changed)).rejects.toThrow(/不可覆盖/)
    select('different-account')
    expect(await listStudySessions(studyOwner())).toEqual([])
    expect(await listStudyQueue(studyOwner())).toEqual([])
    expect(await listStudySessions(a)).toHaveLength(1)
  })
  it('201 changes, failed page rollback, cursor independent and stale revision ignored',async()=>{
    const a=studyOwner(),lease=(await acquireStudyLease(a))!
    const rows=Array.from({length:200},(_,i)=>change(studyUuid(),i+1))
    await applyStudyPage(a,lease,'0',rows,'200')
    const invalid=change(studyUuid(),201,1,{schemaVersion:999})
    await expect(applyStudyPage(a,lease,'200',[invalid],'201')).rejects.toThrow()
    expect(await studyCursor(a)).toBe('200')
    const last=change(gid,201,2)
    await applyStudyPage(a,lease,'200',[last],'201')
    expect(await listStudySessions(a)).toHaveLength(201)
    const stale=payload();stale.items[0].input='stale'
    await applyStudyPage(a,lease,'201',[change(gid,202,1,stale)],'202')
    expect((await listStudySessions(a)).find(r=>r.gid===gid)?.payload).toEqual(payload())
    await releaseStudyLease(a,lease)
    select('b');expect(await studyCursor(studyOwner())).toBe('0')
  })
  it('lease serializes two competing pages and protects stale release; tombstone dominates',async()=>{
    const a=studyOwner(),[one,two]=await Promise.all([acquireStudyLease(a),acquireStudyLease(a)])
    expect([one,two].filter(Boolean)).toHaveLength(1)
    const lease=(one||two)!
    await applyStudyPage(a,lease,'0',[change()],'1')
    await deleteStudySession(a,gid,Date.now())
    expect(await listStudySessions(a)).toHaveLength(0)
    const tombstone={schemaVersion:1,deletedAt:Date.now()}
    await applyStudyPage(a,lease,'1',[change(gid,2,2,tombstone)],'2')
    await applyStudyPage(a,lease,'2',[change(gid,3,1,payload())],'3')
    expect(await listStudySessions(a)).toHaveLength(0)
    expect(await listStudyQueue(a)).toHaveLength(0)
    await releaseStudyLease(a,lease)
    const later=(await acquireStudyLease(a))!
    await releaseStudyLease(a,lease)
    expect(await acquireStudyLease(a)).toBeNull()
    await releaseStudyLease(a,later)
  })
})

describe('M1 online synchronization',()=>{
  it('old service does not receive new entities; future supported version sends exactly once',async()=>{
    const a=studyOwner();await saveStudySession(a,gid,payload())
    let calls:string[]=[]
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>{calls.push(url);return json({})}))
    await syncStudy({force:true})
    expect(calls).toHaveLength(1);expect(calls[0]).toContain('/status')
    expect(studySyncState(a).capability).toBe('unsupported')
    expect(await listStudyQueue(a)).toHaveLength(1)
    calls=[]
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
      calls.push(url)
      if(url.includes('/status'))return json({studyFeatures:vectors.capability})
      if(url.includes('/push'))return json({results:[{index:0,status:'applied',rev:1}]})
      return json({changes:[change()],nextCursor:'1',hasMore:false})
    }))
    await syncStudy({force:true})
    expect(calls.filter(c=>c.includes('/push'))).toHaveLength(1)
    expect(await listStudyQueue(a)).toEqual([])
    expect(await listStudySessions(a)).toHaveLength(1)
  })
  it('lost response and restart reuses same idempotency key; rejected item does not block another',async()=>{
    const a=studyOwner(),gid2=studyUuid()
    await saveStudySession(a,gid,payload());await saveStudySession(a,gid2,payload())
    const keys:string[]=[];let fail=true
    vi.stubGlobal('fetch',vi.fn(async(url:string,init:RequestInit)=>{
      if(url.includes('/status'))return json({studyFeatures:vectors.capability})
      if(url.includes('/push')){
        const item=JSON.parse(String(init.body)).items[0]
        keys.push(String((init.headers as Record<string,string>)['Idempotency-Key']))
        if(fail){fail=false;throw new Error('response lost')}
        return json({results:[item.gid===gid?{index:0,status:'applied',rev:1}:{index:0,status:'rejected',error:{code:'BAD_FIELD'}}]})
      }
      return json({changes:[],nextCursor:'0',hasMore:false})
    }))
    await syncStudy({force:true});await closeOfflineDatabase();await syncStudy({force:true})
    expect(keys[0]).toBe(keys[1])
    expect((await listStudyQueue(a)).map(r=>r.state)).toEqual(['rejected'])
    expect(await listStudySessions(a)).toHaveLength(2)
    expect((await listStudySessions(a)).find(r=>r.gid===gid)?.state).toBe('synced')
  })
  it('switching account before response preserves A queue, sends nothing into B',async()=>{
    const a=studyOwner();await saveStudySession(a,gid,payload())
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
      if(url.includes('/status'))return json({studyFeatures:vectors.capability})
      select('b','other')
      return json({results:[{index:0,status:'applied',rev:1}]})
    }))
    await syncStudy({force:true})
    expect(await listStudyQueue(a)).toHaveLength(1)
    expect(await listStudySessions(studyOwner())).toEqual([])
    expect(await studyCursor(studyOwner())).toBe('0')
  })

  it('HTTP 409 reused key is terminal, 401 waits for a new login, no identity never uploads',async()=>{
    const a=studyOwner()
    await saveStudySession(a,gid,payload())
    let requests=0
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
      requests++
      if(url.includes('/status'))return json({studyFeatures:vectors.capability})
      if(url.includes('/push'))return json({error:{code:'IDEMPOTENCY_KEY_REUSED',message:'same key, changed body'}},409)
      return json({changes:[],nextCursor:'0',hasMore:false})
    }))
    await syncStudy({force:true})
    expect((await listStudyQueue(a))[0]).toMatchObject({state:'rejected',error:'IDEMPOTENCY_KEY_REUSED'})
    const first=requests
    await syncStudy({force:true});expect(requests-first).toBe(2) // status + pull, not repeated push
    select('auth-test','expired')
    const b=studyOwner();await saveStudySession(b,gid,payload())
    requests=0;vi.stubGlobal('fetch',vi.fn(async()=>{requests++;return json({error:{code:'AUTH_REQUIRED'}},401)}))
    await syncStudy({force:true});await syncStudy({force:true})
    expect(requests).toBe(1);expect(await listStudyQueue(b)).toHaveLength(1)
    select('auth-test','fresh')
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
      requests++
      if(url.includes('/status'))return json({studyFeatures:vectors.capability})
      if(url.includes('/push'))return json({results:[{index:0,status:'applied',rev:1}]})
      return json({changes:[],nextCursor:'0',hasMore:false})
    }))
    await syncStudy({force:true});expect(await listStudyQueue(b)).toHaveLength(0)
    localStorage.setItem('qbank-server-session',JSON.stringify({...session(),accountId:undefined,unverifiedStudyId:'unknown'}))
    const c=studyOwner();await saveStudySession(c,gid,payload(),false)
    const before=requests;await syncStudy({force:true});expect(requests).toBe(before)
    expect((await listStudySessions(c))[0].state).toBe('local-only')
  })

})
