import { describe, expect, it } from 'vitest'
import { DEFAULT_PAPER_TOOLS, defaultMaterialMode, paperToolsFrom } from '../shared/domain/paperTools'

describe('paperToolsFrom', () => {
  it('未配置时全部关闭并保持 auto 布局', () => {
    expect(paperToolsFrom(undefined)).toEqual(DEFAULT_PAPER_TOOLS)
    expect(paperToolsFrom('')).toEqual(DEFAULT_PAPER_TOOLS)
    expect(paperToolsFrom({ unknown: true })).toEqual(DEFAULT_PAPER_TOOLS)
  })

  it('读取 configJson 的 calculator/scratch/materialLayout', () => {
    expect(paperToolsFrom({ calculator: true, scratch: true, materialLayout: 'split' }))
      .toEqual({ calculator: true, scratch: true, materialLayout: 'split' })
    expect(paperToolsFrom('{"calculator":true,"materialLayout":"popup"}'))
      .toEqual({ calculator: true, scratch: false, materialLayout: 'popup' })
  })

  it('非布尔值与未知布局按失败关闭处理', () => {
    expect(paperToolsFrom({ calculator: 'yes', scratch: 1, materialLayout: 'grid' }))
      .toEqual(DEFAULT_PAPER_TOOLS)
  })

  it('materialLayout 映射到学习端默认分栏模式', () => {
    expect(defaultMaterialMode({ calculator: false, scratch: false, materialLayout: 'auto' })).toBe('stack')
    expect(defaultMaterialMode({ calculator: false, scratch: false, materialLayout: 'inline' })).toBe('stack')
    expect(defaultMaterialMode({ calculator: false, scratch: false, materialLayout: 'popup' })).toBe('stack')
    expect(defaultMaterialMode({ calculator: false, scratch: false, materialLayout: 'split' })).toBe('split')
  })
})
