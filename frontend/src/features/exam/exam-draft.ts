import {webState,backendStorage,flushWebState} from '../../shared/api/web-state'
/**
 * Web 会话草稿：IndexedDB 按 `clientSessionId` 保存结构化答案与位置。
 *
 * localStorage 只放一个「最近会话」指针（小、同步可读）；真正的答案不进 localStorage，
 * 避免 5MB 配额被长文撑爆。存储不可用/配额不足时抛错，由界面明确提示导出。
 */
import type { ExamResponse } from './exam'
import type {GapScratch} from './seven-gaps'
import {loadServerSession} from '../../shared/api/server-api'
import type { Question } from '../../types'

const DB_NAME = 'qbank-exam'
const DB_VERSION = 2
const STORE = 'drafts'
const GAP_STORE='gap-scratch'
const POINTER_PREFIX = 'qbank.exam.last.'

export interface DraftQuestionIdentity {
  uid: number
  gid: string
}

export interface ExamDraft {
  sessionId: string
  paperGid: string
  sheetKey: string
  title: string
  startedAt: number
  answers: Record<number, ExamResponse>
  /** Local-only reading/elimination hints, never part of answer payload. */
  gapDrafts?: Record<string,GapScratch>
  position: number
  updatedAt: number
  /** 题集与本地 uid 的对应关系；新草稿用于防止重载后答案串题。 */
  questionIdentities?: DraftQuestionIdentity[]
  deletedAt?: number
  questionGids?: string[]
  questions?: Question[]
  /** 最后一次确认仍在作答的时间，恢复时排除离开页面的间隔。 */
  submissionFrozen?:boolean
  frozenMarked?:number[]
  paceWriterId?: string
  paceTakeoverVersion?: number
  activeAt?: number
  elapsedSec?: number
}

export function newSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `web:${crypto.randomUUID()}`
  }
  return `web:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function draftPointerKey(paperGid: string, sheetKey: string): string {
  return `${POINTER_PREFIX}${paperGid || 'local'}.${sheetKey || 'sheet'}`
}

export function readDraftPointer(paperGid: string, sheetKey: string): string {
  try {
    return webState.getItem(draftPointerKey(paperGid, sheetKey)) ?? ''
  } catch {
    return ''
  }
}

export function writeDraftPointer(paperGid: string, sheetKey: string, sessionId: string): void {
  try {
    webState.setItem(draftPointerKey(paperGid, sheetKey), sessionId)
  } catch {
    // 指针写不了不影响本次作答；IndexedDB 保存失败会单独提示。
  }
}

export function clearDraftPointer(paperGid: string, sheetKey: string): void {
  try {
    webState.removeItem(draftPointerKey(paperGid, sheetKey))
  } catch {
    /* ignore */
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前浏览器不支持 IndexedDB，无法保存草稿'))
      return
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'sessionId' })
      if(!db.objectStoreNames.contains(GAP_STORE))db.createObjectStore(GAP_STORE,{keyPath:'sessionId'})
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('打开 IndexedDB 失败'))
    req.onblocked = () => reject(new Error('IndexedDB 被其他标签页占用'))
  })
}

const paceLeases=new Map<string,{paceWriterId:string;paceTakeoverVersion:number}>()
export function setExamPaceLease(sessionId:string,writerId:string,version:number){paceLeases.set(sessionId,{paceWriterId:writerId,paceTakeoverVersion:version})}
export function examPaceLease(sessionId:string){return paceLeases.get(sessionId)}
type GapOnly={sessionId:string;paperGid:string;sheetKey:string;gapDrafts:NonNullable<ExamDraft['gapDrafts']>}
function gapLocalKey(sessionId:string){const owner=loadServerSession();if(!owner?.baseUrl||!owner.accountId)throw new Error('无法确认排除草稿所属账号');return JSON.stringify([owner.baseUrl,owner.accountId,sessionId])}
async function saveGapOnly(draft:ExamDraft){const db=await openDb();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction(GAP_STORE,'readwrite'),store=tx.objectStore(GAP_STORE);if(draft.gapDrafts&&Object.keys(draft.gapDrafts).length)store.put({sessionId:gapLocalKey(draft.sessionId),paperGid:draft.paperGid,sheetKey:draft.sheetKey,gapDrafts:draft.gapDrafts} as GapOnly);else store.delete(gapLocalKey(draft.sessionId));tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error)})}finally{db.close()}}
async function readGapOnly(sessionId:string):Promise<GapOnly|null>{const db=await openDb();try{return await new Promise((resolve,reject)=>{const r=db.transaction(GAP_STORE,'readonly').objectStore(GAP_STORE).get(gapLocalKey(sessionId));r.onsuccess=()=>resolve(r.result??null);r.onerror=()=>reject(r.error)})}finally{db.close()}}
export async function saveDraft(draft: ExamDraft): Promise<void> {
  const lease=examPaceLease(draft.sessionId)
  if(lease)draft={...draft,...lease}
  if(backendStorage()){
    // The desktop/strict backend mirrors exam drafts; never send elimination hints to that store.
    if(draft.gapDrafts&&Object.keys(draft.gapDrafts).length)await saveGapOnly(draft)
    const {gapDrafts:_,...answerDraft}=draft
    webState.setItem('exam:'+draft.sessionId,JSON.stringify(answerDraft))
    return flushWebState('exam:'+draft.sessionId)
  }
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(draft)
    // put 请求成功后事务仍可能中止，等提交完成才能向答题页报告保存成功。
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('草稿保存失败'))
    tx.onabort = () => reject(tx.error ?? new Error('草稿保存失败（可能空间不足）'))
  }).finally(() => db.close())
}

export async function loadDraft(sessionId: string): Promise<ExamDraft | null> {
  if (!sessionId) return null
  if(backendStorage()){const draft=JSON.parse(webState.getItem('exam:'+sessionId)||'null') as ExamDraft|null;if(!draft)return null;delete draft.gapDrafts;const local=await readGapOnly(sessionId).catch(()=>null);if(local&&local.paperGid===draft.paperGid&&local.sheetKey===draft.sheetKey)draft.gapDrafts=local.gapDrafts;return draft}
  const db = await openDb()
  return new Promise<ExamDraft | null>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly')
    const req = tx.objectStore(STORE).get(sessionId)
    req.onsuccess = () => resolve(req.result?.deletedAt ? null : req.result ?? null)
    req.onerror = () => reject(req.error ?? new Error('读取草稿失败'))
  }).finally(() => db.close())
}

export async function deleteDraft(sessionId: string): Promise<void> {
  if (!sessionId) return
  if(backendStorage()){webState.removeItem('exam:'+sessionId);await saveGapOnly({sessionId,paperGid:'',sheetKey:'',gapDrafts:{}} as ExamDraft).catch(()=>undefined);return flushWebState('exam:'+sessionId)}
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    const req = store.get(sessionId)
    req.onsuccess = () => {
      // 保留删除时间，让 loadDraft 即使拿到旧会话指针也不会恢复已删除的作答。
      if (req.result) store.put({ ...req.result, deletedAt: Date.now() })
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('删除草稿失败'))
  }).finally(() => db.close())
}

/** 旧草稿尚无账号分区，此处仅显示当前来源未完成草稿的数量，不读取内容到 UI。 */
export async function countUnsubmittedDrafts():Promise<number>{
  if(backendStorage())return webState.keys().filter(k=>k.startsWith('exam:')).length
  const db=await openDb()
  try {
    return await new Promise<number>((resolve,reject)=>{
      const tx=db.transaction(STORE,'readonly'), req=tx.objectStore(STORE).openCursor()
      let count=0
      req.onsuccess=()=>{const cursor=req.result;if(!cursor)return;if(!cursor.value?.deletedAt)count++;cursor.continue()}
      tx.oncomplete=()=>resolve(count)
      tx.onerror=()=>reject(tx.error??new Error('无法读取待提交草稿数'))
      tx.onabort=()=>reject(tx.error??new Error('草稿检查中止'))
    })
  }finally{db.close()}
}
