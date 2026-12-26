import {assertStudyRecovery} from '../../features/learning/study-recovery'
import {defineComponent,h,onMounted,ref,type PropType} from 'vue'
import type {Question} from '../../types'
import {loadServerSession,request} from '../../shared/api/server-api'
import {studyUuid} from '../../features/learning/study-contract'
import {activeStudyRequest,studyOwner} from '../../features/learning/study-space'
import {getPaceProfiles,type PaceInitial,type PaceVersion} from '../../features/learning/pace-learning'
import type {FrozenPaceProfile,PacePosition,PaceSection} from '../../features/learning/pace-checkpoint'
import {questionGidOf} from '../../features/learning/review'

export type EditSection=PaceSection&{range:string}
function compress(indices:number[]):string{
  const parts:string[]=[];let start=indices[0],last=indices[0]
  for(const n of indices.slice(1)){if(n===last+1)last=n;else{parts.push(start===last?String(start+1):(start+1)+'-'+(last+1));start=last=n}}
  if(start!==undefined)parts.push(start===last?String(start+1):(start+1)+'-'+(last+1))
  return parts.join(',')
}
export function mapPaceRanges(rows:EditSection[],questions:Question[],budgetSec=0):PacePosition[]{
  if(!rows.length||!questions.length||questions.length>1000)throw Error('需要 1–1000 道题和至少一个模块')
  const map=new Map<number,string>(),keys=new Set<string>()
  let budget=0
  for(const r of rows){
    if(!r.key||keys.has(r.key)||!r.name.trim()||r.name.length>160||!Number.isSafeInteger(r.budgetSec)||r.budgetSec<=0||r.budgetSec>2147483647)throw Error('请填写各模块有效名称、唯一标识和正整数预算秒数')
    keys.add(r.key);budget+=r.budgetSec
    const spans=r.range.trim().split(/[,，、]/).filter(Boolean)
    if(!spans.length)throw Error(r.name+' 没有题目范围')
    for(const raw of spans){
      const m=raw.trim().match(/^(\d+)(?:\s*[-–至]\s*(\d+))?$/)
      if(!m)throw Error(r.name+' 的题号格式无效（示例 1-10,12）')
      const a=Number(m[1]),b=Number(m[2]||m[1])
      if(a<1||b<a||b>questions.length)throw Error(r.name+' 的题号超出本卷范围')
      for(let pos=a-1;pos<b;pos++){
        if(map.has(pos))throw Error('第 '+(pos+1)+' 题重复分配')
        map.set(pos,r.key)
      }
    }
  }
  if(budgetSec>0&&budget>budgetSec)throw Error('模块预算合计超过整卷 '+budgetSec+' 秒')
  return questions.map((q,position)=>{
    const questionGid=questionGidOf(q),sectionKey=map.get(position)
    if(!q.serverGid||!questionGid||!sectionKey)throw Error('第 '+(position+1)+' 题缺少服务端标识或模块归属')
    return {position,questionGid,sectionKey}
  })
}
function initialSections(questions:Question[],budgetSec:number):EditSection[]{
  const groups=new Map<string,number[]>()
  questions.forEach((q,i)=>{const subject=q.subject?.trim()||'整卷';groups.set(subject,[...(groups.get(subject)||[]),i])})
  const total=budgetSec>0?budgetSec:Math.max(questions.length*60,1)
  let remaining=total
  return [...groups].map(([name,ids],i)=>{
    const budget=i===groups.size-1?remaining:Math.max(1,Math.floor(total*ids.length/questions.length))
    remaining-=budget
    return {key:'section-'+(i+1),name,budgetSec:Math.max(1,budget),range:compress(ids)}
  })
}

export default defineComponent({
  props:{questions:{type:Array as PropType<Question[]>,required:true},title:{type:String,required:true},durationMin:Number,
    onStart:{type:Function as PropType<(pace:PaceInitial)=>Promise<void>>,required:true},onCancel:{type:Function as PropType<()=>void>,required:true}},
  setup(props){
    const budgetSec=Math.max(0,Math.trunc((props.durationMin||0)*60))
    const name=ref(props.title+' 配时'),warning=ref(60),sections=ref(initialSections(props.questions,budgetSec))
    const profiles=ref<PaceVersion<FrozenPaceProfile>[]>([]),selected=ref<PaceVersion<FrozenPaceProfile>>(),busy=ref(false),error=ref('')
    const conflict=ref<PaceVersion<FrozenPaceProfile>>()
    let fixed:{body:string;key:string;gid:string}|null=null
    const owner=studyOwner()
    const profile=():FrozenPaceProfile=>({schemaVersion:1,name:name.value.trim().slice(0,160),warningSec:warning.value,
      sections:sections.value.map(r=>({key:r.key,name:r.name.trim(),budgetSec:r.budgetSec}))})
    const validate=()=>{
      const p=profile()
      if(!p.name||!Number.isSafeInteger(p.warningSec)||p.warningSec<0||p.warningSec>2147483647)throw Error('请输入模板名称和非负整数提醒秒数')
      const questionMap=mapPaceRanges(sections.value,props.questions,budgetSec)
      return {profileSnapshot:p,questionMap}
    }
    const pick=(version?:PaceVersion<FrozenPaceProfile>)=>{
      if(fixed||busy.value)return
      selected.value=version;conflict.value=undefined
      if(!version){sections.value=initialSections(props.questions,budgetSec);name.value=props.title+' 配时';warning.value=60;return}
      const p=version.payload
      name.value=p.name;warning.value=p.warningSec
      const oldRanges=initialSections(props.questions,budgetSec)
      sections.value=p.sections.map((s,i)=>({...s,range:oldRanges.find(g=>g.name===s.name)?.range||(p.sections.length===1?'1-'+props.questions.length:'')}))
    }
    onMounted(async()=>{
      try{const s=loadServerSession();if(s&&activeStudyRequest(s,owner))profiles.value=await getPaceProfiles(s)}
      catch(e){error.value=String(e)}
    })
    async function writeTemplate(remove=false){
      const session=loadServerSession()
      if(!session||!activeStudyRequest(session,owner)||busy.value)return
      busy.value=true
      try{
        if(!fixed){
          const gid=selected.value?.gid||studyUuid(),payload=remove?{schemaVersion:1,deletedAt:Date.now()}:validate().profileSnapshot
          fixed={gid,key:studyUuid(),body:JSON.stringify({items:[{entity:'pace_profile',gid,op:'upsert',baseRev:selected.value?.rev??0,payload}]})}
        }
        await assertStudyRecovery(session)
        const res=await request<{results:{index:number;status:string;rev?:number;serverRev?:number;serverPayload?:{gid:string;payload:FrozenPaceProfile};error?:{message?:string}}[]}>(session,'/v1/sync/push',{
          method:'POST',headers:{'content-type':'application/json','Idempotency-Key':fixed.key},body:fixed.body
        })
        if(!activeStudyRequest(session,owner))throw Error('学习空间已切换')
        const row=res.results?.[0]
        if(row?.status==='conflict'&&row.serverPayload&&row.serverRev){
          conflict.value={...row.serverPayload,rev:row.serverRev,updatedAt:0};fixed=null;error.value='模板已被其他端修改，请确认保留或采用云端';return
        }
        if(row?.status==='rejected'){fixed=null;throw Error(row.error?.message||'模板未保存')}
        if(row?.status!=='applied'||!row.rev)throw Error('模板回执尚未确认；重试原请求')
        const gid=fixed.gid;fixed=null
        profiles.value=await getPaceProfiles(session);selected.value=profiles.value.find(p=>p.gid===gid)
        conflict.value=undefined;error.value=remove?'模板已删除，历史快照不变':'模板已保存'
      }catch(e){error.value=String(e)}finally{busy.value=false}
    }
    async function start(){
      if(fixed||busy.value||conflict.value)return
      busy.value=true;error.value=''
      try{
        const result=validate(),saved=selected.value
        if(saved){
          const canonical=(p:FrozenPaceProfile)=>JSON.stringify({schemaVersion:1,name:p.name,warningSec:p.warningSec,sections:p.sections.map(r=>({key:r.key,name:r.name,budgetSec:r.budgetSec}))})
          if(canonical(saved.payload)===canonical(result.profileSnapshot)){
            result.profileSnapshot={...JSON.parse(JSON.stringify(saved.payload)),profileGid:saved.gid,profileRev:saved.rev}
          }
        }
        await props.onStart(result)
      }catch(e){error.value=String(e)}finally{busy.value=false}
    }
    return ()=>{
      const locked=busy.value||!!fixed||!!conflict.value
      return h('div',{class:'lc-mask pace-mask'},[
        h('section',{class:'lc-modal lc-modal-wide pace-setup',role:'dialog','aria-modal':'true','aria-label':'模块控时设置'},[
          h('header',{class:'lc-modal-head'},[h('h2','模块控时'),h('button',{class:'lc-x','aria-label':'关闭',disabled:locked,onClick:props.onCancel},'×')]),
          h('div',{class:'lc-modal-body'},[
            h('p',props.title+' · '+props.questions.length+' 题'+(budgetSec?' · 整卷 '+budgetSec+' 秒':'')),
            h('p','按最终题序分配题号；模块可使用 1-10,12 等范围。预算耗尽只提醒，不强制跳题。'),
            h('label',['模板',h('select',{disabled:locked,value:selected.value?.gid||'',onChange:(e:Event)=>pick(profiles.value.find(p=>p.gid===(e.target as HTMLSelectElement).value))},[
              h('option',{value:''},'新建 / 手工划分'),...profiles.value.map(p=>h('option',{key:p.gid,value:p.gid},p.payload.name+' · v'+p.rev))])]),
            h('label',['模板名称',h('input',{disabled:locked,value:name.value,maxlength:160,onInput:(e:Event)=>name.value=(e.target as HTMLInputElement).value})]),
            h('label',['提前提醒（秒，0 只提醒归零）',h('input',{disabled:locked,type:'number',min:0,value:warning.value,onInput:(e:Event)=>warning.value=Number((e.target as HTMLInputElement).value)})]),
            ...sections.value.map((r,i)=>h('fieldset',{key:r.key,class:'pace-section',disabled:locked},[
              h('legend','模块 '+(i+1)),
              h('label',['模块名称',h('input',{value:r.name,onInput:(e:Event)=>r.name=(e.target as HTMLInputElement).value})]),
              h('label',['题号范围',h('input',{value:r.range,placeholder:'1-10,12',onInput:(e:Event)=>r.range=(e.target as HTMLInputElement).value})]),
              h('label',['预算（秒）',h('input',{type:'number',min:1,value:r.budgetSec,onInput:(e:Event)=>r.budgetSec=Number((e.target as HTMLInputElement).value)})]),
              h('button',{class:'ghost sm',disabled:sections.value.length<=1,onClick:()=>sections.value.splice(i,1)},'移除模块')
            ])),
            h('button',{class:'ghost sm',disabled:locked,onClick:()=>sections.value.push({key:studyUuid(),name:'新模块',budgetSec:60,range:''})},'添加模块'),
            h('p','预算合计 '+sections.value.reduce((n,r)=>n+r.budgetSec,0)+' 秒'),
            conflict.value?h('div',{class:'pace-conflict'},[
              h('p','云端 '+conflict.value.payload.name+' · v'+conflict.value.rev+' · '+conflict.value.payload.sections.map(x=>x.name+' '+x.budgetSec+'秒').join('；')),
              h('button',{onClick:()=>{const v=conflict.value;conflict.value=undefined;pick(v)}},'采用云端'),
              h('button',{onClick:()=>{selected.value=conflict.value;conflict.value=undefined;error.value='本页编辑保留；再次保存会基于云端新版本'}},'保留本页编辑')
            ]):null,
            error.value?h('p',{role:'status'},error.value):null
          ]),
          h('footer',{class:'lc-modal-actions'},[
            h('button',{class:'ghost',disabled:locked,onClick:props.onCancel},'取消'),
            h('button',{class:'ghost',disabled:busy.value||!!conflict.value,onClick:()=>void writeTemplate()},fixed?'重试保存模板':'保存模板'),
            selected.value&&!fixed?h('button',{class:'ghost',disabled:locked,onClick:()=>{if(window.confirm('删除此模板？已有控时历史保留'))void writeTemplate(true)}},'删除模板'):null,
            h('button',{class:'primary',disabled:locked,onClick:()=>void start()},busy.value?'正在确认…':'开始控时考试')
          ])
        ])
      ])
    }
  }
})
