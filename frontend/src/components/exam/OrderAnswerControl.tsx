import {defineComponent,type PropType} from 'vue'
import type {Question} from '../../types'
import {displayOrder,orderItems,type ExamResponse} from '../../features/exam/exam'
import {renderInline} from '../../shared/render/markdown'
import './order-answer-control.scss'

/** Shared learner/editor answer UI. Only an explicit user action changes existing answer state. */
export default defineComponent({
 name:'OrderAnswerControl',
 props:{question:{type:Object as PropType<Question>,required:true},response:{type:Object as PropType<ExamResponse>,required:true},locked:Boolean,onChange:Function as PropType<(instant:boolean)=>void>},
 setup(p){
  const setOrder=(ids:string[])=>{if(p.locked)return;p.response.order=ids;p.response.text='';p.onChange?.(true)}
  return()=>{
   const items=orderItems(p.question),ordered=displayOrder(p.question,p.response),labels=new Map(items.map(x=>[x.id,x.text]))
   const reliable=items.length>0&&new Set(ordered).size===ordered.length&&ordered.every(id=>labels.has(id))
   if(!reliable)return <textarea class="le-textarea exam-textarea" aria-label="排序文字作答" rows={5} disabled={p.locked} value={p.response.text||p.response.order.join(',')} placeholder="按顺序填写片段编号（以逗号分隔）" onInput={e=>{if(p.locked)return;p.response.order=[];p.response.text=(e.target as HTMLTextAreaElement).value;p.onChange?.(false)}}/>
   const move=(i:number,delta:number)=>{const target=i+delta;if(target<0||target>=ordered.length)return;const next=ordered.slice();[next[i],next[target]]=[next[target],next[i]];setOrder(next)}
   return <section class="order-answer-control">
    <div class="order-answer-header"><b>已选序列</b><span>{ordered.length}/{items.length}</span></div>
    <div class="order-active" aria-label="已选序列">{ordered.length?ordered.map((id,i)=><div class="order-answer-row" key={id}><b>{i+1}</b><span innerHTML={renderInline(labels.get(id)??id)}/><div class="order-answer-actions"><button type="button" aria-label={'上移第 '+(i+1)+' 项'} disabled={p.locked||i===0} onClick={()=>move(i,-1)}>↑</button><button type="button" aria-label={'下移第 '+(i+1)+' 项'} disabled={p.locked||i===ordered.length-1} onClick={()=>move(i,1)}>↓</button><button type="button" aria-label={'移除第 '+(i+1)+' 项'} disabled={p.locked} onClick={()=>setOrder(ordered.filter(x=>x!==id))}>×</button></div></div>):<p class="order-empty">尚未加入片段</p>}</div>
    {!p.locked?<><div class="order-answer-header"><b>待选片段</b><span>点击加入</span></div><div class="order-available" aria-label="待选片段">{items.filter(x=>!ordered.includes(x.id)).map(x=><button type="button" key={x.id} class="order-available-button" onClick={()=>setOrder([...ordered,x.id])}><span>＋</span><span innerHTML={renderInline(x.text)}/></button>)}</div><button type="button" class="ghost order-clear" disabled={!ordered.length} onClick={()=>setOrder([])}>全部清除（未答）</button></>:null}
   </section>
  }
 }
})
