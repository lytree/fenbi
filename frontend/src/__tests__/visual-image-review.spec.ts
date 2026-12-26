import { describe, expect, it } from 'vitest'
import { cropBetween, initialImageReview, project, unproject, ReviewHistory, reviewImageBinding, trustedReviewImage } from '../features/learning/visual-image-review'
describe('G1 原图复盘',()=>{
  const r={gid:'record-1',status:'done',submittedAt:2}
  const q={gid:'q-1',position:0,hasSnapshot:true,snapshotFingerprint:'a'.repeat(64),snapshotSourceQuestionRev:3}
  it('仅接受已提交锁定题次及有效历史快照',()=>{
    expect(reviewImageBinding(r,q)).not.toBeNull()
    expect(reviewImageBinding({...r,status:'submitted'},q)).not.toBeNull()
    for(const status of ['','ongoing','abandoned','partial','practice'])expect(reviewImageBinding({...r,status},q)).toBeNull()
    expect(reviewImageBinding({...r,submittedAt:0},q)).toBeNull()
    expect(reviewImageBinding(r,{...q,hasSnapshot:false})).toBeNull()
    expect(reviewImageBinding(r,{...q,snapshotSourceQuestionRev:undefined})).toBeNull()
    expect(reviewImageBinding(r,{...q,snapshotFingerprint:'new-current'})).toBeNull()
    expect(reviewImageBinding(r,{...q,position:1})).not.toBe(reviewImageBinding(r,q))
    expect(reviewImageBinding(r,{...q,snapshotSourceQuestionRev:4})).not.toBe(reviewImageBinding(r,q))
  })
  it('拒绝跨源、追踪参数、资源跳转、脚本、本地任意路径及非栅格',()=>{
    const origin='http://127.0.0.1:19876',path='/v1/files/23456789-1234-4567-9123-123456789abc'
    expect(trustedReviewImage(path,origin)).toBe(origin+path)
    expect(trustedReviewImage(origin+path,origin)).toBe(origin+path)
    expect(trustedReviewImage('data:image/png;base64,aGVsbG8=',origin)).not.toBeNull()
    for(const src of ['https://outside.test'+path,path+'?q=1',path+'#x',path+'/a','/api/img?p=c:/private.png',
      'file:///private.png','data:image/svg+xml;base64,aGVsbG8=','javascript:alert(1)','/v1/files/../private.png','//outside.test'+path])
      expect(trustedReviewImage(src,origin)).toBeNull()
  })
  it('旋转镜像裁剪双向一致，并保持标记原图位置',()=>{
    const p={x:.3,y:.7}
    for(let turns=0;turns<4;turns++)for(const mirrorX of [true,false])for(const mirrorY of [true,false]){
      const s={...initialImageReview(),turns,mirrorX,mirrorY,crop:{x:.2,y:.3,w:.6,h:.6}}
      const original=unproject(project(p,s),s)
      expect(original.x).toBeCloseTo(p.x);expect(original.y).toBeCloseTo(p.y)
      const crop=cropBetween({x:.1,y:.1},{x:.9,y:.9},s)!
      expect(crop.w).toBeCloseTo(.48);expect(crop.h).toBeCloseTo(.48)
      expect(cropBetween({x:.4,y:.4},{x:.4,y:.4},s)).toBeNull()
    }
  })
  it('撤销重做不改原题状态，复位及历史仅存在于新实例',()=>{
    const h=new ReviewHistory(),initial=h.state
    h.change({...h.state,turns:1})
    h.change({...h.state,overlay:1,marks:[[{x:.2,y:.3},{x:.4,y:.5}]]})
    h.undo();expect(h.state.turns).toBe(1);expect(h.state.overlay).toBe(-1)
    h.redo();expect(h.state.overlay).toBe(1);expect(h.state.marks).toHaveLength(1)
    h.undo();h.change(initialImageReview());expect(h.canRedo).toBe(false)
    expect(initial).toEqual(initialImageReview());expect(new ReviewHistory().state).toEqual(initial)
    for(let i=0;i<50;i++)h.change({...h.state,turns:i%4})
    let n=0;while(h.canUndo){h.undo();n++}expect(n).toBe(40)
  })
})
