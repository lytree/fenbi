import {describe,it,expect} from 'vitest'
import {frozenStructuredLabels} from '../shared/domain/frozen-structured-review'
import type {LearningAnswer} from '../features/learning/learning-model'
const base=(extra:Partial<LearningAnswer>):LearningAnswer=>({type:'match',hasSnapshot:true,stem:'',material:'',answer:'',options:[],...extra} as LearningAnswer)
describe('frozen structured review explicit stable candidate labels',()=>{
 it('valid partial pairs and actual order use exact public labels only',()=>{
  const responseJson={kind:'match',lefts:[{id:'a:1',text:'左一'},{id:'a',text:'左二'}],rights:[{id:'r1',text:'右一'},{id:'r2',text:'右二'}]}
  expect(frozenStructuredLabels(base({responseJson,answer:'a:1=r1\r\na=r2',answerState:{pairs:{'a:1':'r2'}}}))).toEqual({reference:'左一 → 右一\n左二 → 右二',user:'左一 → 右二'})
  expect(frozenStructuredLabels(base({type:'order',responseJson:{kind:'order',fragments:[{id:'f1',text:'先'},{id:'f2',text:'后'}]},answer:'["f1","f2"]',answerState:{order:['f2']}}))).toEqual({reference:'先 → 后',user:'后'})
 })
 it('unknown/malformed/reference or user mappings are not partially relabeled',()=>{
  const responseJson={kind:'match',lefts:[{id:'l1',text:'左一'},{id:'l2',text:'左二'}],rights:[{id:'r1',text:'右一'},{id:'r2',text:'右二'}]}
  expect(frozenStructuredLabels(base({responseJson,answer:'l1=r1;invalid',answerState:{pairs:{l1:'r1',l2:'r1'}}}))).toEqual({reference:null,user:null})
  expect(frozenStructuredLabels(base({responseJson,hasSnapshot:false}))).toBeNull()
  expect(frozenStructuredLabels(base({responseJson:{kind:'match',lefts:[{id:'l1',text:'左一'}]},answer:'l1=r1'}))).toBeNull()
  expect(frozenStructuredLabels(base({type:'order',responseJson:{kind:'order',fragments:[{id:'f1',text:'先'},{id:'f2',text:'后'}]},answer:'f1,unknown',answerState:{order:['f1','f1']}}))).toEqual({reference:null,user:null})
 })
})