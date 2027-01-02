/**
 * 作文格纸的版面计算：按格宽（全角 1 格、ASCII 半格）估算行数，并提供段首缩进。
 *
 * 只做纯计算，不读写 DOM；Web 组件与测试共用，Android 侧按同一规则实现。
 */
import { GRID_COLS_DEFAULT, GRID_COLS_MAX, GRID_COLS_MIN } from './spec'

export const GRID_INDENT = '\u3000\u3000'
export const GRID_CELL_MIN = 12
export const GRID_CELL_MAX = 24

/**
 * 每格像素：按容器宽度铺满每行 cols 格，但不小于 `GRID_CELL_MIN`。
 * 窄屏放不下正式列数时保持原列数（格纸横向滚动），不压缩到把 40 格挤成屏幕行，
 * 这样实际换行、格线与「已占行数」都使用同一列数。
 */
export function gridPaperCellSize(containerWidth: number, cols: unknown): number {
  const width = normalizeGridCols(cols)
  const available = Math.max(0, Math.floor(containerWidth) - 2)
  if (available <= 0) return 16
  return Math.max(GRID_CELL_MIN, Math.min(GRID_CELL_MAX, Math.floor(available / width)))
}

export function normalizeGridCols(value: unknown): number {
  const n = Number(value)
  return Number.isInteger(n) && n >= GRID_COLS_MIN && n <= GRID_COLS_MAX ? n : GRID_COLS_DEFAULT
}

const FULL_WIDTH = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/
const ZERO_WIDTH = /[\u0300-\u036F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F]/

/** 单个字素占用的格宽：全角 / 中文 1 格，ASCII 半格，组合符号 0 格。 */
export function gridCellWidth(ch: string): number {
  if (!ch) return 0
  if (ZERO_WIDTH.test(ch)) return 0
  if (FULL_WIDTH.test(ch)) return 1
  const code = ch.codePointAt(0) ?? 0
  if (code === 0x20 || (code >= 0x21 && code <= 0x7e)) return 0.5
  return 1
}

export interface GridPaperLayout {
  /** 按每行 cols 格换行后占用的总行数；空文本为 0。 */
  lines: number
  /** 全文字素占用的总格数（半格累计）。 */
  usedCells: number
  /** 最后一硬换行段的格数。 */
  lastLineCells: number
}

export function gridPaperLayout(text: string, cols = GRID_COLS_DEFAULT): GridPaperLayout {
  const width = normalizeGridCols(cols)
  const raw = text ?? ''
  if (!raw) return { lines: 0, usedCells: 0, lastLineCells: 0 }
  let lines = 0
  let usedCells = 0
  let lastLineCells = 0
  for (const hardLine of raw.split('\n')) {
    let cells = 0
    for (const ch of Array.from(hardLine)) cells += gridCellWidth(ch)
    usedCells += cells
    lines += Math.max(1, Math.ceil(cells / width))
    lastLineCells = cells
  }
  return { lines, usedCells, lastLineCells }
}

/** 在当前行行首插入两格全角缩进；该行已缩进时保持不变。 */
export function insertParagraphIndent(text: string, caret: number): { text: string; caret: number } {
  const raw = text ?? ''
  const pos = Math.min(Math.max(Number.isFinite(caret) ? Math.floor(caret) : raw.length, 0), raw.length)
  const lineStart = raw.lastIndexOf('\n', Math.max(pos - 1, 0)) + 1
  const nextBreak = raw.indexOf('\n', pos)
  const lineEnd = nextBreak < 0 ? raw.length : nextBreak
  const line = raw.slice(lineStart, lineEnd)
  if (line.startsWith(GRID_INDENT)) return { text: raw, caret: pos }
  return {
    text: raw.slice(0, lineStart) + GRID_INDENT + raw.slice(lineStart),
    caret: pos + GRID_INDENT.length,
  }
}
