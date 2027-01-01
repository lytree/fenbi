import {defineComponent,h,ref,type PropType} from 'vue'
import type {PoemProjection} from '../../shared/domain/poem-inline'
import './poem-inline.scss'
export default defineComponent({name:'PoemInlineControl',props:{projection:{type:Object as PropType<PoemProjection>,required:true},values:{type:Array as PropType<string[]>,required:true},locked:Boolean,onPick:{type:Function as PropType<(index:number,value:string)=>void>,required:true}},setup(p){
 const active=ref(0),inputs=new Map<number,HTMLInputElement>()
 const focus=(i:number)=>{active.value=i;inputs.get(i)?.focus()}
 return()=>h('section',{class:'poem-inline-control','aria-label':'诗文文中填空'},[
 h('div',{class:'poem-inline-passage'},p.projection.chunks.flatMap((chunk,i)=>[h('span',{key:'text'+i},chunk),...(i<p.projection.ids.length?[h('input',{key:p.projection.ids[i],ref:(el:any)=>{if(el)inputs.set(i,el);else inputs.delete(i)},class:'poem-inline-input','aria-label':'第 '+(i+1)+' 空答案',placeholder:'第 '+(i+1)+' 空',value:p.values[i]??'',disabled:p.locked,onFocus:()=>active.value=i,onInput:(e:Event)=>p.onPick(i,(e.target as HTMLInputElement).value),onKeydown:(e:KeyboardEvent)=>{if(e.key==='Enter'&&i<p.projection.ids.length-1){e.preventDefault();focus(i+1)}}})]:[])])),
 h('div',{class:'poem-inline-nav'},[h('button',{type:'button',class:'ghost',disabled:p.locked||active.value===0,onClick:()=>focus(active.value-1)},'上一空'),h('button',{type:'button',class:'ghost',disabled:p.locked||!p.values.some((_,i)=>!p.values[i]?.trim())&&p.values.length>=p.projection.ids.length,onClick:()=>{const i=p.projection.ids.findIndex((_,i)=>!p.values[i]?.trim());if(i>=0)focus(i)}},'定位漏空'),h('button',{type:'button',class:'ghost',disabled:p.locked||active.value>=p.projection.ids.length-1,onClick:()=>focus(active.value+1)},'下一空')]),
 h('small',{role:'status'},'已填 '+p.projection.ids.filter((_,i)=>p.values[i]?.trim()).length+'/'+p.projection.ids.length+' 空')
 ])
}})
