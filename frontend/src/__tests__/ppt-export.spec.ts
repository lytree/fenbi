import { describe,expect,it } from 'vitest'
import { pageSlices,PPT_MAX_SLIDES } from '../features/annotation/ppt-export'

describe('PPTX 题面分页',()=>{
  it('默认 563px 的普通页面保持一页',()=>{
    expect(pageSlices(563,[90,220,400])).toEqual([{top:0,height:563}])
  })
  it('在段落边界拆分，不切开单个超高图表且完整保留内容',()=>{
    const pages=pageSlices(1900,[180,400,1100,1500,1890])
    expect(pages.some(p=>p.height===700)).toBe(true)
    expect(pages.reduce((sum,p)=>sum+p.height,0)).toBe(1900)
    pages.slice(1).forEach((p,i)=>expect(p.top).toBe(pages[i].top+pages[i].height))
  })
  it('拒绝异常尺寸和超量分页',()=>{
    expect(()=>pageSlices(Number.NaN,[])).toThrow()
    expect(()=>pageSlices(PPT_MAX_SLIDES+1,Array.from({length:PPT_MAX_SLIDES},(_,i)=>i+1),1)).toThrow()
  })
})
