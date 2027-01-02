/**
 * 卷级学习工具配置：calculator / scratch / materialLayout。
 *
 * 与 Android `SessionPolicy` 读取同一批 `configJson` 键；未开启时不给入口，
 * 旧卷缺省全部关闭，不显示空按钮。
 */
import { specObject } from './spec'

export type MaterialLayout = 'auto' | 'inline' | 'popup' | 'split'

export interface PaperToolsConfig {
  calculator: boolean
  scratch: boolean
  materialLayout: MaterialLayout
}

export const DEFAULT_PAPER_TOOLS: PaperToolsConfig = {
  calculator: false,
  scratch: false,
  materialLayout: 'auto',
}

const MATERIAL_LAYOUTS: MaterialLayout[] = ['auto', 'inline', 'popup', 'split']

export function paperToolsFrom(raw: unknown): PaperToolsConfig {
  const obj = specObject(raw) ?? {}
  const layout = String(obj.materialLayout ?? '')
  return {
    calculator: obj.calculator === true,
    scratch: obj.scratch === true,
    materialLayout: MATERIAL_LAYOUTS.includes(layout as MaterialLayout) ? layout as MaterialLayout : 'auto',
  }
}

/** 卷级材料布局 → 学习端默认分栏模式；auto 保持学习端既有默认（材料置顶）。 */
export function defaultMaterialMode(tools: PaperToolsConfig): 'split' | 'stack' {
  return tools.materialLayout === 'split' ? 'split' : 'stack'
}
