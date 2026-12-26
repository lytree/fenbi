import {loadServerSession, request, type ServerSession} from './server-api'

interface Entry {key:string; rev:number; value:string|null}
let session:ServerSession|null=null
let editor=false
let scope=''
let prefix=''
const rows=new Map<string,Entry>()
const dirty=new Map<string,Entry>()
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
  el.style.cssText='position:fixed;bottom:8px;left:8px;z-index:10000;background:#75381d;color:white;padding:10px;border-radius:6px'
  el.hidden=!text
  el.textContent=text
}

async function upload(){
  if(!session||!ready)return
  const identity=session
  for(const [key,entry] of dirty){
    assertActive(identity)
    const result=await request<{rev:number}>(identity,'/v1/web-state',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({key:scope+key,value:entry.value,baseRev:entry.rev}),
    })
    assertActive(identity) // account may have switched while the request was in flight
    if(!result.rev)throw new Error('后端未确认写入')
    const current=dirty.get(key)
    if(!current)continue
    current.rev=result.rev
    if(current===entry){
      dirty.delete(key)
      if(editor){
        const saved=localStorage.getItem(prefix+key)
        if(saved&&JSON.parse(saved).value===entry.value)localStorage.removeItem(prefix+key)
      }
    }else if(editor)localStorage.setItem(prefix+key,JSON.stringify(current))
  }
}

export async function flushWebState(){
  if(!session)return
  assertActive(session)
  while(dirty.size){
    if(!ready)throw new Error('当前服务未连接')
    running??=upload().finally(()=>{running=undefined})
    await running
  }
  if(message)report('')
}
function queue(key:string,value:string|null){
  if(session)assertActive(session)
  const entry={key,value,rev:rows.get(key)?.rev??0}
  if(editor)localStorage.setItem(prefix+key,JSON.stringify(entry))
  rows.set(key,entry)
  dirty.set(key,entry)
  void flushWebState().catch(e=>report(String(e)+(editor?' · 暂存未上传':' · 尚未保存，请勿关闭页面')))
}

/** Explicit M4 takeover: replace only the confirmed exam draft in this active learning space. */
export async function adoptConfirmedExamDraft(identity:ServerSession,key:string,value:string,rev:number){
  if(!session||editor||session.token!==identity.token||session.baseUrl!==identity.baseUrl||(session.accountId||session.identifier)!==(identity.accountId||identity.identifier)||!key.startsWith('exam:'))throw Error('学习空间已切换')
  assertActive(session)
  if(running)await running.catch(()=>{})
  assertActive(session)
  dirty.delete(key);rows.set(key,{key,value,rev})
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
        for(const row of data){
          if(!row.key.startsWith(scope))continue
          const key=row.key.slice(scope.length)
          if(!dirty.has(key))rows.set(key,{...row,key})
        }
        ready=true
      }
      await flushWebState()
      report('')
    }catch(e){report(String(e)+(editor?' · 未确认的编辑保留在本机':' · 请检查本机服务'))}
  }
  window.addEventListener('online',connect)
  window.addEventListener('beforeunload',event=>{if(dirty.size&&!editor){event.preventDefault();event.returnValue=''}})
  window.setInterval(()=>{if(dirty.size||!ready)void connect()},30000)
  await connect()
}
