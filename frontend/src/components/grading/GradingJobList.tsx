import {defineComponent,h,type PropType} from 'vue'
import type {AiJob} from '../../shared/api/server-api'
import './grading-evidence.css'
const labels:Record<string,string>={queued:'待执行',running:'执行中',success:'已完成',failed:'失败',cancelled:'已取消',interrupted:'已中断'}
const terminal=['success','failed','cancelled','interrupted']
export default defineComponent({name:'GradingJobList',props:{jobs:{type:Array as PropType<AiJob[]>,required:true},error:String,busy:Boolean,title:{type:String,default:'服务器 AI 批改任务'},onCancel:Function as PropType<(j:AiJob)=>void>,onRetry:Function as PropType<(j:AiJob)=>void>},setup(p){
 return()=>h('details',{class:'ge-job-list',open:p.jobs.some(j=>j.items.some(x=>['queued','running'].includes(x.state)))},[h('summary',`${p.title}（${p.jobs.length}）`),h('small','离开页面继续执行；取消只停止未开始题目，已生成的结果不会撤销。'),p.error?h('p',{role:'alert',class:'ge-error'},p.error):null,!p.jobs.length&&!p.error?h('p',{role:'status'},'暂无批改任务'):null,
 ...p.jobs.map(j=>h('article',{key:j.jobId,class:'ge-confirm-panel'},[h('header',[h('b',`${j.created?new Date(j.created).toLocaleString():'批改任务'} · ${j.items.length} 道题`)]),h('p',Object.entries(labels).map(([k,v])=>`${v} ${j.items.filter(x=>x.state===k).length}`).join(' · ')),h('progress',{max:j.items.length||1,value:j.items.filter(x=>terminal.includes(x.state)).length,'aria-label':'批改任务进度'}),h('div',{class:'ge-actions'},[
 p.onCancel&&j.items.some(x=>x.state==='queued')?h('button',{type:'button',disabled:p.busy,onClick:()=>p.onCancel?.(j)},'取消未开始题目'):null,
 p.onRetry&&j.items.some(x=>['failed','interrupted'].includes(x.state))?h('button',{type:'button',disabled:p.busy,onClick:()=>p.onRetry?.(j)},'重试未成功'):null,
 h('details',{class:'ge-job-details'},[h('summary','逐题状态'),h('ol',j.items.map(x=>h('li',{key:x.id,'data-job-state':x.state},`${x.questionGid.slice(0,12)} · ${labels[x.state]??x.state} ${x.errorCode||''}（${x.attempts??0} 次）`)))])])]))])
}})