import {describe,it,expect} from 'vitest'
import {frozenNumericReview} from '../shared/domain/numeric-review'

describe('frozen explicit numeric configuration only',()=>{
 const spec={kind:'number',number:{toleranceAbs:0.1,toleranceRel:0.02,toleranceMode:'abs_and_rel',unit:'cm',unitRequired:true,unitAliases:{厘米:'cm'}}}
 it('supports frozen nested or flat exact fields, not current bank or absent metadata',()=>{
  const actual=frozenNumericReview('fill',spec,true)!
  expect(actual).toContain('绝对容差 0.1');expect(actual).toContain('相对容差（比例） 0.02');expect(actual).toContain('绝对与相对容差均满足');expect(actual).toContain('单位必填');expect(actual).toContain('厘米=cm')
  expect(frozenNumericReview('fill',{kind:'number',unit:'cm',unitRequired:false},true)).toContain('单位可省略')
  expect(frozenNumericReview('fill',spec,false)).toBeNull();expect(frozenNumericReview('subjective',spec,true)).toBeNull()
  expect(frozenNumericReview('fill',{kind:'number'},true)).toBeNull();expect(frozenNumericReview('fill',{kind:'blanks',unit:'cm'},true)).toBeNull()
 })
 it('does not guess ambiguous/malformed fields or omitted criteria',()=>{
  for(const number of [{toleranceAbs:-1},{toleranceRel:'0.1'},{toleranceMode:'unknown'},{unitRequired:true},{unitAliases:{cm:3}}])expect(frozenNumericReview('fill',{kind:'number',number},true)).toBeNull()
  const text=frozenNumericReview('fill',{kind:'number',number:{toleranceAbs:0}},true)!
  expect(text).toContain('绝对容差 0');expect(text).not.toContain('容差模式');expect(text).not.toContain('单位')
  expect(frozenNumericReview('fill',{kind:'number',number:{},unit:'cm'},true)).toBeNull()
 })
})