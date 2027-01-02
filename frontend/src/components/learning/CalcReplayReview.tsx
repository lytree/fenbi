import {defineComponent,h,type PropType} from 'vue'
import {graded,overTarget,durationLabel,targetLabel,type ReplayRoot} from '../../features/learning/calc-replay-web'
export default defineComponent({
  props:{
    roots:{type:Array as PropType<ReplayRoot[]>,required:true},filter:{type:String,required:true},
    selected:{type:Array as PropType<string[]>,required:true},batchCount:{type:Number,required:true},
    choose:{type:Function as PropType<(key:string,checked:boolean)=>void>,required:true},
    filterChange:{type:Function as PropType<(filter:'pending'|'wrong'|'over'|'met'|'unknown'|'all')=>void>,required:true},
    launch:{type:Function as PropType<()=>void>,required:true}
  },
  setup(p){
    const stateLabel={pending:'待达标',met:'已达标',unknown:'未判定',skipped:'未作答'}
    const labels=[['pending','待复盘'],['wrong','原答错误'],['over','原答超时'],['met','已达标'],['unknown','未判定'],['all','全部']] as const
    return ()=>h('section',{class:'lc-replay-view','aria-label':'速算错题和超时复盘'},[
      h('div',{class:'lc-replay-tabs',role:'group','aria-label':'复盘筛选'},labels.map(([value,label])=>h('button',{
        class:'ghost sm','aria-pressed':p.filter===value,onClick:()=>p.filterChange(value),key:value
      },label))),
      h('div',{class:'lc-replay-selection'},[
        h('span','已选 '+p.selected.length+' 题 · '+p.batchCount+' 个来源批次'),
        h('button',{class:'ghost sm',disabled:!p.roots.length,onClick:()=>p.roots.forEach(r=>p.choose(r.rootKey,true))},'全选本筛选'),
        h('button',{class:'ghost sm',disabled:!p.selected.length,onClick:()=>p.selected.forEach(key=>p.choose(key,false))},'取消选择'),
        h('button',{class:'primary',disabled:!p.selected.length||!p.batchCount,onClick:p.launch},'开始原题重练')
      ]),
      h('div',{class:'lc-replay-grid'},p.roots.map(root=>h('article',{class:'lc-replay-row',key:root.rootKey,'data-replay-root':root.rootKey,'data-replay-state':root.state},[
        h('label',{class:'lc-replay-select'},[
          h('input',{type:'checkbox',checked:p.selected.includes(root.rootKey),'aria-label':'选择原题 '+root.rootItem.prompt+' · '+root.rootKey.slice(-8),onChange:(ev:Event)=>p.choose(root.rootKey,(ev.target as HTMLInputElement).checked)}),
          h('b',root.rootItem.prompt),h('span',{class:'lc-replay-state'},stateLabel[root.state])
        ]),
        h('p','原场 '+root.rootGid.slice(-8)+' · '+(graded(root.rootItem)&&!root.rootItem.correct?'错误 ':'')+(overTarget(root.rootItem)?'超时':'')+' · 已练 '+root.attempts+' 次'),
        h('dl',[
          h('dt','原答'),h('dd',(root.rootItem.input??'未作答')+' · '+durationLabel(root.rootItem.durationMs)),
          h('dt','最近答'),h('dd',(root.latest.input??'未作答')+' · '+durationLabel(root.latest.durationMs)),
          h('dt','目标'),h('dd',targetLabel(root.rootItem.targetMs)),
          h('dt','正确答案'),h('dd',root.rootItem.parameters.correctAnswer??String(root.rootItem.parameters.correctValue))
        ])
      ]))),
      !p.roots.length?h('p',{class:'lc-empty'},'暂无符合该筛选的冻结题次'):null
    ])
  }
})
