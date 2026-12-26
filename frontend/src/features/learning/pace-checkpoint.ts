import {assertStudyRecovery} from './study-recovery'
import {PaceTimer,paceWarning,type PaceCheckpoint,type PaceTarget} from '@fenbi/contracts/pace-timer'
import {activeStudyRequest,studyOwner} from './study-space'
import {request,type ServerSession} from '../../shared/api/server-api'

export interface PaceSection {key:string;name:string;budgetSec:number}
export interface FrozenPaceProfile {schemaVersion:1;name:string;warningSec:number;sections:PaceSection[];profileGid?:string;profileRev?:number}
export interface PacePosition {position:number;questionGid:string;sectionKey:string}
export type PaceReminders=Record<string,{warning:boolean;zero:boolean}>
export interface PaceDraftSnapshot {
  schemaVersion:1
  sessionId:string
  draftVersion:number
  writerId:string
  profileSnapshot:FrozenPaceProfile
  questionMap:PacePosition[]
  checkpoint:PaceCheckpoint
  reminders:PaceReminders
}
export interface PaceStored {rev:number;value:PaceDraftSnapshot}
export interface PaceCheckpointStore {
  read():Promise<PaceStored|null>
  write(baseRev:number,value:PaceDraftSnapshot):Promise<number>
}

const clone=<T>(x:T):T=>JSON.parse(JSON.stringify(x)) as T
const integer=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0
function validateDraft(v:PaceDraftSnapshot,sessionId:string){
  if(!v||v.schemaVersion!==1||v.sessionId!==sessionId||!v.writerId||!integer(v.draftVersion)||!v.profileSnapshot||
    !Array.isArray(v.profileSnapshot.sections)||!Array.isArray(v.questionMap)||!v.reminders||!v.checkpoint)throw new Error('控时草稿无效')
  const sections=new Set(v.profileSnapshot.sections.map(s=>s.key))
  if(!v.questionMap.length || v.questionMap.some((p,i)=>p.position!==i||!p.questionGid||!sections.has(p.sectionKey)))
    throw new Error('控时草稿题序已变化')
  new PaceTimer(v.checkpoint) // reject malformed or negative duration, never repair silently.
}
export function servicePaceCheckpointStore(session:ServerSession,sessionId:string):PaceCheckpointStore{
  if(!session.accountId||!sessionId||sessionId.length>160)throw new Error('学习空间或场次无效')
  const owner=studyOwner(session), key='learn:pace:'+sessionId
  const active=()=>{if(!activeStudyRequest(session,owner))throw new Error('学习空间已切换')}
  return {
    async read(){
      active()
      const rows=await request<{key:string;rev:number;value:string|null}[]>(session,'/v1/web-state')
      active()
      const row=rows.find(r=>r.key===key)
      if(!row||row.value===null)return null
      const value=JSON.parse(row.value) as PaceDraftSnapshot
      validateDraft(value,sessionId)
      if(!integer(row.rev)||row.rev<1)throw new Error('控时草稿版本错误')
      return {rev:row.rev,value}
    },
    async write(baseRev,value){
      active()
      await assertStudyRecovery(session)
      const answer=await request<{rev:number}>(session,'/v1/web-state',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key,baseRev,value:JSON.stringify(value)})
      })
      active()
      if(!integer(answer.rev)||answer.rev<1)throw new Error('控时检查点尚未确认')
      return answer.rev
    }
  }
}

/** M4 groundwork. Host must bind navigation/page visibility, render conflicts, and invoke checkpoint every 5s.
 * No timer state is stored in browser storage; only the same-origin service confirms a checkpoint. */
export class PaceCheckpointController {
  private timer:PaceTimer|null=null
  private record:PaceStored|null=null
  private pending:{baseRev:number;value:PaceDraftSnapshot}|null=null
  private inflight:Promise<void>|null=null
  private target:PaceTarget=null
  readonly writerId:string
  status:'closed'|'readonly'|'ready'|'unconfirmed'|'conflict'='closed'
  error=''
  constructor(private readonly store:PaceCheckpointStore,private readonly sessionId:string,writerId:string,
    private readonly clock:()=>number=()=>performance.now(),private readonly active:()=>boolean=()=>true){
    if(!writerId||!sessionId)throw new Error('missing pace identity')
    this.writerId=writerId
  }
  get current(){return this.record?clone(this.record):null}
  get unconfirmed(){return this.pending?clone(this.pending.value):null}
  private guard(){
    if(!this.active())throw new Error('学习空间已切换')
  }
  async open(initial:Omit<PaceDraftSnapshot,'schemaVersion'|'sessionId'|'writerId'>,takeover=false){
    this.guard()
    this.target=null
    const remote=await this.store.read()
    this.guard()
    if(remote){
      validateDraft(remote.value,this.sessionId)
      this.record=clone(remote)
      this.timer=new PaceTimer(remote.value.checkpoint)
      if(remote.value.writerId!==this.writerId&&!takeover){this.status='readonly';return}
      if(remote.value.draftVersion>initial.draftVersion || (remote.value.draftVersion<initial.draftVersion&&!takeover)){this.status='readonly';throw new Error('考试草稿版本已变化，请重新加载')}
      // Restore the remote frozen mapping; never replace it with today's template on takeover.
      if(JSON.stringify(remote.value.questionMap)!==JSON.stringify(initial.questionMap)){
        this.status='readonly';throw new Error('考试题序已变化，不能接管这个检查点')
      }
      if(remote.value.writerId===this.writerId&&remote.value.draftVersion===initial.draftVersion){this.status='ready';return}
      this.pending={baseRev:remote.rev,value:{...clone(remote.value),writerId:this.writerId,draftVersion:initial.draftVersion}}
    }else{
      const value:PaceDraftSnapshot={...clone(initial),schemaVersion:1,sessionId:this.sessionId,writerId:this.writerId}
      validateDraft(value,this.sessionId)
      this.timer=new PaceTimer(value.checkpoint)
      this.pending={baseRev:0,value}
    }
    await this.flush()
  }
  private writable(){
    this.guard()
    if(this.status!=='ready'&&this.status!=='unconfirmed')throw new Error('当前页面没有控时写入权限')
    if(!this.record||this.record.value.writerId!==this.writerId||!this.timer)throw new Error('控时尚未确认初始化')
  }
  transition(target:PaceTarget){
    this.writable()
    if(typeof target==='number'&&!this.record!.value.questionMap.some(p=>p.position===target))throw new Error('未知题序')
    if(this.target===target)return
    this.timer!.transition(target,this.clock());this.target=target
  }
  snapshot(){
    this.guard()
    if(!this.timer)throw new Error('尚无控时检查点')
    return this.timer.snapshot(this.clock())
  }
  /** Host calls after a confirmed pause/exit. Stop this tab; remote writer remains for explicit takeover. */
  release(){
    this.timer?.transition(null,this.clock())
    this.target=null
    if(this.status==='ready')this.status='readonly'
  }
  /** Record an acknowledged monotonic threshold per module. */
  warning(sectionKey:string,previous:number,remaining:number){
    this.writable()
    const v=this.record!.value
    const section=v.profileSnapshot.sections.find(s=>s.key===sectionKey)
    if(!section)throw new Error('未知模块')
    const result=paceWarning(previous,remaining,section.budgetSec,v.profileSnapshot.warningSec,v.reminders[sectionKey])
    v.reminders[sectionKey]=result.state
    return result.alarm
  }
  /** Save fixed original request on network failure. Do not swap body/baseRev until acknowledged. */
  async checkpoint(draftVersion:number){
    this.writable()
    if(this.inflight)await this.inflight
    if(this.pending)await this.flush()
    this.writable()
    const value={...clone(this.record!.value),draftVersion,checkpoint:this.timer!.checkpoint(this.clock())}
    if(!integer(draftVersion)||draftVersion<this.record!.value.draftVersion)throw new Error('考试草稿版本过期')
    this.pending={baseRev:this.record!.rev,value}
    await this.flush()
  }
  private async flush(){
    if(!this.pending)return
    if(this.inflight){await this.inflight;return}
    const fixed=clone(this.pending)
    this.inflight=(async()=>{
      try{
        this.guard()
        const rev=await this.store.write(fixed.baseRev,fixed.value)
        this.guard()
        // Warning bits can be raised while the prior request is in flight. Preserve those only in current memory;
        // a subsequent checkpoint writes them. Do not pretend they were part of the confirmed request.
        const newer=this.record?.value.writerId===this.writerId?this.record.value.reminders:{}
        const reminders=clone(fixed.value.reminders)
        for(const [key,flags] of Object.entries(newer)){
          const old=reminders[key]||{warning:false,zero:false}
          reminders[key]={warning:old.warning||flags.warning,zero:old.zero||flags.zero}
        }
        this.record={rev,value:{...fixed.value,reminders}}
        this.pending=null
        this.error=''
        this.status='ready'
      }catch(error){
        this.error=error instanceof Error?error.message:String(error)
        const status=(error as {status?:number})?.status
        if(status===409||!this.active()){
          this.timer?.transition(null,this.clock());this.target=null;this.status='conflict'
        }else this.status='unconfirmed'
        throw error
      }
    })()
    try{await this.inflight}finally{this.inflight=null}
  }
  /** Finalize only after the checkpoint is acknowledged. Parent record linkage is supplied by the existing submit path. */
  async finish(draftVersion:number){
    this.transition(null);await this.checkpoint(draftVersion)
    const result=this.timer!.snapshot(this.clock())
    return {profileSnapshot:clone(this.record!.value.profileSnapshot),questionMap:clone(this.record!.value.questionMap),
      activeMs:result.activeMs,navigationMs:result.navigationMs,
      itemTimes:this.record!.value.questionMap.map(p=>({position:p.position,questionGid:p.questionGid,durationMs:result.itemTimes[p.position]??0}))}
  }
}
