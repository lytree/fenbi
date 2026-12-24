import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import BoardRegionSelector, { pixelRegion, regionFromPoints } from '../features/annotation/BoardRegionSelector'

describe('白板区域导出',()=>{
  it('将反向拖拽约束在画布，并保留精确输出像素范围',()=>{
    const r=regionFromPoints({x:.75,y:.8},{x:-.2,y:.25})
    expect(r).toMatchObject({x:0,y:.25,width:.75})
    expect(r.height).toBeCloseTo(.55)
    expect(pixelRegion({x:.25,y:.25,width:.5,height:.5},1600,768)).toEqual({x:400,y:192,width:800,height:384})
    expect(pixelRegion({x:-.2,y:0,width:.4,height:1},1600,768)).toEqual({x:0,y:0,width:320,height:768})
    expect(()=>pixelRegion({x:2,y:0,width:.5,height:.5},1600,768)).toThrow()
  })
  it('键盘移动选区，确认时返回归一化坐标；取消不发出导出事件',async()=>{
    const w=mount(BoardRegionSelector)
    await w.trigger('keydown',{key:'ArrowRight'})
    await w.trigger('keydown',{key:'ArrowDown',shiftKey:true})
    await w.trigger('keydown',{key:'Enter'})
    expect(w.emitted('confirm')?.[0]?.[0]).toMatchObject({x:.27,y:.25,width:.5,height:.52})
    w.unmount()
    const canceled=mount(BoardRegionSelector)
    await canceled.trigger('keydown',{key:'Escape'})
    expect(canceled.emitted('cancel')).toHaveLength(1)
    expect(canceled.emitted('confirm')).toBeUndefined()
    canceled.unmount()
  })
})
