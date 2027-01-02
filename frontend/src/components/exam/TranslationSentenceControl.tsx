import {defineComponent,h,type PropType} from 'vue'
import type {Question} from '../../types'
import {responseSpecOf,specObject} from '../../shared/domain/spec'
import {translationSentences,sentenceAnswer,sentenceDraft,sentenceContent} from '../../shared/domain/translation-sentences'
import {acceptsLongTextEdit,longTextRulesFor,longTextStatus,longTextUnit,longTextWarning,type PaperTextConfig} from '../../shared/domain/longText'
import './translation-sentence-control.scss'
export function canTranslateBySentence(q:Question,text:string){const items=translationSentences(specObject(responseSpecOf(q))??{},q.type,q.stem,q.material);return !!items&&sentenceDraft(items,text)!==null}
export default defineComponent({name:'TranslationSentenceControl',props:{question:{type:Object as PropType<Question>,required:true},value:{type:String,required:true},config:{type:Object as PropType<PaperTextConfig>,required:true},locked:Boolean,onInput:Function as PropType<(value:string)=>void>,onBlur:Function as PropType<()=>void>},setup(p){return()=>{
 const items=translationSentences(specObject(responseSpecOf(p.question))??{},p.question.type,p.question.stem,p.question.material);if(!items)return null;const parts=sentenceDraft(items,p.value);if(!parts)return null
 const rules=longTextRulesFor(p.question,p.config),text=sentenceContent(items,parts),status=longTextStatus(rules,text)
 return h('section',{class:'translation-sentences','aria-label':'逐句翻译'},[
  h('div',{class:'translation-sentence-meta'},'逐句翻译 · '+items.filter(i=>parts[i.id]?.trim()).length+'/'+items.length+' 句'),
  ...items.map((item,i)=>h('label',{class:'translation-sentence',key:item.id},[
    h('span',{class:'translation-sentence-source'},(i+1)+'. '+item.text),
    h('textarea',{rows:2,class:'field translation-sentence-input','aria-label':'第 '+(i+1)+' 句译文',value:parts[item.id]??'',disabled:p.locked,placeholder:'写下本句译文',onInput:(e:Event)=>{const el=e.target as HTMLTextAreaElement;if(p.locked){el.value=parts[item.id]??'';return}const next={...parts,[item.id]:el.value};if(!acceptsLongTextEdit(text,sentenceContent(items,next),rules)){el.value=parts[item.id]??'';return}p.onInput?.(sentenceAnswer(items,next))},onBlur:()=>p.onBlur?.()})])),
  h('div',{class:'translation-sentence-meta','aria-live':'polite'},status.count+' '+longTextUnit(rules)),longTextWarning(rules,status)?h('div',{role:'status'},longTextWarning(rules,status)??''):null
 ])
}}})
