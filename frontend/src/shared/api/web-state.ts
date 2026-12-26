import {assertStudyRecovery,recoveryWitness} from '../../features/learning/study-recovery'
import {loadServerSession, request, type ServerSession} from './server-api'

interface Entry {key:string; rev:number; value:string|null; baseValue?:string|null}
let session:ServerSession|null=null
let editor=false
let scope=''
let prefix=''
const rows=new Map<string,Entry>()
const dirty=new Map<string,Entry>()
export interface WebStateConflict {key:string;local:Entry;remote:Entry|null}
const conflicts=new Map<string,WebStateConflict>()
let running:Promise<void>|undefined
let ready=false
let message=''
export const backendStorage=()=>session!==null
function activeIdentity(identity:ServerSession){
  const current=loadServerSession()
  return current?.token===identity.token && current.baseUrl===identity.baseUrl &&
    (current.accountId||current.identifier)===(identity.accountId||identity.identifier) && session===identity
}
function assertActive(identity:ServerSession){
  if(!activeIdentity(identity))throw new Error('学习空间已切换，请重新加载；旧页面数据不会写入当前账号')
}

function report(text:string){
  message=text
  const id='backend-storage-status'
  const el=document.getElementById(id)||document.body.appendChild(document.createElement('div'))
  el.id=id
  el.setAttribute('role','alert')
  el.style.cssText='position:fixed;bottom:8px;left:8px;z-index:10000;background:var(--warning-bg);color:var(--warning-text);border:1px solid var(--warning-border);padding:10px;border-radius:6px'
  el.hidden=!text
  el.textContent=text
}

async function upload(){
  if(!session||!ready)return
  const identity=session
  let failure:unknown
  for(const [key,entry] of [...dirty]){
    assertActive(identity)
    if(conflicts.has(key))continue
    try{
      if(!editor&&recoveryWitness(identity))await assertStudyRecovery(identity)
      let ownership:Record<string,unknown>={}
      if(!editor&&key.startsWith('exam:')&&(entry.value??entry.baseValue)){
        try{const parsed=JSON.parse((entry.value??entry.baseValue)!);if(parsed?.paceWriterId&&Number.isSafeInteger(parsed.paceTakeoverVersion))ownership={writerId:parsed.paceWriterId,takeoverVersion:parsed.paceTakeoverVersion}}catch{/* old unmanaged draft; server validates managed ownership */}
      }
      const result=await request<{rev:number}>(identity,'/v1/web-state',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({key:scope+key,value:entry.value,baseRev:entry.rev,...ownership}),
      })
      assertActive(identity)
      if(!result.rev)throw new Error('后端未确认写入')
      const current=dirty.get(key)
      if(!current)continue
      current.rev=result.rev
      current.baseValue=entry.value
      if(current===entry){
        dirty.delete(key)
        if(editor){
          const saved=localStorage.getItem(prefix+key)
          if(saved&&JSON.parse(saved).value===entry.value)localStorage.removeItem(prefix+key)
        }
      }else if(editor)localStorage.setItem(prefix+key,JSON.stringify(current))
    }catch(error){
      assertActive(identity)
      if((error as {status?:number})?.status===409){
        // Keep exact local value/base revision and remote value separately. Never re-send a known conflict.
        let remote:Entry|null=null
        try{const all=await request<Entry[]>(identity,'/v1/web-state?key='+encodeURIComponent(scope+key));assertActive(identity);remote=all.find(r=>r.key===scope+key)||null}catch{/* remote unavailable remains explicit */}
        const latest=dirty.get(key)||entry
        conflicts.set(key,{key,local:{...latest},remote});dirty.delete(key)
        continue
      }
      failure??=error
    }
  }
  if(failure)throw failure
}
export function getWebStateConflict(key:string):WebStateConflict|undefined {
  if(session)assertActive(session)
  const c=conflicts.get(key)
  return c?JSON.parse(JSON.stringify(c)):undefined
}
export function listWebStateConflicts():WebStateConflict[] {return Array.from(conflicts.keys(),key=>getWebStateConflict(key)!)}
export async function flushWebState(key?:string){
  if(!session)return
  assertActive(session)
  while(dirty.size){
    if(!ready)throw new Error('当前服务未连接')
    running??=upload().finally(()=>{running=undefined})
    try{await running}catch(error){if(!key||dirty.has(key))throw error}
    if(key&&!dirty.has(key))break
  }
  if(key&&conflicts.has(key))throw Object.assign(new Error('该键已冲突，原本地草稿和服务端版本均保留；其他键不受影响'),{status:409,conflict:getWebStateConflict(key)})
  if(conflicts.size)report('有 '+conflicts.size+' 个状态键冲突，原本地草稿已保留；其他键可继续保存。')
  else if(message)report('')
}
function queue(key:string,value:string|null){
  if(session)assertActive(session)
  const existing=dirty.get(key)||conflicts.get(key)?.local
  const entry={key,value,rev:existing?.rev??rows.get(key)?.rev??0,baseValue:existing?existing.baseValue??null:rows.get(key)?.value??null}
  if(editor)localStorage.setItem(prefix+key,JSON.stringify(entry))
  rows.set(key,entry)
  const conflict=conflicts.get(key)
  if(conflict){conflict.local={...entry,rev:conflict.local.rev};return}
  dirty.set(key,entry)
  void flushWebState(key).catch(e=>report(String(e)+(editor?' · 暂存未上传':' · 尚未保存，请勿关闭页面')))
}

/** Explicit M4 takeover: replace only the confirmed exam draft in this active learning space. */
export async function adoptConfirmedExamDraft(identity:ServerSession,key:string,value:string,rev:number){
  if(!session||editor||session.token!==identity.token||session.baseUrl!==identity.baseUrl||(session.accountId||session.identifier)!==(identity.accountId||identity.identifier)||!key.startsWith('exam:'))throw Error('学习空间已切换')
  assertActive(session)
  if(running)await running.catch(()=>{})
  assertActive(session)
  dirty.delete(key);conflicts.delete(key);rows.set(key,{key,value,rev})
}

export const webState={
  getItem(key:string){return session?(activeIdentity(session)?rows.get(key)?.value??null:null):localStorage.getItem(key)},
  setItem(key:string,value:string){if(!session)localStorage.setItem(key,value);else{assertActive(session);if(rows.get(key)?.value!==value)queue(key,value)}},
  removeItem(key:string){if(!session)localStorage.removeItem(key);else{assertActive(session);if(rows.get(key)?.value!=null)queue(key,null)}},
  keys(){return session?(activeIdentity(session)?[...rows.keys()].filter(k=>rows.get(k)?.value!=null):[]):Object.keys(localStorage)}
}

export async function initWebState(identity:ServerSession,allowStaging:boolean){
  if(session){
    if(session===identity && ready)return
    throw new Error('账号状态已初始化，请重新加载页面以切换学习空间')
  }
  session=identity
  assertActive(identity)
  editor=allowStaging
  scope=editor?'editor:':'learn:'
  prefix='pending-web:'+JSON.stringify([identity.baseUrl,identity.accountId||identity.identifier])+':'
  if(editor)for(const key of Object.keys(localStorage).filter(k=>k.startsWith(prefix))){
    const row=JSON.parse(localStorage.getItem(key)!) as Entry
    if(prefix+row.key===key){rows.set(row.key,row);dirty.set(row.key,row)}
  }
  const connect=async()=>{
    try{
      if(!ready){
        assertActive(identity)
        const data=await request<Entry[]>(identity,'/v1/web-state')
        assertActive(identity)
        const remoteKeys=new Set<string>()
        for(const row of data){
          if(!row.key.startsWith(scope))continue
          const key=row.key.slice(scope.length);remoteKeys.add(key)
          const staged=dirty.get(key)
          if(!staged)rows.set(key,{...row,key})
          else if(staged.rev!==row.rev){conflicts.set(key,{key,local:{...staged},remote:{...row,key}});dirty.delete(key)}
        }
        for(const [key,staged] of [...dirty])if(staged.rev>0&&!remoteKeys.has(key)){
          conflicts.set(key,{key,local:{...staged},remote:null});dirty.delete(key)
        }
        ready=true
      }
      await flushWebState()
      if(!conflicts.size)report('')
    }catch(e){report(String(e)+(editor?' · 未确认的编辑保留在本机':' · 请检查本机服务'))}
  }
  window.addEventListener('online',connect)
  window.addEventListener('beforeunload',event=>{if((dirty.size||conflicts.size)&&!editor){event.preventDefault();event.returnValue=''}})
  window.setInterval(()=>{if(dirty.size||!ready)void connect()},30000)
  await connect()
}

export function recoveryWebStatePending(identity:ServerSession){return session&&session.token===identity.token&&session.baseUrl===identity.baseUrl?dirty.size+conflicts.size:0}

/** Independent recovery protection file only: no network flush or browser business persistence. */
export function recoveryWebStateSnapshot(identity:ServerSession){
  if(!session||session.token!==identity.token||session.baseUrl!==identity.baseUrl)return {dirty:[],conflicts:[]}
  assertActive(session)
  return JSON.parse(JSON.stringify({dirty:[...dirty.values()],conflicts:[...conflicts.values()]}))
}