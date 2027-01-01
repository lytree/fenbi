import {defineComponent,h,ref,type PropType} from 'vue'
import type {ClozeProjection} from '../../shared/domain/cloze-choices'
import './cloze-choice-control.scss'
export default defineComponent({name:'ClozeChoiceControl',props:{projection:{type:Object as PropType<ClozeProjection>,required:true},values:{type:Array as PropType<string[]>,required:true},locked:Boolean,onPick:Function as PropType<(index:number,value:string)=>void>},setup(p){
 const active=ref(Math.max(0,p.projection.blanks.findIndex((_,i)=>!p.values[i])))
 return()=>{const index=Math.min(active.value,p.projection.blanks.length-1),selected=p.values[index]??'',count=p.projection.blanks.length
  const choose=(value:string)=>{if(!p.locked)p.onPick?.(index,value)}
  const article=p.projection.chunks.flatMap((chunk,i)=>[h('span',{key:'text'+i},chunk),...(i<count?[h('button',{type:'button',class:'cloze-inline-gap',key:'gap'+i,'aria-label':'第 '+(i+1)+' 空：'+(p.values[i]||'未填'),'aria-pressed':index===i,disabled:p.locked,onClick:()=>{active.value=i}},p.values[i]||'['+(i+1)+']')]:[])])
  return h('section',{class:'cloze-choice-control','aria-label':'完形逐空选择'},[
    h('div',{class:'cloze-heading'},'完形阅读 · 点击文中空位选择'),h('div',{class:'cloze-passage'},article),
    h('div',{class:'cloze-heading'},'第 '+(index+1)+' 空 · '+p.values.filter(x=>x.trim()).length+'/'+count+' 空'),
    h('div',{class:'cloze-options',role:'group','aria-label':'本空选项'},p.projection.blanks[index].options.map((o,i)=>h('button',{type:'button',class:'cloze-option','aria-pressed':selected===o.text,'aria-label':'选择 '+o.id,disabled:p.locked,onClick:()=>choose(o.text)},[h('span',{class:'cloze-letter'},String.fromCharCode(65+i)),h('span',o.text)]))),
    h('div',{class:'cloze-actions'},[h('button',{type:'button',class:'ghost',disabled:p.locked||index===0,onClick:()=>active.value--},'上一空'),h('button',{type:'button',class:'ghost',disabled:p.locked||!selected,onClick:()=>choose('')},'清除此空'),h('button',{type:'button',class:'ghost',disabled:p.locked||index===count-1,onClick:()=>active.value++},'下一空')]),
    h('small',{role:'status'},'交卷后统一判分；当前可随时改选或清除')
  ])
 }
}})
