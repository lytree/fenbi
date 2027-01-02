import {describe,it,expect} from 'vitest'
import {mount} from '@vue/test-utils'
import {poemPreview,poemProjection} from '../shared/domain/poem-inline'
import PoemBlankAuthor from '../components/editor/PoemBlankAuthor'
import PoemInlineControl from '../components/exam/PoemInlineControl'
import {responseSpecIssues} from '../shared/domain/spec'
import type {Question} from '../types'
const stem='清泉石上流，明月松间照。\n空山不见人，但闻人语响。'
const q={type:'fill',stem,material:'',answer:'',_uid:1} as Question
const ranges=[{id:'p2',start:stem.indexOf('空山不见人'),end:stem.indexOf('空山不见人')+5},{id:'p1',start:0,end:5}]
describe('authored poem blanks',()=>{
 it('uses explicitly selected ranges, not the old answer; rejects inconsistent masked versions',()=>{
  const p=poemPreview(stem,ranges)!;expect(p.masked).toBe('[1]，明月松间照。\n[2]，但闻人语响。');expect(p.answers).toEqual(['清泉石上流','空山不见人']);expect(p.ids).toEqual(['p1','p2'])
  expect(poemPreview(stem,[{id:'p1',start:0,end:5},{id:'p2',start:3,end:7}])).toBeNull();expect(poemPreview(stem,[{id:'p1',start:stem.indexOf("\n"),end:stem.indexOf("\n")+1}])).toBeNull()
  const spec={version:1,kind:'blanks',expectedCount:2,blankIds:p.ids,poemInline:p.poemInline}
  expect(poemProjection(spec,{...q,stem:p.masked})?.chunks).toEqual(['','，明月松间照。\n','，但闻人语响。'])
  expect(poemProjection(spec,{...q,stem:p.masked+'改'})).toBeNull();expect(poemProjection({...spec,blankIds:['p2','p1']},{...q,stem:p.masked})).toBeNull()
  expect(responseSpecIssues(spec,{...q,stem:p.masked,answer:p.answers.join('||')})).toEqual([])
  expect(responseSpecIssues(spec,{...q,stem:p.masked+'改'}).some(x=>x.level==='error')).toBe(true)
 })
 it('explicit selection is staged; preview and cancellation do not apply',async()=>{
  const applied:any[]=[];const w=mount(PoemBlankAuthor,{props:{question:q,onApply:v=>applied.push(v)}})
  await w.get('button').trigger('click');const input=w.get('[aria-label="原诗题干选段"]').element as HTMLTextAreaElement
  input.setSelectionRange(0,5);await w.findAll('button').find(x=>x.text()==='添加选中的诗句空位')!.trigger('click')
  input.setSelectionRange(ranges[0].start,ranges[0].end);await w.findAll('button').find(x=>x.text()==='添加选中的诗句空位')!.trigger('click')
  await w.findAll('button').find(x=>x.text()==='预览文中设空')!.trigger('click');expect(applied).toHaveLength(0)
  await w.findAll('button').find(x=>x.text()==='确认应用设空')!.trigger('click');expect(applied[0].answers).toEqual(['清泉石上流','空山不见人']);expect(JSON.stringify(applied[0].poemInline)).not.toContain('清泉')
 })
 it('inline fields retain second-only state and can locate the missing first blank',async()=>{
  const p=poemPreview(stem,ranges)!;const projection=poemProjection({version:1,kind:'blanks',expectedCount:2,blankIds:p.ids,poemInline:p.poemInline},{...q,stem:p.masked})!
  const picks:any[]=[];const w=mount(PoemInlineControl,{attachTo:document.body,props:{projection,values:['','空山不见人'],onPick:(i,v)=>picks.push([i,v])}})
  expect((w.get('[aria-label="第 2 空答案"]').element as HTMLInputElement).value).toBe('空山不见人')
  await w.findAll('button').find(b=>b.text()==='定位漏空')!.trigger('click');expect(document.activeElement).toBe(w.get('[aria-label="第 1 空答案"]').element)
  await w.get('[aria-label="第 1 空答案"]').setValue('清泉石上流');expect(picks).toEqual([[0,'清泉石上流']]);w.unmount()
 })
})
