import {describe,it,expect} from 'vitest'
import vectors from '../../../tools/contracts/visual-vector-vectors.json'
import {validateVectorScene,vectorFrame,vectorMatchesQuestion} from '../features/learning/visual-vector'
describe('G2 手工矢量合同',()=>{
  const fresh=()=>structuredClone(vectors.scene)
  it('同一斜线先翻转再旋转，各步坐标一致且原始合同不变',()=>{
    const before=JSON.stringify(vectors.scene)
    const result=validateVectorScene(vectors.scene);expect(result.issues).toEqual([])
    const s=result.scene!
    for(const frame of vectors.frames){
      const line=vectorFrame(s,frame.index).find(e=>e.id==='line')!
      line.points.forEach((p,i)=>{expect(p.x).toBeCloseTo(frame.line[i]!.x);expect(p.y).toBeCloseTo(frame.line[i]!.y)})
    }
    expect(JSON.stringify(s)).toBe(before)
    expect(vectorMatchesQuestion(s,'q1',1)).toBe(true)
    expect(vectorMatchesQuestion(s,'q1',2)).toBe(false)
  })
  it('拒绝未知字段、缺失资源、悬空引用、重叠组、未获准操作和越界累计步骤',()=>{
    expect(validateVectorScene({...fresh(),script:'alert(1)'}).scene).toBeNull()
    expect(validateVectorScene({...fresh(),assetHashes:['x']}).scene).toBeNull()
    let s=fresh();s.steps[0]!.targetId='absent';expect(validateVectorScene(s).issues).toEqual(['TARGET_NOT_FOUND'])
    s=fresh();s.groups.push({...s.groups[0]!,id:'overlap'});expect(validateVectorScene(s).issues).toEqual(['INVALID_GROUP'])
    s=fresh();s.elements[0]!.allowedOperations=[];expect(validateVectorScene(s).issues).toEqual(['OPERATION_FORBIDDEN'])
    s=fresh();s.steps.push({id:'out',label:'越界',targetType:'group',targetId:'group',operation:'translate',quarterTurns:0,dx:1,dy:0})
    expect(validateVectorScene(s).issues).toEqual(['OUTSIDE_VIEWPORT'])
  })
})
