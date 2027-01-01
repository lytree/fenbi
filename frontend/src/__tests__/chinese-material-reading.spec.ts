import {describe,it,expect} from 'vitest'
import {chineseMaterialReadingKey,getChineseMaterialReadingPosition,saveChineseMaterialReadingPosition} from '../shared/domain/chinese-material-reading'
describe('browser-only Chinese writing material reading state',()=>{
 const key=(identity='local',record='r1',question='q1',material='冻结原文',profile='CHINESE',subject='')=>chineseMaterialReadingKey(identity,record,question,material,profile,subject)
 it('only restores exact owner, record, question and frozen material',()=>{
  const map=new Map<string,string>(),storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>map.set(k,v)}
  const k=key();saveChineseMaterialReadingPosition(storage,k,1200)
  expect(getChineseMaterialReadingPosition(storage,k)).toBe(1200)
  for(const different of [key('other'),key('local','r2'),key('local','r1','q2'),key('local','r1','q1','改写原文'),key('local','r1','q1','冻结原文','MATH')])expect(getChineseMaterialReadingPosition(storage,different)).toBe(0)
  expect([...map.values()].join('')).not.toContain('冻结原文')
  expect(key('local','r1','q1','冻结原文','GENERAL','语文')).toBe(k)
 })
 it('bounded, corrupt or private storage never interferes with writing',()=>{
  const map=new Map<string,string>(),storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>map.set(k,v)}
  for(let i=0;i<102;i++)saveChineseMaterialReadingPosition(storage,key('local','r'+i),i+1)
  expect(getChineseMaterialReadingPosition(storage,key('local','r0'))).toBe(0)
  expect(getChineseMaterialReadingPosition(storage,key('local','r101'))).toBe(102)
  expect(getChineseMaterialReadingPosition({getItem:()=>'{!'},key())).toBe(0)
  expect(()=>saveChineseMaterialReadingPosition({getItem:()=>null,setItem:()=>{throw Error('private')}},key(),100)).not.toThrow()
 })
})
