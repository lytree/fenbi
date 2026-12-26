import {draftPointerKey,type ExamDraft} from '../exam/exam-draft'
import {ownerKey,type OfflineRecord,type OutboxItem,type RecordTombstone} from './offline-db'
import type {StudyRow} from './study-db'
import {studyOwner} from './study-space'
import {portableRecord} from './record-backup'
import type {ServerSession} from '../../shared/api/server-api'

export async function readLegacyStore<T>(name:string,store:string):Promise<T[]>{
  const db=await new Promise<IDBDatabase|null>((resolve,reject)=>{
    const open=indexedDB.open(name)
    open.onupgradeneeded=()=>{open.transaction?.abort();resolve(null)}
    open.onerror=()=>reject(open.error)
    open.onsuccess=()=>resolve(open.result)
  })
  if(!db)return []
  try{
    if(!db.objectStoreNames.contains(store))return []
    return await new Promise<T[]>((resolve,reject)=>{
      const query=db.transaction(store,'readonly').objectStore(store).getAll()
      query.onsuccess=()=>resolve(query.result)
      query.onerror=()=>reject(query.error)
    })
  }finally{db.close()}
}

// 仅由用户显式启动。旧库只读，旧删除队列不向新服务发送删除指令。
export async function legacyPackage(session:ServerSession){
  const owner=ownerKey({baseUrl:session.baseUrl,account:session.identifier})
  const owned=async<T extends {owner:string}>(store:string)=>
    (await readLegacyStore<T>('qbank-offline',store)).filter(row=>row.owner===owner)
  const hidden=new Set((await owned<RecordTombstone>('tombstones')).map(t=>t.gid))
  const items:{entity:string;gid:string;payload:unknown}[]=[]
  const add=(entity:string,gid:string,payload:unknown)=>items.push({entity,gid,payload})
  for(const row of await owned<OfflineRecord>('records')){
    if(hidden.has(row.gid))continue
    const record=portableRecord(row)
    add('record',row.gid,record)
    for(const answer of record.answers as Record<string,unknown>[])
      add('record_answer',String(answer.questionGid),{...answer,recordGid:row.gid})
  }
  for(const row of await owned<OutboxItem>('outbox')){
    if(row.status==='synced'||row.op==='delete'||hidden.has(String(row.recordGid||row.payload.recordGid)))continue
    if(['favorite','note','review_event','draft_answer','record_item'].includes(row.entity))
      add(row.entity,row.gid,row.payload)
  }
  for(const row of await readLegacyStore<StudyRow>('qbank-offline','studySessions')){
    if(row.owner===studyOwner(session)&&!row.pendingDelete&&!('deletedAt' in row.payload))
      add('calc_session',row.gid,row.payload)
  }
  const drafts=(await readLegacyStore<ExamDraft>('qbank-exam','drafts')).filter(d=>!d.deletedAt).sort((a,b)=>b.updatedAt-a.updatedAt)
  const pointers=new Set<string>()
  for(const draft of drafts){
    if(!confirm('旧草稿未记录账号。确认「'+draft.title+'」('+new Date(draft.updatedAt).toLocaleString()+') 属于 '+session.identifier+' 并迁移？'))continue
    add('web_state','learn:exam:'+draft.sessionId,{value:JSON.stringify(draft)})
    const key=draftPointerKey(draft.paperGid,draft.sheetKey)
    if(!pointers.has(key))add('web_state','learn:'+key,{value:draft.sessionId})
    pointers.add(key)
  }
  if(!items.length)throw new Error('未找到当前账号可迁移的旧数据')
  return JSON.stringify({format:'qbank-learning-v1',items})
}
