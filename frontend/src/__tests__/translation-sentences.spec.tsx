import {mount} from '@vue/test-utils'
import {reactive} from 'vue'
import {expect,it} from 'vitest'
import {blankQuestion} from '../store'
import SpecEditor from '../components/editor/SpecEditor'
import TranslationSentenceControl,{canTranslateBySentence} from '../components/exam/TranslationSentenceControl'
import {paperTextConfigFrom} from '../shared/domain/longText'
import {responseSpecIssues,responseSpecOf,specObject} from '../shared/domain/spec'
import {translationSentences,sentenceAnswer,sentenceDraft,readableTranslation} from '../shared/domain/translation-sentences'
const parts=[{id:'s1',text:'First sentence.'},{id:'s2',text:'Second sentence.'}]
const question=()=>{const q=blankQuestion('subjective');q.stem='Translate both sentences.';q.material='First sentence.\nSecond sentence.';q.answer='Do not derive answers from this';q.responseSpec={version:1,kind:'longText',taskKind:'translation',translationSentences:parts,countUnit:'words',hardMax:false};return q}
it('author config requires explicit IDs and exact source, and editor writes only its declared fields',async()=>{
 const q=reactive(question());q.responseSpec={version:1,kind:'longText',taskKind:'translation',future:'retained'}
 const w=mount(SpecEditor,{props:{question:q}});await w.get('textarea[aria-label="翻译分句配置"]').setValue('s1|First sentence.\ns2|Second sentence.');expect(specObject(responseSpecOf(q))).toMatchObject({translationSentences:parts,future:'retained'});expect(responseSpecIssues(responseSpecOf(q),q)).toEqual([])
 await w.get('textarea[aria-label="翻译分句配置"]').setValue('s1|Invented.\ns1|Second sentence.');expect(responseSpecIssues(responseSpecOf(q),q).some(x=>x.level==='error')).toBe(true);expect(canTranslateBySentence(q,'' )).toBe(false);w.unmount()
})
it('strict framed text survives trim, only second row, internal fake markers and newlines; wrong sources stay raw',()=>{
 const q=question(),items=translationSentences(specObject(responseSpecOf(q))!,q.type,q.stem,q.material)!,value='  second row\n【句:s1|2】\n😀  ',text=sentenceAnswer(items,{s2:value});expect(text.trim()).toBe(text);expect(sentenceDraft(items,text)).toEqual({s2:value});expect(readableTranslation(q,text)).toBe('第 1 句：未作答\n第 2 句：'+value)
 expect(sentenceDraft(items,'【句:s2】old text')).toBeNull();expect(sentenceDraft(items,text.replace('v1:','v2:'))).toBeNull();expect(sentenceDraft([...items].reverse(),text)).toBeNull();expect(readableTranslation({...q,material:'Changed'},text)).toBeNull();expect(sentenceAnswer(items,{s1:' ',s2:''})).toBe('')
})
it('separate actual inputs preserve and restore independently, count excludes framing, locked edit does not write',async()=>{
 const q=question();let stored='';const w=mount(TranslationSentenceControl,{props:{question:q,value:'',config:paperTextConfigFrom({}),onInput:v=>{stored=v;void w.setProps({value:v})}}});await w.get('[aria-label="第 2 句译文"]').setValue('two words');expect(w.text()).toContain('2 词');expect(w.text()).toContain('1/2');expect((w.get('[aria-label="第 1 句译文"]').element as HTMLTextAreaElement).value).toBe('');const saved=stored;w.unmount()
 const r=mount(TranslationSentenceControl,{props:{question:q,value:saved,config:paperTextConfigFrom({}),onInput:v=>{stored=v;void r.setProps({value:v})}}});expect((r.get('[aria-label="第 2 句译文"]').element as HTMLTextAreaElement).value).toBe('two words');await r.get('[aria-label="第 1 句译文"]').setValue('one');expect(readableTranslation(q,stored)).toContain('第 2 句：two words');await r.setProps({locked:true});const before=stored;await r.get('[aria-label="第 2 句译文"]').setValue('changed');expect(stored).toBe(before);r.unmount()
})
