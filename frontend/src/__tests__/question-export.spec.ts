import { describe,expect,it } from 'vitest'
import { cropGeometry, includeQuestionNode, mapQuestionRegion, visibleQuestionArea } from '../features/annotation/question-export'
describe('讲题可见区域 PNG',()=>{
  it('把滚动、缩放后的可见矩形准确映射回逻辑题面',()=>{
    const page=document.createElement('div'),viewport=document.createElement('div')
    Object.defineProperties(viewport,{clientWidth:{value:400},clientHeight:{value:300},clientLeft:{value:0},clientTop:{value:0}})
    page.getBoundingClientRect=()=>({left:100,top:-100,right:600,bottom:900,width:500,height:1000,x:100,y:-100,toJSON(){}} as DOMRect)
    viewport.getBoundingClientRect=()=>({left:120,top:50,right:520,bottom:350,width:400,height:300,x:120,y:50,toJSON(){}} as DOMRect)
    const area=visibleQuestionArea(page,viewport)!
    expect(area).toEqual({left:120,top:50,width:400,height:300,region:{x:.04,y:.15,width:.8,height:.3}})
    const mapped=mapQuestionRegion(area.region,{x:.25,y:.25,width:.5,height:.5})
    expect(mapped.x).toBeCloseTo(.24);expect(mapped.y).toBeCloseTo(.225);expect(mapped.width).toBeCloseTo(.4);expect(mapped.height).toBeCloseTo(.15)
    const crop=cropGeometry(1000,2000,mapped)
    expect(crop.left).toBeCloseTo(240);expect(crop.top).toBeCloseTo(450)
    expect(crop.pixelWidth).toBe(640);expect(crop.pixelHeight).toBe(480)
  })
  it('限制长页面输出像素并拒绝空选区',()=>{
    const full=cropGeometry(1000,50000)
    expect(full.pixelHeight).toBeLessThanOrEqual(8192)
    expect(full.pixelHeight*full.pixelWidth).toBeLessThanOrEqual(12_000_000)
    expect(()=>cropGeometry(1000,500,{x:2,y:0,width:1,height:1})).toThrow()
  })
  it('不复制折叠解析、编辑控件或选区，保留可见文字笔记',()=>{
    const root=document.createElement('div')
    root.innerHTML='<details><summary>查看解析</summary><div class="hidden-body">秘密解析</div></details><div class="awb-text-editor">编辑</div><button class="awb-text-note">笔记</button><div class="awb-question-region">选区</div>'
    document.body.append(root)
    expect(includeQuestionNode(root.querySelector('summary')!)).toBe(true)
    expect(includeQuestionNode(root.querySelector('.hidden-body')!)).toBe(false)
    expect(includeQuestionNode(root.querySelector('.awb-text-editor')!)).toBe(false)
    expect(includeQuestionNode(root.querySelector('.awb-text-note')!)).toBe(true)
    expect(includeQuestionNode(root.querySelector('.awb-question-region')!)).toBe(false)
    root.querySelector('details')!.open=true
    expect(includeQuestionNode(root.querySelector('.hidden-body')!)).toBe(true)
    root.remove()
  })
})
