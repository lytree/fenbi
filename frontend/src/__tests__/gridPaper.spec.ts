import { describe, expect, it } from 'vitest'
import {
  gridCellWidth, gridPaperLayout, gridPaperCellSize, insertParagraphIndent, normalizeGridCols,
} from '../shared/domain/gridPaper'

it('preserves 40 manuscript columns inside a narrow scrolling container', () => {
  expect(gridPaperCellSize(337, 40)).toBe(12)
  expect(gridPaperCellSize(337, 40) * 40).toBe(480)
  expect(gridPaperLayout('中'.repeat(40), 40).lines).toBe(1)
  expect(gridPaperLayout('中'.repeat(41), 40).lines).toBe(2)
  expect(gridPaperCellSize(337, 20) * 20).toBeLessThanOrEqual(337)
})
describe('作文格纸版面计算', () => {
  it('全角 1 格、ASCII 半格，按每行格数折算行数', () => {
    expect(gridCellWidth('中')).toBe(1)
    expect(gridCellWidth('，')).toBe(1)
    expect(gridCellWidth('a')).toBe(0.5)
    expect(gridCellWidth(' ')).toBe(0.5)
    expect(gridCellWidth('\u0301')).toBe(0)

    const layout = gridPaperLayout('第一行\n第二行', 20)
    expect(layout.lines).toBe(2)
    expect(layout.usedCells).toBe(6)
    expect(gridPaperLayout('', 20).lines).toBe(0)
    expect(gridPaperLayout('a'.repeat(21), 20).lines).toBe(1)
    expect(gridPaperLayout('中'.repeat(21), 20).lines).toBe(2)
  })

  it('段首缩进两格：行首插入、已有缩进不重复、保留光标位置', () => {
    expect(insertParagraphIndent('第一段\n第二段', 0)).toEqual({ text: '　　第一段\n第二段', caret: 2 })
    const second = insertParagraphIndent('第一段\n第二段', 4)
    expect(second.text).toBe('第一段\n　　第二段')
    expect(second.caret).toBe(6)
    expect(insertParagraphIndent('　　第一段', 2).text).toBe('　　第一段')
  })

  it('每行格数只接受 10–40 的整数，否则回退 20', () => {
    expect(normalizeGridCols(25)).toBe(25)
    expect(normalizeGridCols(5)).toBe(20)
    expect(normalizeGridCols(41)).toBe(20)
    expect(normalizeGridCols(20.5)).toBe(20)
    expect(normalizeGridCols('30')).toBe(30)
  })
})
