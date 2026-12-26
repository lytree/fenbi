import {defineComponent,h,type PropType} from 'vue'
import {buildPaceReport} from '@fenbi/contracts/pace-report'
import type {LearningRecord} from '../../features/learning/learning-model'
import type {PaceResult} from '../../features/learning/pace-learning'
export function paceReportOf(payload:PaceResult,record:LearningRecord){
  return buildPaceReport(payload,{recordGid:record.gid,deleted:record.status!=='done',
    answers:record.answers.map(a=>({position:a.position,questionGid:a.gid,answered:a.userAnswer.trim()!=='',
      correct:a.correct,partial:a.partial,pending:a.pending,pendingReview:a.pendingReview,rev:a.rev}))})
}
const time=(ms:number|null)=>ms===null?'未知':(ms/1000).toFixed(3).replace(/\.?0+$/,'')+' 秒'
const questions=(positions:number[])=>positions.length?positions.map(p=>p+1).join('、'):'—'
export default defineComponent({
  props:{payload:{type:Object as PropType<PaceResult>,required:true},record:{type:Object as PropType<LearningRecord>,required:true}},
  setup(props){return ()=>{
    const report=paceReportOf(props.payload,props.record)
    if(!report)return h('p',{role:'status'},'控时报告和当前父记录无法精确对应，暂不展示')
    return h('section',{class:'lr-modules pace-report','aria-label':'模块控时报告'},[
      h('h2','模块控时报告'),
      h('p','有效 '+time(report.activeMs)+' · 导航 '+time(report.navigationMs)+'（与普通考试总时长独立）'),
      h('div',{class:'lr-module-grid'},report.sections.map(s=>h('article',{key:s.key,'data-pace-module':s.key},[
        h('h3',s.name),h('p','预算 '+time(s.budgetMs)+' · 实耗 '+time(s.actualMs)+' · 剩余 '+time(s.remainingMs)),
        h('p','共 '+s.questionCount+' 题 · 已答 '+s.answeredCount+' · 正确率 '+(s.correctRate===null?'未知':Math.round(s.correctRate*100)+'%')),
        h('dl',{class:'pace-quadrants'},[
          h('dt','正确 · 正常'),h('dd',questions(s.correctNormal)),
          h('dt','正确 · 超时'),h('dd',questions(s.correctOvertime)),
          h('dt','错误 · 正常'),h('dd',questions(s.wrongNormal)),
          h('dt','错误 · 超时'),h('dd',questions(s.wrongOvertime)),
          h('dt','未答 / 待评 / 部分分'),h('dd',questions(s.unanswered)+' / '+questions(s.pending)+' / '+questions(s.partial)),
          h('dt','未知时间 / 缺答'),h('dd',questions(s.unknownTime)+' / '+questions(s.missingAnswer))
        ]),
        h('details',[h('summary','逐题控时'),h('ul',s.rows.map(r=>h('li',{key:r.position},'第 '+r.number+' 题 '+time(r.durationMs)+(r.overTime===null?' · 未知':r.overTime?' · 超时':' · 正常'))))])
      ])))
    ])
  }}
})
