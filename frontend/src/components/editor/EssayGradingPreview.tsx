import GradingJobList from '../grading/GradingJobList'
import {essayRequest} from '../../features/learning/essay-client'
import {confirmGradingAction} from '../../features/editor/grading-confirmation'
// Independent S4 QA-only grading panel. Never use ordinary learning/grading endpoints.
import {computed,defineComponent,h,onMounted,onBeforeUnmount,ref,watch,type PropType} from 'vue'
import {loadServerSession,request,ServerRequestError,type ServerSession,type GradeDispatchPreview,type GradeBatchItem,type AiJob} from '../../shared/api/server-api'
import {gradeSuggestion,REPORT_MODE_LABEL,type GradeReportMode} from '../../features/editor/grading-evidence'
import {gradeDispatchConfirmation,validReportScore} from '../../features/editor/grading-dispatch'
import GradingEvidence from '../grading/GradingEvidence'
import PrivateAnswerPagesPanel from '../grading/PrivateAnswerPagesPanel'

interface EssayAnswer {recordGid:string;questionGid:string;rev:number;full:number;earned:number;selfEarned?:number;userAnswer:string;comment:string;pendingReview:boolean;reviewStatus:string;aiSuggestionJson?:unknown}
interface Binding {configHash:string;configRevision:number;kind:string;materialGids:string[];materialTitles:string[];availableMaterialGids?:string[];availableMaterialTitles?:string[]}
interface Detail {answer:EssayAnswer;binding:Binding;referenceAnswer?:string;referenceRubric?:unknown;availableMaterialGids?:string[];availableMaterialTitles?:string[];previewOnly:boolean;learningEnabled:boolean}
interface EssayMaterialScope {materialGids:string[];materialTitles:string[];materialCount:number;imageCount:number;imagePageOrders:number[];evidenceSource:string}
type EssayItem=GradeBatchItem & {materialGids:string[];reportMode:GradeReportMode}
type EssayPreview=GradeDispatchPreview & Partial<EssayMaterialScope> & {items?:Array<GradeBatchItem & EssayMaterialScope & {reportMode:GradeReportMode;includeMaterial:boolean}>}
const jobsSuffix='/grading/jobs'
const gradingPath=(r:string,q:string)=>'/'+encodeURIComponent(r)+'/questions/'+encodeURIComponent(q)+'/grading'
const json=(body:unknown):RequestInit=>({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
const same=(a:ServerSession,b:ServerSession|null)=>!!b&&a.token===b.token&&a.accountId===b.accountId&&a.baseUrl===b.baseUrl
const exact=(a:string[],b:string[])=>a.length===b.length&&a.every((s,i)=>s===b[i])
const titleMap=(d:Detail)=>{const gids=d.availableMaterialGids??d.binding.availableMaterialGids??d.binding.materialGids,titles=d.availableMaterialTitles??d.binding.availableMaterialTitles??d.binding.materialTitles;return gids.map((gid,i)=>({gid,title:titles[i]??gid}))}
function scopeText(scope:Partial<EssayMaterialScope>,item:EssayItem):string {
  if(!Array.isArray(scope.materialGids)||!exact(scope.materialGids,item.materialGids)||!Array.isArray(scope.materialTitles)||scope.materialTitles.length!==scope.materialGids.length||scope.materialCount!==scope.materialGids.length||!Number.isInteger(scope.imageCount)||!Array.isArray(scope.imagePageOrders)||scope.imagePageOrders.length!==scope.imageCount||scope.evidenceSource!=='snapshot')throw Error('预览材料或原稿范围发生变更，请重新预览。')
  return `${item.questionGid}：${scope.materialTitles.map((t,i)=>`${t} (${scope.materialGids![i]})`).join('、')}\n原稿 ${scope.imageCount} 页${scope.imagePageOrders.length?'：'+scope.imagePageOrders.join(', '):''}`
}
export default defineComponent({
  name:'EssayGradingPreview',props:{access:{type:String as PropType<'editor'|'client'>,default:'editor'},recordGid:{type:String,required:true},questionGid:{type:String,required:true},questionGids:{type:Array as PropType<string[]>,default:()=>[]}},
  setup(p){
    const d=ref<Detail|null>(null),busy=ref(false),reviewing=ref(false),error=ref(''),notice=ref(''),mode=ref<GradeReportMode>('standard')
    const selected=ref<string[]>([]),score=ref(''),comment=ref(''),draftRev=ref(0),jobs=ref<AiJob[]>([]),loadedJobs=ref(false)
    const suggestion=computed(()=>gradeSuggestion(d.value?.answer.aiSuggestionJson)),materials=computed(()=>d.value?titleMap(d.value):[])
    let serial=0,active=true;const session=()=>{const a=loadServerSession();if(!a)throw Error('请登录 QA 服务');return a}
    const validate=(x:Detail,r:string,q:string)=>{if(x?.previewOnly!==(p.access==='editor')||x.learningEnabled!==(p.access==='client')||x.answer?.recordGid!==r||x.answer?.questionGid!==q||!Number.isInteger(x.answer.rev)||x.answer.rev<=0||!Number.isFinite(x.answer.full)||x.answer.full<=0||!Array.isArray(x.binding?.materialGids)||!x.binding.materialGids.length||!Array.isArray(x.binding.materialTitles)||x.binding.materialTitles.length!==x.binding.materialGids.length)throw Error('评阅快照校验失败');return x}
    const req=<T,> (auth:ServerSession,suffix:string,init?:RequestInit)=>essayRequest<T>(auth,p.access,suffix,init)
    const get=(s:ServerSession,r:string,q:string)=>req<Detail>(s,gradingPath(r,q),{cache:'no-store'}).then(x=>validate(x,r,q))
    const refresh=async(reset=false)=>{const n=++serial,r=p.recordGid,q=p.questionGid,auth=session();const next=await get(auth,r,q)
      if(n!==serial||r!==p.recordGid||q!==p.questionGid||!same(auth,loadServerSession()))return
      const bindingChanged=d.value?.binding.configHash!==next.binding.configHash;d.value=next
      if(reset||bindingChanged||!selected.value.length)selected.value=[...next.binding.materialGids]
    }
    const load=async()=>{try{await refresh()}catch(e){error.value=e instanceof Error?e.message:'读取评阅失败'}}
    onMounted(()=>void load());onBeforeUnmount(()=>{active=false;serial++});watch(()=>[p.access,p.recordGid,p.questionGid],()=>{serial++;d.value=null;selected.value=[];reviewing.value=false;score.value=comment.value='';draftRev.value=0;jobs.value=[];loadedJobs.value=false;void load()})
    const op=async(fn:()=>Promise<void>)=>{if(busy.value)return;busy.value=true;error.value=notice.value='';try{await fn()}catch(e){error.value=e instanceof Error?e.message:'评阅操作失败';if(e instanceof ServerRequestError&&e.status===409)try{await refresh()}catch{/* preserve local grading draft */}}finally{busy.value=false}}
    const current=(a:ServerSession,r:string,q:string,rev:number)=>active&&same(a,loadServerSession())&&r===p.recordGid&&q===p.questionGid&&d.value?.answer.rev===rev
    const getJobs=async(a=session())=>{const rows=await req<AiJob[]>(a,jobsSuffix,{cache:'no-store'});if(!same(a,loadServerSession()))throw Error('账号已变化');jobs.value=rows.filter(job=>job.items.some(i=>i.recordGid===p.recordGid));loadedJobs.value=true}
    const suggest=()=>void op(async()=>{
      if(!d.value||suggestion.value||!d.value.answer.pendingReview||reviewing.value||!selected.value.length)return
      const a=session(),r=p.recordGid,q=p.questionGid,rev=d.value.answer.rev,m=mode.value
      const item:EssayItem={recordGid:r,questionGid:q,baseRev:rev,reportMode:m,materialGids:[...selected.value]}
      const body={baseRev:rev,reportMode:m,materialGids:item.materialGids}
      const preview=await req<EssayPreview>(a,gradingPath(r,q)+'/suggest/preview',json(body))
      const prompt=gradeDispatchConfirmation(preview,[item],true,m,false)+'\n'+scopeText(preview,item)
      if(!current(a,r,q,rev)||!exact(selected.value,item.materialGids)||mode.value!==m)throw Error('评阅条件已变化，请重新预览')
      if(!await confirmGradingAction(prompt,'AI 外发授权','授权本次'))return
      if(!current(a,r,q,rev)||!exact(selected.value,item.materialGids)||mode.value!==m)throw Error('评阅条件已变化，请重新预览')
      await req(a,gradingPath(r,q)+'/suggest',json({...body,previewToken:preview.previewToken}));await refresh();await getJobs(a)
    })
    const begin=(useAi:boolean)=>{if(!d.value)return;score.value=useAi?String(suggestion.value?.score??''):(d.value.answer.reviewStatus==='confirmed'?String(d.value.answer.earned):'');comment.value=useAi?(suggestion.value?.reason??''):(d.value.answer.comment??'');draftRev.value=d.value.answer.rev;reviewing.value=true;error.value=''}
    const confirm=()=>void op(async()=>{if(!d.value||!reviewing.value)return;const a=session(),r=p.recordGid,q=p.questionGid,rev=draftRev.value,v=Number(score.value)
      if(!score.value.trim()||!validReportScore(v,d.value.answer.full))throw Error('请填写有效整题分数，0 也需明确填写')
      if(!current(a,r,q,rev))throw Error('版本已更新，请核对后明确采用新版本；草稿保留')
      if(!await confirmGradingAction(`确认写入 ${p.access==='client'?'':'QA '}人工成绩 ${v} / ${d.value.answer.full}？`))return
      if(!current(a,r,q,rev))throw Error('评分版本已变化，保留草稿');await req(a,gradingPath(r,q)+'/confirm',json({baseRev:rev,score:v,comment:comment.value}));reviewing.value=false;await refresh();notice.value='人工成绩已确认'
    })
    const batch=()=>void op(async()=>{
      const a=session(),r=p.recordGid,m=mode.value;const qids=[...new Set(p.questionGids.length?p.questionGids:[p.questionGid])].slice(0,200)
      const details=await Promise.all(qids.map(q=>get(a,r,q)))
      const items:EssayItem[]=details.filter(x=>x.answer.pendingReview&&!gradeSuggestion(x.answer.aiSuggestionJson)).map(x=>({recordGid:r,questionGid:x.answer.questionGid,baseRev:x.answer.rev,reportMode:m,materialGids:x.answer.questionGid===p.questionGid?[...selected.value]:[...x.binding.materialGids]}))
      if(!items.length)throw Error('没有新的待批改题目')
      const body={items};const preview=await req<EssayPreview>(a,jobsSuffix+'/preview',json(body))
      const prompt=gradeDispatchConfirmation(preview,items,true,m,true)+'\n'+preview.items!.map(i=>scopeText(i,items.find(x=>x.recordGid===i.recordGid&&x.questionGid===i.questionGid)!)).join('\n')
      if(!active||!same(a,loadServerSession())||p.recordGid!==r||mode.value!==m)throw Error('批量范围发生变化')
      if(!await confirmGradingAction(prompt,'批量外发授权','授权本次'))return
      if(!active||!same(a,loadServerSession())||p.recordGid!==r||mode.value!==m)throw Error('批量范围已变化')
      await req(a,jobsSuffix,json({...body,previewToken:preview.previewToken}));await getJobs(a);notice.value='批量任务已登记，请刷新任务状态'
    })
    const btn=(text:string,action:()=>void,disabled=false,cls='')=>h('button',{type:'button',disabled,class:cls,onClick:action},text)
    return()=>{
      const state=d.value,s=suggestion.value
      const main=[h('header',[h('b',p.access==='client'?'申论专用批改':'申论专用批改 · QA 预览'),btn('刷新评阅',()=>void load(),busy.value,'ghost sm')])]
      if(state){main.push(h('p',`冻结配置 rev ${state.binding.configRevision} · 作答 rev ${state.answer.rev}`),h('p',[h('b',`正式得分：${state.answer.pendingReview?'待评':`${state.answer.earned} / ${state.answer.full}`}`)]))
        main.push(h(PrivateAnswerPagesPanel,{key:p.questionGid,recordGid:p.recordGid,questionGid:p.questionGid,answerRev:state.answer.rev}))
        if(state.referenceAnswer)main.push(h('details',[h('summary','冻结参考答案'),h('p',state.referenceAnswer)]))
        if(s)main.push(h(GradingEvidence,{suggestion:s,answer:state.answer.userAnswer,full:state.answer.full}))
        const controls=[h('label',['报告模式',h('select',{'aria-label':'申论报告模式',disabled:busy.value||reviewing.value,value:mode.value,onChange:(e:Event)=>mode.value=(e.target as HTMLSelectElement).value as GradeReportMode},Object.entries(REPORT_MODE_LABEL).map(([k,t])=>h('option',{key:k,value:k},t)))]),
          h('fieldset',[h('legend','外发材料范围'),...materials.value.map(x=>h('label',{key:x.gid},[h('input',{type:'checkbox',disabled:busy.value||reviewing.value,checked:selected.value.includes(x.gid),onChange:(e:Event)=>{selected.value=materials.value.filter(y=>y.gid===x.gid?(e.target as HTMLInputElement).checked:selected.value.includes(y.gid)).map(y=>y.gid)}}),x.title]))]),
          btn('预览并批改本题',suggest,busy.value||reviewing.value||!!s||!state.answer.pendingReview||!selected.value.length)]
        if(s&&validReportScore(s.score,state.answer.full))controls.push(btn('采用建议到草稿',()=>begin(true),busy.value||reviewing.value))
        controls.push(btn('人工整题评分',()=>begin(false),busy.value||reviewing.value));main.push(h('div',{class:'ge-actions'},controls))
        if(reviewing.value){const draft=[h('label',['整题得分',h('input',{'aria-label':'申论整题得分',type:'number',step:'0.01',min:0,max:state.answer.full,disabled:busy.value,value:score.value,onInput:(e:Event)=>score.value=(e.target as HTMLInputElement).value})]),
          h('label',['评语',h('textarea',{'aria-label':'申论人工评语',disabled:busy.value,rows:3,maxlength:4000,value:comment.value,onInput:(e:Event)=>comment.value=(e.target as HTMLTextAreaElement).value})])]
          if(draftRev.value!==state.answer.rev)draft.push(h('p',{role:'alert'},[`服务端已更新 rev ${state.answer.rev}；草稿仍保留 rev ${draftRev.value}。`,btn('重新核对版本',async()=>{if(await confirmGradingAction('保留草稿并重新基于最新版本核对？')&&d.value)draftRev.value=d.value.answer.rev},busy.value)]))
          draft.push(btn('取消草稿',()=>reviewing.value=false,busy.value),btn('确认正式成绩',confirm,busy.value||draftRev.value!==state.answer.rev,'primary'));main.push(h('section',{key:'draft',class:'ge-confirm-panel'},draft))
        }
        main.push(h('div',{class:'ge-actions'},[btn('预览批量批改',batch,busy.value||reviewing.value||!selected.value.length),btn(p.access==='client'?'刷新批改任务':'刷新 QA 批量任务',()=>void op(async()=>{await getJobs();await refresh()}),busy.value)]))
        if(loadedJobs.value)main.push(h(GradingJobList,{key:'jobs',jobs:jobs.value,title:'申论批改任务',busy:busy.value}))
      }
      if(error.value)main.push(h('p',{key:'error',role:'alert',class:'ge-error'},error.value));if(notice.value)main.push(h('p',{key:'notice',role:'status'},notice.value))
      return h('section',{class:'ge-learning ge-essay-grading','aria-label':'申论人工评阅'},main)
    }
  }
})