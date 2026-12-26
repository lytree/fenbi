import { openOfflineDb } from './offline-db'
import {
  assertStudyPayload, isDeleted, studyUuid, validStudyGid, type CalcSessionPayload, type StudyPayload, type StudyTombstone,
} from './study-contract'

type StudyState = 'pending' | 'synced' | 'conflict' | 'rejected' | 'local-only'
export interface StudyRow {
  id: string
  owner: string
  gid: string
  rev: number
  updatedAt: number
  payload: StudyPayload
  state: StudyState
  pendingDelete?: boolean
}
export interface StudyOutbox {
  id: string
  owner: string
  gid: string
  payload: StudyPayload
  baseRev: number
  idempotencyKey: string
  createdAt: number
  state: 'pending' | 'conflict' | 'rejected'
  attempts: number
  nextAttemptAt: number
  error?: string
}
export interface StudyChange {
  seq: string | number
  entity: string
  gid: string
  rev: number
  updatedAt: number
  op: string
  payload: unknown
}
interface Meta { id: string; cursor?: string; lease?: string; expiresAt?: number; generation?: string; blocked?: boolean }
export interface StudyPushResult { index: number; status: string; rev?: number; serverRev?: number; error?: {code?: string;message?: string} }

const idFor = (owner: string, gid: string) => JSON.stringify([owner, gid.toLowerCase()])
const cursorKey = (owner: string) => JSON.stringify([owner, 'cursor'])
const leaseKey = (owner: string) => JSON.stringify([owner, 'lease'])
const restoreKey = (owner:string) => JSON.stringify([owner,'restore:calc_session'])
const stores = ['studySessions','studyOutbox','studyMeta']
function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve,reject)=>{ r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error) })
}
function complete(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve(); tx.onabort=()=>reject(tx.error??new Error('学习数据事务中止')); tx.onerror=()=>reject(tx.error??new Error('学习数据事务失败'))})
}
/** 所有事务都等待最终 commit；不能把单次 put 成功当作已落盘。 */
async function transaction<T>(names: string[], mode: IDBTransactionMode, fn: (tx: IDBTransaction)=>Promise<T>): Promise<T> {
  const tx = (await openOfflineDb()).transaction(names, mode)
  const done = complete(tx)
  // 防止 request abort 的双重拒绝成为未处理 Promise。
  void done.catch(()=>{})
  try {
    const result = await fn(tx)
    await done
    return result
  } catch (error) {
    try { tx.abort() } catch { /* 已结束 */ }
    await done.catch(()=>{})
    throw error
  }
}
const clone = <T>(v:T):T => JSON.parse(JSON.stringify(v))
function canonical(x: unknown): string {
  if (Array.isArray(x)) return '['+x.map(canonical).join(',')+']'
  if (x && typeof x === 'object') return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical((x as Record<string,unknown>)[k])).join(',')+'}'
  return JSON.stringify(x)
}
const same = (a:StudyPayload,b:StudyPayload) => canonical(a)===canonical(b)
const currentLease = async (tx:IDBTransaction, owner:string, lease:string) => {
  const value = await req<Meta | undefined>(tx.objectStore('studyMeta').get(leaseKey(owner)))
  return value?.lease===lease && Number(value.expiresAt)>Date.now()
}
const enforceLease = async (tx:IDBTransaction, owner:string, lease:string) => {
  if (!await currentLease(tx,owner,lease)) throw new Error('学习同步租约已失效')
}

export async function saveStudySession(owner: string, gid: string, input: CalcSessionPayload, enqueue = true): Promise<void> {
  if (!owner || !validStudyGid(gid)) throw new Error('无效学习空间或场次 ID')
  const payload=clone(assertStudyPayload(input))
  if(isDeleted(payload)) throw new Error('删除必须单独确认')
  const id=idFor(owner,gid)
  await transaction(stores,'readwrite',async tx=>{
    const sessions=tx.objectStore('studySessions'), queue=tx.objectStore('studyOutbox')
    const old=await req<StudyRow|undefined>(sessions.get(id))
    if(old) {
      if(isDeleted(old.payload)||old.pendingDelete||!same(payload,old.payload)) throw new Error('不可覆盖已经完成或删除的训练场次')
      return
    }
    const now=Date.now()
    sessions.add({id,owner,gid:gid.toLowerCase(),rev:0,updatedAt:now,payload,state:enqueue?'pending':'local-only'} satisfies StudyRow)
    if(enqueue) queue.add({id,owner,gid:gid.toLowerCase(),payload,baseRev:0,idempotencyKey:studyUuid(),createdAt:now,state:'pending',attempts:0,nextAttemptAt:0} satisfies StudyOutbox)
  })
}
export async function listStudySessions(owner:string):Promise<StudyRow[]> {
  return transaction(['studySessions'],'readonly',async tx=>
    (await req<StudyRow[]>(tx.objectStore('studySessions').index('owner').getAll(owner)))
      .filter(r=>!isDeleted(r.payload)&&!r.pendingDelete)
      .sort((a,b)=>(b.payload as CalcSessionPayload).finishedAt-(a.payload as CalcSessionPayload).finishedAt||a.gid.localeCompare(b.gid)))
}
export async function listStudyQueue(owner:string):Promise<StudyOutbox[]> {
  return transaction(['studyOutbox'],'readonly',async tx=>
    (await req<StudyOutbox[]>(tx.objectStore('studyOutbox').index('owner').getAll(owner))).sort((a,b)=>a.createdAt-b.createdAt||a.gid.localeCompare(b.gid)))
}

/** 已确认的场次删除可离线排队；尚未确认的创建保留原批次，不能丢响应后擅自撤销。 */
export async function deleteStudySession(owner:string,gid:string,deletedAt=Date.now()):Promise<void> {
  const id=idFor(owner,gid)
  await transaction(stores,'readwrite',async tx=>{
    const sessions=tx.objectStore('studySessions'), queue=tx.objectStore('studyOutbox')
    const old=await req<StudyRow|undefined>(sessions.get(id))
    if(!old||isDeleted(old.payload)||old.pendingDelete)return
    const payload:StudyTombstone={schemaVersion:1,deletedAt}
    if(old.state==='local-only') {
      sessions.put({...old,payload,updatedAt:deletedAt})
      return
    }
    if(old.rev<=0||await req(queue.get(id))) throw new Error('本场尚未确认同步，请先完成同步再删除')
    sessions.put({...old,pendingDelete:true,state:'pending'})
    queue.add({id,owner,gid,baseRev:old.rev,payload,idempotencyKey:studyUuid(),createdAt:deletedAt,state:'pending',attempts:0,nextAttemptAt:0} satisfies StudyOutbox)
  })
}

export async function acquireStudyLease(owner:string,ttl=45_000):Promise<string|null> {
  return transaction(['studyMeta'],'readwrite',async tx=>{
    const store=tx.objectStore('studyMeta'), id=leaseKey(owner), now=Date.now()
    const old=await req<Meta|undefined>(store.get(id))
    if(old?.lease&&Number(old.expiresAt)>now)return null
    const lease=studyUuid()
    store.put({id,lease,expiresAt:now+ttl} satisfies Meta)
    return lease
  })
}
export async function renewStudyLease(owner:string,lease:string,ttl=45_000):Promise<boolean> {
  return transaction(['studyMeta'],'readwrite',async tx=>{
    if(!await currentLease(tx,owner,lease))return false
    tx.objectStore('studyMeta').put({id:leaseKey(owner),lease,expiresAt:Date.now()+ttl} satisfies Meta)
    return true
  })
}
export async function releaseStudyLease(owner:string,lease:string):Promise<void> {
  await transaction(['studyMeta'],'readwrite',async tx=>{
    const s=tx.objectStore('studyMeta'), id=leaseKey(owner)
    const old=await req<Meta|undefined>(s.get(id))
    if(old?.lease===lease)s.delete(id)
  })
}
export async function studyCursor(owner:string):Promise<string> {
  return transaction(['studyMeta'],'readonly',async tx=>(await req<Meta|undefined>(tx.objectStore('studyMeta').get(cursorKey(owner))))?.cursor??'0')
}

/** Same existing metadata store, independently keyed by owner and entity. Sticky restore pause. */
export async function confirmStudyRestore(owner:string,lease:string,generation:unknown,head?:unknown,reset=false):Promise<boolean>{
  return transaction(['studyMeta'],'readwrite',async tx=>{
    await enforceLease(tx,owner,lease)
    const meta=tx.objectStore('studyMeta'),id=restoreKey(owner)
    const old=await req<Meta|undefined>(meta.get(id))
    if(old?.blocked)return false
    const marker=typeof generation==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(generation)?generation.toLowerCase():undefined
    const cursor=(await req<Meta|undefined>(meta.get(cursorKey(owner))))?.cursor??'0'
    let ahead=false
    if(head!==undefined)try{ahead=cursorOf(cursor)>cursorOf(head)}catch{ahead=true}
    if(reset||ahead||old?.generation&&old.generation!==marker||generation!==undefined&&!marker){
      meta.put({id,generation:old?.generation??marker,blocked:true} satisfies Meta)
      return false
    }
    if(marker&&!old)meta.put({id,generation:marker} satisfies Meta)
    return true
  })
}
function cursorOf(value:unknown):bigint {
  if((typeof value==='number'&&!Number.isSafeInteger(value))||!/^\d+$/.test(String(value)))throw new Error('无效学习游标')
  return BigInt(String(value))
}
export async function applyStudyPage(owner:string,lease:string,expected:string,changes:StudyChange[],nextCursor:string):Promise<void> {
  // 校验整页；不认识的实体/版本时不推进游标，待升级后重试。
  const next=cursorOf(nextCursor)
  let previous=cursorOf(expected)
  const verified=changes.map(c=>{
    const seq=cursorOf(c.seq)
    if(seq<=previous||seq>next||c.entity!=='calc_session'||!validStudyGid(c.gid)||c.op!=='upsert'||!Number.isSafeInteger(c.rev)||c.rev<1||!Number.isSafeInteger(c.updatedAt)||c.updatedAt<0)throw new Error('无效学习增量')
    previous=seq
    return {...c,payload:clone(assertStudyPayload(c.payload))}
  })
  if(previous!==next)throw new Error('学习增量游标与本页不一致')
  await transaction(stores,'readwrite',async tx=>{
    await enforceLease(tx,owner,lease)
    const meta=tx.objectStore('studyMeta'), id=cursorKey(owner)
    if(((await req<Meta|undefined>(meta.get(id)))?.cursor??'0')!==expected)throw new Error('学习游标已变化')
    const sessions=tx.objectStore('studySessions'), queue=tx.objectStore('studyOutbox')
    for(const c of verified) {
      const rowId=idFor(owner,c.gid)
      const row=await req<StudyRow|undefined>(sessions.get(rowId))
      const outbound=await req<StudyOutbox|undefined>(queue.get(rowId))
      if(row && (row.rev>c.rev || (isDeleted(row.payload)&&!isDeleted(c.payload))))continue
      if(outbound) {
        if(same(outbound.payload,c.payload) || (isDeleted(outbound.payload)&&isDeleted(c.payload))) {
          queue.delete(rowId)
        } else if(isDeleted(c.payload)) {
          // 云端墓碑优先，保留本机异常的待确认创建供定位，不再自动重发。
          queue.put({...outbound,state:'rejected',error:'STUDY_SESSION_DELETED'})
        } else if(isDeleted(outbound.payload)) {
          // 尚未上行的本机删除不能被旧创建恢复成可见。
          continue
        } else if(row && !same(row.payload,c.payload)) {
          queue.put({...outbound,state:'conflict',error:'IMMUTABLE_SESSION'})
          sessions.put({...row,state:'conflict'})
          continue
        }
      }
      if(row && row.rev===c.rev && !isDeleted(c.payload) && row.state==='synced')continue
      sessions.put({id:rowId,owner,gid:c.gid.toLowerCase(),rev:c.rev,updatedAt:c.updatedAt,payload:c.payload,state:'synced'} satisfies StudyRow)
    }
    meta.put({id,cursor:nextCursor} satisfies Meta)
  })
}

export async function applyStudyResult(owner:string,lease:string,item:StudyOutbox,result:StudyPushResult):Promise<void> {
  await transaction(stores,'readwrite',async tx=>{
    await enforceLease(tx,owner,lease)
    const queue=tx.objectStore('studyOutbox'), sessions=tx.objectStore('studySessions')
    const latest=await req<StudyOutbox|undefined>(queue.get(item.id))
    const row=await req<StudyRow|undefined>(sessions.get(item.id))
    if(!latest||latest.idempotencyKey!==item.idempotencyKey)return
    if((result.status==='applied'||result.status==='merged')&&Number.isSafeInteger(result.rev)&&Number(result.rev)>0) {
      queue.delete(item.id)
      if(row) {
        const rev=Number(result.rev)
        if(row.rev<=rev && !(isDeleted(row.payload)&&!isDeleted(item.payload))) sessions.put({...row,rev,payload:item.payload,pendingDelete:false,state:'synced'})
      }
    } else {
      const state=result.status==='conflict'?'conflict':'rejected'
      const error=result.error?.code||((result.status==='conflict')?'REVISION_CONFLICT':'SYNC_REJECTED')
      queue.put({...latest,state,error})
      if(row) sessions.put({...row,state,pendingDelete:false})
    }
  })
}
export async function retryStudyLater(owner:string,lease:string,item:StudyOutbox,error:string,auth=false):Promise<void> {
  await transaction(['studyMeta','studyOutbox'],'readwrite',async tx=>{
    await enforceLease(tx,owner,lease)
    const store=tx.objectStore('studyOutbox')
    const latest=await req<StudyOutbox|undefined>(store.get(item.id))
    if(latest?.idempotencyKey!==item.idempotencyKey)return
    const attempts=latest.attempts+1
    store.put({...latest,attempts,error,nextAttemptAt:auth?0:Date.now()+Math.min(300_000,1000*2**Math.min(8,attempts))})
  })
}
