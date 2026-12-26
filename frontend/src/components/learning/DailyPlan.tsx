import {assertStudyRecovery,observeStudyGeneration,registerRecoveryPending} from '../../features/learning/study-recovery'
import { defineComponent, h, reactive, ref, onMounted, onUnmounted, type PropType } from 'vue'
import {loadServerSession,request,type ServerSession} from '../../shared/api/server-api'
import {studyOwner,activeStudyRequest} from '../../features/learning/study-space'
import {studyUuid} from '../../features/learning/study-contract'
import {learningClientHeaders} from '../../features/learning/learning-client'
import {clonePlan,defaultPlan,nextPlanDay,validPlan,supportsDailyPlan,planDraftBody,type Plan,type PlanDay,type PlanVersion,type Recommendation,type FuturePolicy,type PlanCapabilities} from '../../features/learning/daily-plan'

export type { Recommendation } from '../../features/learning/daily-plan'
type Draft = {payload:Plan; gid:string; base?:PlanVersion; original?:PlanVersion; remote?:PlanVersion; policy?:FuturePolicy; retry?:{body:string;key:string}; saving:boolean}
type PushReply = {results?:{index:number;status:string;rev?:number;serverPayload?:{gid:string;payload:Plan};serverRev?:number;error?:{message?:string;code?:string}}[]}
const drafts = reactive(new Map<string,Draft>())
registerRecoveryPending(owner=>drafts.has(owner)?1:0)
// 切换学习栏目时保留当前页内存中的草稿；不会把业务数据写进浏览器存储。
let guarded=false
function guardUnsavedDrafts(){
  if(guarded)return
  guarded=true
  window.addEventListener('beforeunload',event=>{
    if(!drafts.size)return
    event.preventDefault()
    event.returnValue=''
  })
}
async function timed<T>(session:ServerSession,path:string,init?:RequestInit):Promise<T>{
  const controller=new AbortController()
  const timer=setTimeout(()=>controller.abort(),15000)
  try{return await request<T>(session,path,{...init,signal:controller.signal})}
  finally{clearTimeout(timer)}
}
function summary(plan?:PlanVersion|Plan):string{
  const p=plan&&'payload'in plan? (plan as PlanVersion).payload : plan as Plan|undefined
  if(!p)return '尚无计划'
  return `${p.enabled?'启用':'关闭'} · ${p.effectiveDay} · ${p.zoneId} · ${p.examName||'未命名'} ${p.examDate||''} · 工作日 ${p.weekdayTargets.exam}/${p.weekdayTargets.redo} · 周末 ${p.weekendTargets.exam}/${p.weekendTargets.redo}`
}
export default defineComponent({
  props:{draft:Boolean,starting:Boolean,start:{type:Function as PropType<(task:Recommendation)=>void|Promise<unknown>>,required:true}},
  setup(props){
    const owner=studyOwner()
    const today=ref<PlanDay>(), note=ref('正在读取计划'), busy=ref(false), supported=ref(false), stale=ref(true), calcSupported=ref(false),contrastSupported=ref(false)
    let disposed=false, timer:number
    const current=()=> !disposed&&owner===studyOwner()
    const report=(value:string)=>{if(current())note.value=value}
    const sessionForOwner=()=> {
      const session=loadServerSession()
      return session?.accountId&&activeStudyRequest(session,owner)?session:null
    }
    async function negotiate(session:ServerSession){
      const value=await timed<PlanCapabilities>(session,'/v1/sync/status')
      if(!activeStudyRequest(session,owner))return false
      observeStudyGeneration(session,value)
      if(!supportsDailyPlan(value)){
        supported.value=false
        calcSupported.value=false
        contrastSupported.value=false
        stale.value=true
        report('当前服务版本不支持今日计划')
        return false
      }
      supported.value=true
      calcSupported.value=value?.studyFeatures?.calcReplay===true
      contrastSupported.value=value?.studyFeatures?.contrastStudy===true&&value.studyFeatures.entities?.includes('contrast_session')===true&&value.studyFeatures.entityVersions?.contrast_session?.includes(1)===true
      return true
    }
    async function readDay(session:ServerSession){
      const response=await timed<{days:PlanDay[]}>(session,'/v1/study/days')
      if(!activeStudyRequest(session,owner)||disposed)return false
      if(!Array.isArray(response?.days)||!response.days.length||!response.days[0]?.day)throw new Error('计划接口确认不完整')
      today.value=response.days[0]
      stale.value=!response.days[0].complete
      return true
    }
    async function refresh(){
      if(busy.value||!current()||drafts.get(owner)?.saving)return
      const session=sessionForOwner()
      if(!session){stale.value=true;report('请登录后读取计划');return}
      busy.value=true
      try{
        if(!await negotiate(session)||!current())return
        if(!await readDay(session))return
        if(drafts.get(owner)?.retry)report('保存尚未确认，请重试原请求；请勿关闭页面')
        else if(drafts.get(owner)?.remote)report('存在版本冲突，请先处理')
        else if(drafts.has(owner))report('已刷新服务端进度；本页编辑尚未保存')
        else report(stale.value?'进度未完全读取':'已同步')
      }catch{
        if(current()){stale.value=true;report(drafts.has(owner)?'服务不可用，编辑尚未确认；请勿关闭页面':'服务不可用，显示上次已确认进度')}
      }finally{busy.value=false}
    }
    async function save(){
      const d=drafts.get(owner),session=sessionForOwner()
      if(!d||!session||busy.value||d.saving||!current())return
      if(d.remote)return
      if(!d.retry){
        if(!today.value||stale.value||!supported.value){
          report('请先重新读取今日计划，再提交编辑');return
        }
        if(!validPlan(d.payload)){report('请检查时区、日期和 0–9999 的整数目标');return}
        if(d.payload.effectiveDay<today.value.day){
          report('日期已过，请修改生效日期后再保存');return
        }
        if(today.value.futurePlan&&d.payload.effectiveDay===today.value.day&&!d.policy){
          report('请明确选择是否同步修改原定未来计划');return
        }
        d.retry={body:planDraftBody(d.gid,d.base?.rev??0,d.payload,d.policy),key:studyUuid()}
      }
      d.saving=true
      report('正在提交计划，等待服务确认')
      try{
        if(!await negotiate(session)||!activeStudyRequest(session,owner))return
        await assertStudyRecovery(session)
        const fixed=d.retry
        const response=await timed<PushReply>(session,'/v1/sync/push',{
          method:'POST',headers:{'content-type':'application/json',...learningClientHeaders(session),'Idempotency-Key':fixed.key},body:fixed.body
        })
        if(!activeStudyRequest(session,owner))return
        const result=response?.results
        if(!Array.isArray(result)||result.length!==1||result[0].index!==0)throw new Error('确认结果不完整')
        const row=result[0]
        if(row.status==='conflict'&&row.serverPayload&&row.serverRev){
          d.retry=undefined
          d.remote={...row.serverPayload,rev:row.serverRev}
          report('其他设备已修改计划，请对比版本')
          return
        }
        if(row.status==='rejected'){
          d.retry=undefined
          report('保存被拒绝：'+(row.error?.message||row.error?.code||'请检查计划参数'))
          return
        }
        if(row.status!=='applied'||!Number.isSafeInteger(row.rev)||row.rev!<1)throw new Error('保存结果尚未确认')
        drafts.delete(owner)
        report('已保存；正在刷新进度')
        if(!disposed){
          try{if(await readDay(session))report('已同步')}
          catch{stale.value=true;report('保存已确认，但进度刷新失败')}
        }
      }catch(error){
        // 网络、过期或不完整回执均可能发生在提交之后。禁止换键/改包，直到获得确定结果。
        const status=(error as {status?:number})?.status
        report(status===401?'登录已失效，编辑尚未确认；重新登录后重试':'保存尚未确认，请重试原请求；请勿关闭页面')
      }finally{d.saving=false}
    }
    function openEditor(target:'today'|'tomorrow'|'future'){
      const day=today.value
      if(!day||stale.value||!supported.value||drafts.has(owner))return
      const latest=day.latestPlan||day.futurePlan||day.plan||undefined
      const selected=target==='future'?day.futurePlan:day.plan
      const date=target==='today'?day.day:target==='future'?day.futurePlan?.payload.effectiveDay:nextPlanDay(day.day)
      if(!date)return
      const payload=selected?clonePlan(selected.payload):defaultPlan(date,day.zoneId||Intl.DateTimeFormat().resolvedOptions().timeZone)
      // 首次创建计划按浏览器时区给出可编辑默认值，而非把无计划的服务端 UTC 当作偏好。
      if(!selected&&!latest)payload.zoneId=Intl.DateTimeFormat().resolvedOptions().timeZone
      payload.effectiveDay=date
      drafts.set(owner,{gid:latest?.gid||studyUuid(),base:latest&&clonePlan(latest),original:latest&&clonePlan(latest),payload,saving:false})
      guardUnsavedDrafts()
      report('编辑尚未保存')
    }
    async function adoptRemote(){
      drafts.delete(owner)
      await refresh()
    }
    async function rebaseLocal(){
      const d=drafts.get(owner)
      if(!d?.remote)return
      d.base=clonePlan(d.remote)
      d.gid=d.remote.gid
      d.remote=undefined
      d.policy=undefined
      report('已采用云端版本作为基线；请确认保留的编辑并重新保存')
      await refresh()
    }
    const reload=()=>void refresh()
    onMounted(()=>{
      reload()
      timer=window.setInterval(reload,60000)
      for(const event of ['focus','online','qbank:records-changed','qbank:study-changed'])window.addEventListener(event,reload)
    })
    onUnmounted(()=>{
      disposed=true
      clearInterval(timer)
      for(const event of ['focus','online','qbank:records-changed','qbank:study-changed'])window.removeEventListener(event,reload)
    })
    return ()=>{
      if(!current())return null
      const s=today.value,p=s?.plan?.payload,d=drafts.get(owner),e=d?.payload
      const t=s?.targets,r=s?.recommendation,future=s?.futurePlan
      const invalidated=stale.value||!supported.value
      const canStart=!!s && !invalidated && !busy.value && !props.starting && !d
      const btn=(title:string,onClick:()=>unknown,disabled=false,primary=false)=>h('button',{type:'button',onClick,disabled,class:primary?'primary':undefined},title)
      const status=h('div',{class:'dp-summary'},[
        h('b','今日计划 '+(p?.examName||'')+' '+(p?.examDate||'')),
        h('small',{role:'status'},note.value),
        s?h('p',s.day+' · '+s.zoneId+(stale.value?' · 上次确认 / 暂未更新':'')):null,
        p?.enabled&&t&&s?.active?h('p',`刷题 ${s.counts.exam}/${t.exam}　重练 ${s.counts.redo}/${t.redo}`+(calcSupported.value?`　速算 ${s.counts.calc??0}/${t.calc}`:'')+(contrastSupported.value?`　辨析 ${s.counts.contrast??0}/${t.contrast}`:'')+`　完成 ${s.done}/${s.active}`):s?h('p','自由练习'):null,
        future?h('p','已安排未来计划：'+future.payload.effectiveDay+'（当前生效目标不变）'):null
      ])
      let content
      if(d?.remote){
        content=h('section',{key:'conflict',class:'dp-conflict','aria-label':'计划版本冲突'},[
          h('h3','其他设备已修改计划'),
          h('dl',[h('dt','原基线'),h('dd',summary(d.original)),h('dt','本页编辑'),h('dd',summary(d.payload)),h('dt','服务端版本 '+d.remote.rev),h('dd',summary(d.remote))]),
          h('div',{class:'dp-actions'},[
            btn('采用云端',()=>void adoptRemote(),d.saving||busy.value),
            btn('保留本页编辑',()=>void rebaseLocal(),d.saving||busy.value,true)
          ])
        ])
      }else if(e&&d){
        const input=(label:string,value:string,onInput:(value:string)=>void,extra:Record<string,unknown>={})=>h('label',[
          label,h('input',{value,onInput:(ev:Event)=>onInput((ev.target as HTMLInputElement).value),...extra})
        ])
        content=h('form',{key:'edit',class:'dp-form',onSubmit:(ev:Event)=>{ev.preventDefault();void save()}},[
          h('fieldset',{disabled:d.saving||!!d.retry},[
            h('label',{class:'dp-toggle'},[h('input',{type:'checkbox',checked:e.enabled,onChange:(ev:Event)=>e.enabled=(ev.target as HTMLInputElement).checked}),'启用计划']),
            h('div',{class:'dp-fields'},[
              input('计划时区（原时区次日零点切换）',e.zoneId,(v)=>e.zoneId=v.trim(),{required:true}),
              input('生效日期',e.effectiveDay,(v)=>{e.effectiveDay=v;d.policy=undefined},{type:'date',required:true,min:s?.day}),
              input('考试名称',e.examName,v=>e.examName=v),
              input('考试日期',e.examDate,v=>e.examDate=v,{type:'date'})
            ]),
            ...[e.weekdayTargets,e.weekendTargets].map((row,i)=>h('fieldset',{class:'dp-targets',key:i},[
              h('legend',i?'周末':'工作日'),
              ...(['exam','redo',...(calcSupported.value?['calc']:[]),...(contrastSupported.value?['contrast']:[])]).map(k=>input(k==='exam'?'刷题':k==='redo'?'重练':k==='calc'?'速算':'辨析',Number.isNaN(row[k])?'':String(row[k]),v=>row[k]=v===''?NaN:Number(v),{type:'number',min:0,max:9999,required:true}))
            ])),
            future&&s&&e.effectiveDay===s.day?h('fieldset',{class:'dp-future'},[
              h('legend','已有 '+future.payload.effectiveDay+' 生效的计划'),
              h('label',[h('input',{type:'radio',name:'futurePolicy',checked:d.policy==='preserve',onChange:()=>d.policy='preserve'}),'保留原未来计划']),
              h('label',[h('input',{type:'radio',name:'futurePolicy',checked:d.policy==='replace',onChange:()=>d.policy='replace'}),'同步修改未来计划'])
            ]):null
          ]),
          d.retry?h('p','请求已经发出但尚未确认，不能修改后重发。请重试同一请求；请勿关闭页面。'):null,
          h('div',{class:'dp-actions'},[
            h('button',{disabled:busy.value||d.saving||(!d.retry&&invalidated),class:'primary',type:'submit'},d.saving?'正在保存…':d.retry?'重试原请求':'保存'),
            !d.retry?btn('取消',()=>{drafts.delete(owner);void refresh()},d.saving):null,
            invalidated?btn('重新读取',reload,busy.value||d.saving):null
          ])
        ])
      }else {
        content=h('div',{key:'view',class:'dp-actions'},[
          r?.task==='exam'&&r.remaining>0&&!props.draft?h('small','继续刷题 '+r.remaining+' 题'):null,
          r?.noWrong?h('small','暂无可用错题'):null,
          r&&(props.draft||r.remaining>0&&(r.task!=='contrast'||contrastSupported.value&&!!r.groupGid))?btn(
            (props.draft?'继续草稿':r.task==='calc'?'继续速算':r.task==='contrast'?'继续辨析':!r.gids.length?'选择试卷':r.task==='redo'?'错题重练':'继续刷题')
            +(!props.draft&&(['calc','contrast'].includes(r.task)?(r.quantity??r.remaining):r.gids.length)?' · '+(['calc','contrast'].includes(r.task)?(r.quantity??r.remaining):r.gids.length)+(r.task==='contrast'?' 项':' 题'):'')+(r.minutes&&!props.draft?' 约 '+r.minutes+' 分钟':''),
            ()=>props.start(r),!canStart||(r.task==='calc'&&!calcSupported.value)||(r.task==='contrast'&&(!contrastSupported.value||!r.groupGid)),true):null,
          s&&!invalidated?btn('设置计划',()=>openEditor('today'),busy.value):null,
          s&&!invalidated?(future?btn('编辑未来计划',()=>openEditor('future'),busy.value):btn('设置明日计划',()=>openEditor('tomorrow'),busy.value)):null,
          !s||invalidated?btn('重新读取',reload,busy.value):null
        ])
      }
      return h('article',{class:'ls-continue dp-card','aria-label':'今日计划'},[status,content])
    }
  }
})
