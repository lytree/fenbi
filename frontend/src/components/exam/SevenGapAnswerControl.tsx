import {defineComponent,h,type PropType} from 'vue'
import type {Question} from '../../types'
import type {ExamResponse} from '../../features/exam/exam'
import {sevenGapProjection,validGapScratch,type GapScratch} from '../../features/exam/seven-gaps'
import {renderInline} from '../../shared/render/markdown'
import './seven-gap-answer-control.scss'

export default defineComponent({
 name:'SevenGapAnswerControl',
 props:{question:{type:Object as PropType<Question>,required:true},response:{type:Object as PropType<ExamResponse>,required:true},scratch:Object as PropType<GapScratch>,locked:Boolean,onScratch:Function as PropType<(draft:GapScratch)=>void>,onAnswer:Function as PropType<()=>void>},
 setup(p){return()=>{
   const proj=sevenGapProjection(p.question);if(!proj)return null
   const draft=validGapScratch(proj,p.scratch),gap=draft.gap,labels=new Map(proj.lefts.map((x,i)=>[x.id,'第 '+(i+1)+' 空']))
   const selected=p.response.pairs[gap],excluded=new Set(draft.excluded[gap]??[])
   const edit=(v:Partial<GapScratch>)=>{if(!p.locked)p.onScratch?.({...draft,...v})}
   const remove=(id:string)=>{if(p.locked)return;const next={...p.response.pairs};delete next[id];p.response.pairs=next;p.response.text='';p.onAnswer?.()}
   const assign=(id:string)=>{if(p.locked||excluded.has(id)||Object.entries(p.response.pairs).some(([k,v])=>k!==gap&&v===id))return;p.response.pairs={...p.response.pairs,[gap]:id};p.response.text='';p.onAnswer?.()}
   const btn=(text:string,attrs:Record<string,unknown>)=>h('button',{type:'button',class:'ghost',...attrs},text)
   const heading=(text:string,meta:string)=>h('div',{class:'gap-heading'},[h('b',text),h('span',meta)])
   return h('section',{class:'seven-gap-control','aria-label':'七选五作答'},[
    heading('阅读与空位',Object.keys(p.response.pairs).length+'/'+proj.lefts.length),
    h('div',{class:'gap-reading-modes'},[btn('当前段',{disabled:p.locked,'aria-pressed':draft.mode==='paragraph',onClick:()=>edit({mode:'paragraph'})}),btn('全文',{disabled:p.locked,'aria-pressed':draft.mode==='full',onClick:()=>edit({mode:'full'})})]),
    h('div',{class:'gap-reading','aria-label':'阅读材料'},(draft.mode==='full'?proj.paragraphs:[proj.paragraphs[proj.paragraphByGap[gap]]]).map((text,i)=>h('p',{key:i,style:{whiteSpace:'pre-wrap'}},text))),
    h('div',{class:'gap-nav',role:'group','aria-label':'选择空位'},proj.lefts.map((l,i)=>btn(String(i+1)+(p.response.pairs[l.id]?' ✓':''),{key:l.id,'aria-pressed':l.id===gap,disabled:p.locked,onClick:()=>edit({gap:l.id})}))),
    heading(labels.get(gap)??gap,selected?'已选 '+selected:'未作答'),
    h('div',{class:'gap-candidates'},proj.rights.map((right,i)=>{
     const usedBy=Object.entries(p.response.pairs).find(([,v])=>v===right.id)?.[0],owned=usedBy===gap,occupied=!!usedBy&&!owned,marked=excluded.has(right.id)
     return h('div',{class:['gap-candidate',marked?'gap-excluded':'',owned?'gap-owned':''],key:right.id},[
      h('span',{class:'gap-letter'},String.fromCharCode(65+i)),
      h('div',{class:'gap-option-text'},[h('span',{innerHTML:renderInline(right.text)}),h('small',{hidden:!usedBy&&!marked},occupied?'已用于 '+(labels.get(usedBy!)??usedBy):owned?'本空已选':marked?'本空已排除':'')]),
      h('div',{class:'gap-actions',hidden:p.locked},[btn(usedBy?'解除':'选择',{'aria-label':usedBy?'解除 '+(labels.get(usedBy)??usedBy)+' 的 '+right.id:'选择 '+right.id,disabled:p.locked||(!usedBy&&marked),onClick:()=>usedBy?remove(usedBy):assign(right.id)}),btn(marked?'恢复':'排除',{'aria-pressed':marked,'aria-label':(marked?'恢复 ':'排除 ')+right.id,disabled:p.locked||owned,onClick:()=>{const next=new Set(excluded);marked?next.delete(right.id):next.add(right.id);edit({excluded:{...draft.excluded,[gap]:[...next]}})}})])
     ])
    }))
   ])
 }}
})
