// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
const source=readFileSync(new URL('../styles.scss',import.meta.url),'utf8')
const dark=source.split(':root[data-theme="dark"] {')[1].split('/* Consumer surfaces:')[0]
const token=(block:string,name:string)=>block.match(new RegExp('--'+name+':\s*([^;]+);'))?.[1]?.trim().toLowerCase()
const lum=(hex:string)=>{
  const rgb=hex.slice(1).match(/../g)!.map(x=>parseInt(x,16)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4)
  return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722
}
const ratio=(a:string,b:string)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05)
describe('Apple HIG V1.X 共享颜色与讲解显示独立',()=>{
  it('柔和深色画布、分屏、正确和错误令牌与验收设计一致',()=>{
    const values={'bg-layout':'1b1b1f','bg-container':'242429','question-panel':'202025',
      text:'e6e5e9','text-secondary':'b8b6bf','success-bg':'293730','success-text':'b0cbbb','success-border':'52685b',
      'error-bg':'372d32','error-text':'d4aeb4','error-border':'74565f',
      'button-primary':'c6b4ee','button-on-primary':'241b35'}
    for(const [key,value] of Object.entries(values)) expect(token(dark,key)).toBe('#'+value)
    for(const [fg,bg] of [['text','bg-container'],['text','question-panel'],['success-text','success-bg'],['error-text','error-bg'],['button-on-primary','button-primary']]) expect(ratio(token(dark,fg)!,token(dark,bg)!)).toBeGreaterThanOrEqual(4.5)
  })
  it('独立的深色显示纸与导出纸面令牌，不改变笔迹数据',()=>{
    expect(token(source,'lecture-paper')).toBe('#'+'ffffff')
    expect(token(dark,'lecture-display-paper')).toBe('#'+'242429')
    expect(token(dark,'lecture-display-ink-filter')).toContain('contrast')
    expect(token(dark,'lecture-paper')).toBeUndefined()
  })
})
