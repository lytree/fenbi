import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clientApi } from '../shared/api/client-api'
import { moveSheet, reorderSets, state, ui } from '../store'
import type { PaperSetInfo } from '../types'

const set = (id: number, archived = false, parentId = 0): PaperSetInfo => ({
  id,
  title: `组${id}`,
  source: '',
  paperCount: 1,
  questionCount: 3,
  missingAnswers: 0,
  editable: true,
  archived,
  parentId,
  papers: [],
})

beforeEach(() => {
  localStorage.clear()
  state.sets = []
  state.paper = { id: 1, name: '组', sheets: [{ name: 'A', questions: [] }, { name: 'B', questions: [] }, { name: 'C', questions: [] }] }
  state.sheet = 0
  state.dirty = false
  ui.toastShow = false
  ui.toastText = ''
  vi.restoreAllMocks()
})

describe('工作表拖动排序', () => {
  it('往后拖：数组换位，选中的那一张跟着走', () => {
    state.sheet = 0
    moveSheet(0, 2)
    expect(state.paper!.sheets.map((s) => s.name)).toEqual(['B', 'C', 'A'])
    expect(state.sheet).toBe(2)
  })

  it('往前拖：被挤下去的卷选中态不跑偏', () => {
    state.sheet = 2
    moveSheet(2, 0)
    expect(state.paper!.sheets.map((s) => s.name)).toEqual(['C', 'A', 'B'])
    expect(state.sheet).toBe(0)
  })

  it('拖的不是当前卷时，只把中间的选中下标挪一格', () => {
    state.sheet = 1
    moveSheet(2, 0)
    expect(state.paper!.sheets.map((s) => s.name)).toEqual(['C', 'A', 'B'])
    expect(state.sheet).toBe(2)
  })

  it('次序是发布内容的一部分，拖完要标脏；越界或原地不动直接忽略', () => {
    moveSheet(0, 1)
    expect(state.dirty).toBe(true)
    expect(state.paper!.sheets.map((s) => s.name)).toEqual(['B', 'A', 'C'])
    moveSheet(0, 0)
    moveSheet(-1, 2)
    moveSheet(0, 9)
    expect(state.paper!.sheets.map((s) => s.name)).toEqual(['B', 'A', 'C'])
  })
})

describe('套卷拖动排序', () => {
  it('拖到目标组的后面，并把整串顺序写到服务端', async () => {
    const save = vi.spyOn(clientApi, 'setsOrder').mockResolvedValue(undefined)
    state.sets = [set(1), set(2), set(3)]
    await reorderSets(1, 3, 'after')
    expect(state.sets.map((s) => s.id)).toEqual([2, 3, 1])
    expect(save).toHaveBeenCalledWith([
      { id: 2, parentId: 0 },
      { id: 3, parentId: 0 },
      { id: 1, parentId: 0 },
    ])
  })

  it('拖到目标组的前面', async () => {
    vi.spyOn(clientApi, 'setsOrder').mockResolvedValue(undefined)
    state.sets = [set(1), set(2), set(3)]
    await reorderSets(3, 1, 'before')
    expect(state.sets.map((s) => s.id)).toEqual([3, 1, 2])
  })

  it('归档的组不参与排序：只重排在用的那一串，归档留在原槽位', async () => {
    const save = vi.spyOn(clientApi, 'setsOrder').mockResolvedValue(undefined)
    state.sets = [set(1), set(2, true), set(3), set(4)]
    await reorderSets(4, 1, 'before')
    expect(state.sets.map((s) => s.id)).toEqual([4, 2, 1, 3])
    expect(state.sets.filter((s) => !s.archived).map((s) => s.id)).toEqual([4, 1, 3])
    // 归档组不参与拖动，上传的只有在用的那一串
    expect(save).toHaveBeenCalledWith([
      { id: 4, parentId: 0 },
      { id: 1, parentId: 0 },
      { id: 3, parentId: 0 },
    ])
  })

  it('拖到目标中间：成为子套卷，parentId 一起写到服务端', async () => {
    const save = vi.spyOn(clientApi, 'setsOrder').mockResolvedValue(undefined)
    state.sets = [set(1), set(2)]
    await reorderSets(2, 1, 'inside')
    expect(state.sets.map((s) => [s.id, s.parentId])).toEqual([[1, 0], [2, 1]])
    expect(save).toHaveBeenCalledWith([
      { id: 1, parentId: 0 },
      { id: 2, parentId: 1 },
    ])
  })

  it('不能把父套卷拖进自己的子孙里', async () => {
    const save = vi.spyOn(clientApi, 'setsOrder').mockResolvedValue(undefined)
    state.sets = [set(1), set(2, false, 1)]
    await reorderSets(1, 2, 'inside')
    expect(state.sets.map((s) => [s.id, s.parentId])).toEqual([[1, 0], [2, 1]])
    expect(save).not.toHaveBeenCalled()
  })

  it('拖到子孙的前后同样会成环，也要拒绝', async () => {
    const save = vi.spyOn(clientApi, 'setsOrder').mockResolvedValue(undefined)
    state.sets = [set(1), set(2, false, 1)]
    await reorderSets(1, 2, 'before')
    expect(state.sets.map((s) => [s.id, s.parentId])).toEqual([[1, 0], [2, 1]])
    expect(save).not.toHaveBeenCalled()
  })

  it('拖到没显示出来的归档组上：不动，也不写服务端', async () => {
    const save = vi.spyOn(clientApi, 'setsOrder').mockResolvedValue(undefined)
    state.sets = [set(1), set(2, true), set(3)]
    await reorderSets(3, 2, 'before')
    expect(state.sets.map((s) => s.id)).toEqual([1, 2, 3])
    expect(save).not.toHaveBeenCalled()
  })

  it('原地拖或 id 不存在时不动列表，也不写服务端', async () => {
    const save = vi.spyOn(clientApi, 'setsOrder').mockResolvedValue(undefined)
    state.sets = [set(1), set(2)]
    await reorderSets(1, 1, 'after')
    await reorderSets(99, 1, 'before')
    expect(state.sets.map((s) => s.id)).toEqual([1, 2])
    expect(save).not.toHaveBeenCalled()
  })

  it('服务端写失败就退回拖动前的顺序并提示，不留一个刷新就没的假顺序', async () => {
    vi.spyOn(clientApi, 'setsOrder').mockRejectedValue(new Error('当前离线'))
    state.sets = [set(1), set(2), set(3)]
    await reorderSets(1, 3, 'after')
    expect(state.sets.map((s) => s.id)).toEqual([1, 2, 3])
    expect(ui.toastShow).toBe(true)
    expect(ui.toastKind).toBe('err')
    expect(ui.toastText).toContain('当前离线')
  })
})
