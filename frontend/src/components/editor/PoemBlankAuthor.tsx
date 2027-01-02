import {defineComponent,h,ref,type PropType} from 'vue'
import {poemPreview,type PoemRange} from '../../shared/domain/poem-inline'
import type {Question} from '../../types'
export default defineComponent({name:'PoemBlankAuthor',props:{question:{type:Object as PropType<Question>,required:true},onApply:{type:Function as PropType<(value:NonNullable<ReturnType<typeof poemPreview>>)=>void>,required:true}},setup(p){
 const source=ref(p.question.stem),ranges=ref<PoemRange[]>([]),selected=ref<HTMLTextAreaElement|null>(null),preview=ref<ReturnType<typeof poemPreview>>(null),error=ref(''),counter=ref(0),open=ref(false)
 const reset=()=>{source.value=p.question.stem;ranges.value=[];preview.value=null;error.value='';counter.value=0;open.value=true}
 const add=()=>{const e=selected.value;if(!e)return;const next={id:'p'+(++counter.value),start:e.selectionStart,end:e.selectionEnd};const all=[...ranges.value,next];if(!poemPreview(source.value,all)){error.value='请选择不重叠、非空白、单行且不含既有空位的原诗句';return}ranges.value=all;preview.value=null;error.value=''}
 return()=>h('section',{class:'spec-block','aria-label':'古诗文设空'},[
 h('button',{type:'button',class:'ghost',onClick:reset},'从原题干选择诗句设空'),
 open.value?h('div',{},[
 h('p',{class:'mini-hint'},'仅使用当前未设空的原题干；共享材料保持不变。选择原句中需要遮挡的文字，逐处添加。'),
 h('textarea',{ref:selected,readonly:true,rows:5,class:'field','aria-label':'原诗题干选段',value:source.value}),
 h('button',{type:'button',class:'ghost',onClick:add},'添加选中的诗句空位'),
 ...ranges.value.map(r=>h('div',{key:r.id},[h('span',source.value.slice(r.start,r.end)),h('button',{type:'button',class:'ghost','aria-label':'移除 '+r.id,onClick:()=>{ranges.value=ranges.value.filter(x=>x.id!==r.id);preview.value=null}},'移除') ])),
 h('button',{type:'button',class:'ghost',disabled:!ranges.value.length,onClick:()=>{preview.value=poemPreview(source.value,ranges.value);if(!preview.value)error.value='空位配置无效'}},'预览文中设空'),
 preview.value?h('div',{class:'spec-block','aria-label':'遮挡预览'},[h('pre',{style:{whiteSpace:'pre-wrap'}},preview.value.masked),h('p','现有参考答案将替换为本次选句，可继续按空编辑。'),h('button',{type:'button',class:'primary',onClick:()=>{if(p.question.stem!==source.value||p.question.material.trim()){error.value='原题已变更或存在共享材料，请取消后重新选择';return}if(preview.value){p.onApply(preview.value);open.value=false}}},'确认应用设空')]):null,
 h('button',{type:'button',class:'ghost',onClick:()=>{open.value=false;ranges.value=[];preview.value=null;error.value=''}},'取消设空'),error.value?h('p',{role:'alert'},error.value):null
 ]):null])
}})
