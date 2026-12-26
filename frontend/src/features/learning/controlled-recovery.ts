import {request,type ServerSession} from '../../shared/api/server-api'
import {recoveryWebStatePending,recoveryWebStateSnapshot} from '../../shared/api/web-state'
import {activeStudyRequest,studyOwner} from './study-space'
import {ownerKey} from './offline-db'
import {readLegacyStore} from './legacy-migration'
import {acceptControlledRecovery,pendingStudyRequests,recoveryLocalPending,recoveryWitness,RECOVERY_ENTITIES,sha256Text,type RecoveryPending} from './study-recovery'

type Entity=typeof RECOVERY_ENTITIES[number]
export type RecoveryHeads=Record<Entity,string>
export interface RecoveryCapture {generation:string;heads:RecoveryHeads;oldGeneration:string}
type Change={seq:string|number;entity:string;gid:string;rev:number;op:string;updatedAt:number;payload:unknown}
type Page={changes:Change[];nextCursor:string;headCursor:string;restoreGeneration:string;hasMore:boolean;cursorAhead:boolean;resetRequired:boolean}
type LegacyRow={id?:string;owner?:string;state?:string;status?:string;syncState?:string;pendingDelete?:boolean}
type Legacy={rows:Record<string,LegacyRow[]>;pending:number}
export interface RecoveryInspection extends RecoveryCapture {pending:RecoveryPending[];journalPending:number;legacyPending:number;webPending:number;receiptStates:Record<string,string>;flows?:Record<Entity,number>}
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v)
const cursor=(v:unknown):bigint=>{if(typeof v==='number'&&!Number.isSafeInteger(v)||!/^\d+$/.test(String(v)))throw Error('学习流游标无效');return BigInt(String(v))}
const same=(a:RecoveryCapture,b:RecoveryCapture)=>a.generation===b.generation&&a.oldGeneration===b.oldGeneration&&RECOVERY_ENTITIES.every(e=>a.heads[e]===b.heads[e])
const clean=(i:RecoveryInspection)=>!i.pending.length&&!i.journalPending&&!i.legacyPending&&!i.webPending
const known=(g:unknown):g is Record<string,unknown>=>!!g&&typeof g==='object'&&!Array.isArray(g)
export function readRecoveryCapture(session:ServerSession,value:unknown):RecoveryCapture{
  const w=recoveryWitness(session),f=(value as {studyFeatures?:Record<string,unknown>})?.studyFeatures
  if(!w?.blocked||!f||f.controlledRecovery!==true||f.scope!=='study-v1'||f.entityFilter!==true||!uuid(f.restoreGeneration)||!Array.isArray(f.entities)||!known(f.entityHeads)||
    !Array.isArray(f.schemaVersions)||!f.schemaVersions.includes(1)||!known(f.entityVersions)||
    !RECOVERY_ENTITIES.every(e=>(f.entities as unknown[]).includes(e)&&Array.isArray((f.entityVersions as Record<string,unknown>)[e])&&((f.entityVersions as Record<string,number[]>)[e]??[]).includes(1)))throw Error('该中心未开放受控恢复，或学习流能力尚未完整确认')
  const heads={} as RecoveryHeads
  for(const e of RECOVERY_ENTITIES){const raw=f.entityHeads[e];if(typeof raw!=='string')throw Error('服务未确认五类学习流游标');heads[e]=cursor(raw).toString()}
  return {generation:f.restoreGeneration.toLowerCase(),heads,oldGeneration:w.generation}
}
/** Read only owner-specific existing legacy stores, after explicit authorization. Does not open a new active business database. */
async function readLegacy(session:ServerSession):Promise<Legacy>{
  const owner=studyOwner(session),recordOwner=ownerKey({baseUrl:session.baseUrl,account:session.identifier})
  if(typeof indexedDB==='undefined')throw Error('无法确认旧库是否存在')
  if(typeof indexedDB.databases==='function'&&!(await indexedDB.databases()).some(db=>db.name==='qbank-offline'))return {rows:{},pending:0}
  const rows:Record<string,LegacyRow[]>={}
  for(const store of ['studySessions','studyOutbox','studyMeta','records','outbox','tombstones']){
    const values=await readLegacyStore<LegacyRow>('qbank-offline',store)
    rows[store]=values.filter(r=>r.owner===owner||r.owner===recordOwner||store==='studyMeta'&&(r.id?.startsWith(JSON.stringify([owner]).slice(0,-1)+',')??false))
  }
  const pending=(rows.studyOutbox?.length||0)+(rows.outbox||[]).filter(r=>r.status!=='synced').length+
    (rows.studySessions||[]).filter(r=>r.pendingDelete||['pending','conflict','rejected'].includes(r.state||'')).length+
    (rows.records||[]).filter(r=>['pending','syncing','failed','conflict'].includes(r.syncState||'')).length
  return {rows,pending}
}
export class ControlledStudyRecovery {
  private readonly owner:string
  private capture?:RecoveryCapture
  private protectedBackup?:{body:string;hash:string;legacyHash:string}
  private verified=false
  private cancelled=false
  constructor(private readonly session:ServerSession){this.owner=studyOwner(session)}
  cancel(){this.cancelled=true;this.capture=undefined;this.protectedBackup=undefined;this.verified=false}
  private active(){if(this.cancelled||!activeStudyRequest(this.session,this.owner))throw Error('恢复已取消或账号已变化，原暂停保留')}
  private async status(){this.active();const r=await request<unknown>(this.session,'/v1/sync/status');this.active();return readRecoveryCapture(this.session,r)}
  private async call<T>(path:string,init?:RequestInit){this.active();const r=await request<T>(this.session,path,init);this.active();return r}
  private async inspect(c:RecoveryCapture,legacy:Legacy):Promise<RecoveryInspection>{
    const pending=pendingStudyRequests(this.session),receiptStates:Record<string,string>={}
    for(const p of pending){
      if(!p.key||!p.requestHash){receiptStates[p.id]='缺少可查询回执标识';continue}
      try{
        const r=await this.call<{status:string}>('/v1/sync/recovery/receipt',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({generation:p.generation,key:p.key,requestHash:p.requestHash})})
        receiptStates[p.id]=['matched','missing','mismatch','generation_changed'].includes(r.status)?r.status:'回执尚未确认'
      }catch{this.active();receiptStates[p.id]='回执尚未确认'}
    }
    const journals=await this.call<{key:string;value:string|null}[]>('/v1/web-state')
    if(!Array.isArray(journals))throw Error('控时日志未确认')
    const journalPending=journals.filter(j=>{
      if(!j.key.startsWith('learn:pace-submit:')||!j.value)return false
      try{return JSON.parse(j.value)?.state!=='done'}catch{return true}
    }).length
    return {...c,pending,receiptStates,journalPending,legacyPending:legacy.pending,webPending:recoveryWebStatePending(this.session)+recoveryLocalPending(this.session)}
  }
  async inspectOnly(legacyConsent:boolean){
    this.active();if(!legacyConsent)throw Error('需明确授权只读检查旧库和待发记录')
    this.capture=undefined;this.protectedBackup=undefined;this.verified=false
    const c=await this.status(),legacy=await readLegacy(this.session);this.active()
    const i=await this.inspect(c,legacy)
    if(!same(c,await this.status()))throw Error('检查期间学习流已变化，需重新检查')
    this.capture=c
    return i
  }
  async makeBackup(legacyConsent:boolean){
    this.active();if(!legacyConsent||!this.capture)throw Error('请先检查当前账号和旧库')
    const c=this.capture,legacy=await readLegacy(this.session)
    let i=await this.inspect(c,legacy)
    if(!same(c,await this.status()))throw Error('中心版本已变化，请重新检查')
    // Backup may be generated even with pending rows, but only clean states can proceed.
    const pkg=await this.call<unknown>('/v1/learning-package')
    if(!known(pkg)||pkg.format!=='qbank-learning-v1')throw Error('服务器学习备份尚未确认')
    const legacyHash=await sha256Text(JSON.stringify(legacy))
    const body=JSON.stringify({format:'qbank-controlled-recovery-v1',owner:this.owner,capture:c,createdAt:Date.now(),pending:i.pending,receiptStates:i.receiptStates,legacy:legacy.rows,unconfirmedWebState:recoveryWebStateSnapshot(this.session),serverLearningPackage:pkg})
    if(!same(c,await this.status()))throw Error('备份期间中心版本已变化')
    const hash=await sha256Text(body);this.active();this.protectedBackup={body,hash,legacyHash};this.verified=false
    return {body,hash,inspection:i}
  }
  async verifyProtection(file:File){
    this.active();const b=this.protectedBackup;if(!b)throw Error('请先生成本次保护备份')
    if(file.size!==new TextEncoder().encode(b.body).length||await sha256Text(await file.text())!==b.hash)throw Error('所选文件不是本次完整保护备份')
    this.active();this.verified=true
  }
  private async previewFlows(c:RecoveryCapture):Promise<Record<Entity,number>>{
    const counts={} as Record<Entity,number>
    for(const entity of RECOVERY_ENTITIES){
      let pos='0',count=0,complete=false
      for(let page=0;page<10000;page++){
        const p=await this.call<Page>('/v1/sync/changes?scope=study-v1&entity='+entity+'&cursor='+pos+'&expand=true&limit=200&recoveryGeneration='+c.generation+'&recoveryHead='+c.heads[entity])
        if(!p||!Array.isArray(p.changes)||p.restoreGeneration!==c.generation||p.headCursor!==c.heads[entity]||p.cursorAhead!==false||p.resetRequired!==false||typeof p.hasMore!=='boolean'||typeof p.nextCursor!=='string')throw Error('学习流预览代际/游标不完整')
        let previous=cursor(pos)
        for(const row of p.changes){
          const seq=cursor(row.seq)
          if(seq<=previous||seq>cursor(c.heads[entity])||row.entity!==entity||typeof row.gid!=='string'||!row.gid||!Number.isSafeInteger(row.rev)||row.rev<1||
             !['upsert','delete'].includes(row.op)||!known(row.payload)||row.payload.schemaVersion!==1)throw Error('学习流存在不完整历史快照或未知版本')
          previous=seq;count++
        }
        if(cursor(p.nextCursor)!==previous||p.hasMore&&p.nextCursor===pos)throw Error('学习流游标未完整推进')
        pos=p.nextCursor
        if(!p.hasMore){if(pos!==c.heads[entity])throw Error('学习流未达到已捕获头');complete=true;break}
      }
      if(!complete)throw Error('学习流页数上限，仍保持暂停')
      counts[entity]=count
    }
    if(!same(c,await this.status()))throw Error('学习流预览期间恢复代际或头发生变化')
    return counts
  }
  async preview(){
    this.active();if(!this.verified||!this.protectedBackup||!this.capture)throw Error('请先独立保存并重新选择保护备份')
    const legacy=await readLegacy(this.session),i=await this.inspect(this.capture,legacy)
    if(!clean(i)||await sha256Text(JSON.stringify(legacy))!==this.protectedBackup.legacyHash)throw Error('仍有待发、冲突、未确认日志或旧库变化，保持只读暂停')
    return {...i,flows:await this.previewFlows(this.capture)}
  }
  async finish(confirmed:boolean){
    this.active();if(!confirmed)throw Error('未明确确认，暂停保留')
    if(!navigator.locks)throw Error('当前浏览器不能保证跨标签恢复互斥，保持暂停')
    return navigator.locks.request('qbank-study-recovery:'+this.owner,{mode:'exclusive',ifAvailable:true},async lock=>{
      if(!lock)throw Error('其他页面正在核对恢复，暂停保留')
      const result=await this.preview()
      const c=this.capture!,b=this.protectedBackup!
      const legacy=await readLegacy(this.session),i=await this.inspect(c,legacy)
      if(!clean(i)||await sha256Text(JSON.stringify(legacy))!==b.legacyHash||!same(c,await this.status()))throw Error('最终核对失败，暂停保留')
      this.active()
      acceptControlledRecovery(this.session,c.oldGeneration,c.generation,c.heads,b.hash)
      this.cancel();return result
    })
  }
}